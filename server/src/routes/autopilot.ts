/**
 * /api/autopilot — settings, approved sources, niche suggestions, run now, and the approval inbox.
 * Reading is open to workspace members; changing settings, sources and approving is owner/admin.
 */
import express from 'express';
import type { Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { withWorkspace } from '../middleware/withWorkspace';
import { requireWorkspaceRole } from '../middleware/workspaceAccess';
import { features } from '../utils/features';
import { approveItem, autopilotEnabled, configs, DEFAULT_CONFIG, items, loadConfig, runAutopilot, sanitizeConfig } from '../services/autopilot/runner';
import { DiscoveryError, momentumScore, nicheSearch, resolveChannel, videoById, youtubeVideoId, type SourceVideo } from '../services/autopilot/youtube-discovery';

const router = express.Router();
router.use(withWorkspace);
const manage = requireWorkspaceRole('owner', 'admin');
const fail = (res: Response, err: any) => res.status(err?.status || (err instanceof DiscoveryError ? 400 : 500)).json({ error: err?.message || 'Something went wrong.', code: err?.code });

router.get('/', async (req: Request, res: Response) => {
    try {
        const workspaceId = (req as any).workspaceId;
        const config = (await loadConfig(workspaceId)) || { ...DEFAULT_CONFIG };
        res.json({
            config,
            server: { autopilot: autopilotEnabled(), youtubeApiKey: !!process.env.YOUTUBE_API_KEY, youtubeLinkImport: features.youtubeLinkImport() },
        });
    } catch (err) {
        fail(res, err);
    }
});

router.put('/', manage, async (req: Request, res: Response) => {
    try {
        const workspaceId = (req as any).workspaceId;
        const current = (await loadConfig(workspaceId)) || { ...DEFAULT_CONFIG };
        const update: any = sanitizeConfig(req.body || {}, current);
        update.ownerUid = (current as any).ownerUid || (req as any).uid;
        // Switching on schedules the first run soon.
        if (update.enabled && !current.enabled) update.nextRunAt = new Date(Date.now() + 60_000).toISOString();
        await configs().doc(workspaceId).set({ ...DEFAULT_CONFIG, ...current, ...update, updatedAt: new Date().toISOString() }, { merge: true });
        res.json({ config: await loadConfig(workspaceId) });
    } catch (err) {
        fail(res, err);
    }
});

// ── Approved sources: only these are ever downloaded and clipped ──
router.post('/sources', manage, async (req: Request, res: Response) => {
    try {
        const workspaceId = (req as any).workspaceId;
        const type = req.body?.type === 'playlist' ? 'playlist' : 'channel';
        const raw = String(req.body?.id || '').trim();
        if (req.body?.rightsConfirmed !== true) return res.status(400).json({ error: 'Confirm you own this channel or have the creator\'s permission to clip and repost it.' });
        let id = raw;
        let label = String(req.body?.label || '').slice(0, 80);
        if (type === 'channel') {
            const handle = /youtube\.com\/(@[\w.-]+)/.exec(raw)?.[1] || /youtube\.com\/channel\/(UC[\w-]{22})/.exec(raw)?.[1] || raw;
            if (!/^(UC[\w-]{22}|@[\w.-]{3,100})$/.test(handle)) return res.status(400).json({ error: 'Enter a channel link, an @handle or a channel id (UC…).' });
            const ch = await resolveChannel(handle);
            id = ch.channelId;
            label = label || ch.channelTitle;
        } else {
            id = /[?&]list=([\w-]+)/.exec(raw)?.[1] || raw;
            if (!/^[\w-]{10,64}$/.test(id)) return res.status(400).json({ error: 'Enter a playlist link or id.' });
            label = label || 'Playlist';
        }
        const current = (await loadConfig(workspaceId)) || ({ ...DEFAULT_CONFIG, ownerUid: (req as any).uid } as any);
        if (current.sources.some((s: any) => s.type === type && s.id === id)) return res.status(409).json({ error: 'That source is already approved.' });
        if (current.sources.length >= 20) return res.status(400).json({ error: 'Up to 20 sources.' });
        const sources = [...current.sources, { type, id, label, rightsConfirmedAt: new Date().toISOString(), rightsConfirmedBy: (req as any).uid }];
        await configs().doc(workspaceId).set({ ...DEFAULT_CONFIG, ...current, ownerUid: current.ownerUid || (req as any).uid, sources, updatedAt: new Date().toISOString() }, { merge: true });
        res.status(201).json({ sources });
    } catch (err) {
        fail(res, err);
    }
});

router.delete('/sources/:type/:id', manage, async (req: Request, res: Response) => {
    try {
        const workspaceId = (req as any).workspaceId;
        const current = await loadConfig(workspaceId);
        if (!current) return res.json({ sources: [] });
        const sources = current.sources.filter((s) => !(s.type === req.params.type && s.id === req.params.id));
        await configs().doc(workspaceId).set({ sources, updatedAt: new Date().toISOString() }, { merge: true });
        res.json({ sources });
    } catch (err) {
        fail(res, err);
    }
});

// ── Niche suggestions (100 YouTube quota units each, so rate limited) ──
const discoverLimit = rateLimit({ windowMs: 60 * 60 * 1000, max: 10, standardHeaders: true, legacyHeaders: false, keyGenerator: (req: any) => req.workspaceId || req.ip, message: { error: 'Up to 10 niche searches an hour (each uses YouTube API quota).' } });
router.get('/discover', manage, discoverLimit, async (req: Request, res: Response) => {
    try {
        const q = String(req.query.q || '').trim();
        if (q.length < 2) return res.status(400).json({ error: 'Enter a niche or topic.' });
        const days = Math.min(30, Math.max(1, Number(req.query.days) || 7));
        const videos = await nicheSearch(q, { days, regionCode: String(req.query.region || '').toUpperCase().slice(0, 2) });
        const ranked = videos.map((v) => ({ ...v, momentum: momentumScore(v, [q]) })).sort((a, b) => b.momentum - a.momentum);
        res.json({ query: q, days, videos: ranked });
    } catch (err) {
        fail(res, err);
    }
});

// ── Run now ──
router.post('/run', manage, async (req: Request, res: Response) => {
    const workspaceId = (req as any).workspaceId;
    if (!autopilotEnabled()) return res.status(403).json({ error: 'Autopilot is switched off on this server. Set AUTOPILOT=on in server/.env and restart.' });
    res.status(202).json({ started: true });
    runAutopilot(workspaceId, { manual: true }).then((r) => console.log(`[Autopilot] manual run ${workspaceId}: ${r.status} — ${r.message}`));
});

// ── Paste a link: clip one video now (same pipeline, lands in the inbox or is scheduled) ──
router.post('/video', manage, async (req: Request, res: Response) => {
    const workspaceId = (req as any).workspaceId;
    if (!autopilotEnabled()) return res.status(403).json({ error: 'Autopilot is switched off on this server. Set AUTOPILOT=on in server/.env and restart.' });
    if (!features.youtubeLinkImport()) return res.status(403).json({ error: 'Downloading from YouTube is switched off on this server. Set YOUTUBE_LINK_IMPORT=on in server/.env and restart.' });
    const url = String(req.body?.url || '').trim();
    const videoId = youtubeVideoId(url);
    if (!videoId) return res.status(400).json({ error: 'Paste a YouTube video link (youtube.com/watch, youtu.be, /shorts or /live).' });
    if (req.body?.rightsConfirmed !== true) return res.status(400).json({ error: 'Confirm you own this video or have the creator\'s permission to clip and repost it.' });
    let video: SourceVideo = { videoId, title: '', channelId: '', channelTitle: '', publishedAt: '', durationS: 0, views: 0, likes: 0, comments: 0, url: `https://www.youtube.com/watch?v=${videoId}`, thumbnail: null };
    if (process.env.YOUTUBE_API_KEY) {
        try {
            const details = await videoById(videoId);
            if (!details) return res.status(404).json({ error: 'That video was not found (it may be private or deleted).' });
            if (details.durationS && details.durationS < 30) return res.status(400).json({ error: 'That video is too short to cut into clips.' });
            video = details;
        } catch (err: any) {
            if (err?.code === 'YOUTUBE_QUOTA') return res.status(429).json({ error: err.message });
            // Details are optional: the download reports title and channel too.
        }
    }
    res.status(202).json({ started: true, videoId, title: video.title || null });
    runAutopilot(workspaceId, { manual: true, video }).then((r) => console.log(`[Autopilot] pasted ${videoId} for ${workspaceId}: ${r.status} — ${r.message}`));
});

// ── Inbox ──
router.get('/items', async (req: Request, res: Response) => {
    try {
        const snap = await items().where('workspaceId', '==', (req as any).workspaceId).get();
        const list = snap.docs.map((d) => d.data()).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 100);
        res.json({ items: list });
    } catch (err) {
        fail(res, err);
    }
});

router.post('/items/:id/approve', manage, async (req: Request, res: Response) => {
    try {
        const title = typeof req.body?.title === 'string' ? req.body.title : undefined;
        const description = typeof req.body?.description === 'string' ? req.body.description : undefined;
        res.json(await approveItem((req as any).workspaceId, req.params.id, { title, description }));
    } catch (err) {
        fail(res, err);
    }
});

router.post('/items/:id/reject', manage, async (req: Request, res: Response) => {
    try {
        const ref = items().doc(req.params.id);
        const item = (await ref.get()).data();
        if (!item || item.workspaceId !== (req as any).workspaceId) return res.status(404).json({ error: 'Clip not found' });
        if (item.status !== 'awaiting_approval') return res.status(409).json({ error: `This clip is already ${item.status}.` });
        await ref.update({ status: 'rejected', updatedAt: new Date().toISOString() });
        res.json({ ok: true });
    } catch (err) {
        fail(res, err);
    }
});

export default router;
