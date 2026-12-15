/**
 * /api/story — Story Studio: short dramas and video ads (max 60 s).
 *
 *  POST /            write a draft (drama | ad), reviewed by the AI editor          2 AI credits
 *  PUT  /:id/board   save edits (scene text, locks, cast, voices)
 *  POST /:id/scenes/:sceneId/regenerate  rewrite one scene with an instruction     1 AI credit
 *  POST /:id/review  run the editor again                                           1 AI credit
 *  POST /:id/render  make the video (images, voices, captions, mastering)           1 render
 *
 *  GET/POST /assets, PATCH/DELETE /assets/:assetId   the workspace's own images and clips, used in
 *                    scenes instead of AI pictures and stitched into the video
 *
 * Writing and rendering run in the background; the app polls GET /:id.
 */
import express from 'express';
import type { Request, Response } from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import multer from 'multer';
import { v4 as uuidv4 } from 'uuid';
import { db } from '../utils/firestore';
import { withWorkspace } from '../middleware/withWorkspace';
import { consumeUsage, planRateLimit, refundUsage } from '../middleware/planGate';
import { requireEditor, requireWorkspace, route } from '../services/marketing/http';
import { AD_FRAMEWORKS, AD_LENGTHS, DRAMA_GENRES, normalizeBoard, totalSeconds, VOICES, type AdFramework, type StoryKind } from '../services/story/schema';
import { regenerateScene, reviewAndImprove, writeDraft, type AdInput, type DramaInput, type MediaForWriter } from '../services/story/writer';
import { assetInfo, fetchAssetTo, IMAGE_TYPES, MAX_ASSETS, MAX_VIDEO_BYTES, removeAssetFiles, storeAsset, VIDEO_TYPES, type StoryAsset } from '../services/story/assets';
import { probe } from '../services/ffmpeg-runner.js';
import { pilotUploadCap } from '../middleware/pilotUpload.js';
import { renderStory } from '../services/story/render';
import { enqueueClipJob } from '../services/clips/queue.js';
import { generateImage, imageGenerationAvailable } from '../services/marketing/image-gen.js';
import { createSpeech, providerStatus } from '../services/video-ads/providers.js';
import { aiConfigured } from '../services/gemini-json.js';
import { uploadLocalFile } from '../services/storage.service.js';

const router = express.Router();
router.use(withWorkspace, requireWorkspace);
const projects = () => db.collection('story_projects');
const assetsCol = () => db.collection('story_assets');
const upload = multer({
    dest: os.tmpdir(),
    limits: { fileSize: MAX_VIDEO_BYTES, files: 1 },
    fileFilter: (_req, file, cb) => cb(null, [...IMAGE_TYPES, ...VIDEO_TYPES].includes(file.mimetype)),
});

async function workspaceAssets(workspaceId: string): Promise<StoryAsset[]> {
    const snap = await assetsCol().where('workspaceId', '==', workspaceId).get();
    return snap.docs.map((d) => d.data() as StoryAsset).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}
const infoMap = (assets: StoryAsset[]) => new Map(assets.map((a) => [a.id, assetInfo(a)]));
const forWriter = (assets: StoryAsset[], ids: unknown): MediaForWriter[] => {
    const want = new Set(Array.isArray(ids) ? ids.map(String) : []);
    return assets.filter((a) => want.has(a.id)).slice(0, 12).map((a) => ({ ...assetInfo(a), name: a.name, note: a.note }));
};
const clean = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

// A render with no sign of life for this long was interrupted (e.g. the server restarted). Waiting
// in the queue can legitimately take a while behind long clip jobs, so that limit is longer.
const STALE_RENDER_MS = { queued: 2 * 60 * 60 * 1000, rendering: 30 * 60 * 1000 } as const;

async function own(req: Request) {
    const ref = projects().doc(String(req.params.id));
    const snap = await ref.get();
    if (!snap.exists || snap.data()?.workspaceId !== (req as any).workspaceId) throw Object.assign(new Error('Project not found.'), { status: 404 });
    let data = snap.data() as any;
    const r = data.render;
    const limit = r && STALE_RENDER_MS[r.status as keyof typeof STALE_RENDER_MS];
    const lastSeen = Date.parse(r?.heartbeatAt || r?.startedAt || data.updatedAt || '');
    if (limit && (!Number.isFinite(lastSeen) || Date.now() - lastSeen > limit)) {
        const failed = { ...r, status: 'failed', progress: 0, error: 'This render was interrupted. Start it again.', refunded: true };
        // Marked failed (and refunded) once, even if two requests notice it at the same time.
        const claimed = await db.runTransaction(async (t) => {
            const now = (await t.get(ref)).data()?.render;
            if (now?.status !== r.status || now?.refunded) return false;
            t.update(ref, { render: failed, updatedAt: new Date().toISOString() });
            return true;
        });
        if (claimed) await refundUsage((req as any).workspaceId, (req as any).plan || 'starter', 'renders');
        data = { ...data, render: failed };
    }
    return { ref, data };
}

async function charge(req: Request, units: number) {
    const usage = await consumeUsage((req as any).workspaceId, (req as any).plan || 'starter', 'aiCalls', units);
    if (!usage.ok) throw Object.assign(new Error(usage.body.message || 'Your AI allowance is used up.'), { status: usage.status });
}

function dramaInput(body: any): DramaInput {
    const premise = clean(body?.premise, 600);
    if (premise.length < 10) throw Object.assign(new Error('Describe the story in a sentence or two.'), { status: 400 });
    return {
        premise,
        genre: (DRAMA_GENRES as readonly string[]).includes(body?.genre) ? body.genre : 'romance',
        episode: Math.min(99, Math.max(1, Math.round(Number(body?.episode) || 1))),
        previously: clean(body?.previously, 400),
        characters: (Array.isArray(body?.characters) ? body.characters : []).slice(0, 4).map((c: any) => ({ name: clean(c?.name, 40), look: clean(c?.look, 200), voice: VOICES.some((v) => v.id === c?.voice) ? c.voice : undefined })).filter((c: any) => c.name),
        seconds: Math.min(60, Math.max(20, Number(body?.seconds) || 60)),
        language: clean(body?.language, 30) || 'English',
    };
}
function adInput(body: any): AdInput {
    const product = clean(body?.product, 80);
    const whatItDoes = clean(body?.whatItDoes, 500);
    if (!product || whatItDoes.length < 10) throw Object.assign(new Error('Name the product and say what it does.'), { status: 400 });
    return {
        product,
        whatItDoes,
        audience: clean(body?.audience, 200) || 'people who would benefit from it',
        offer: clean(body?.offer, 120),
        cta: clean(body?.cta, 80),
        framework: (body?.framework in AD_FRAMEWORKS ? body.framework : 'pas') as AdFramework,
        seconds: (AD_LENGTHS as readonly number[]).includes(Number(body?.seconds)) ? Number(body.seconds) : 30,
        tone: clean(body?.tone, 40),
        language: clean(body?.language, 30) || 'English',
    };
}

router.get('/options', (_req, res) => {
    res.json({
        genres: DRAMA_GENRES,
        frameworks: Object.entries(AD_FRAMEWORKS).map(([id, f]) => ({ id, label: f.label, guide: f.guide })),
        lengths: AD_LENGTHS,
        voices: VOICES,
        providers: { text: aiConfigured(), images: imageGenerationAvailable(), voice: providerStatus().voice },
    });
});

// ── Media library ──
router.get('/assets', route(async (req, res) => {
    res.json({ assets: await workspaceAssets((req as any).workspaceId) });
}));

router.post('/assets', requireEditor, pilotUploadCap, upload.single('file'), route(async (req, res) => {
    const file = (req as any).file as Express.Multer.File | undefined;
    if (!file) throw Object.assign(new Error('Upload a JPG, PNG or WebP image, or an MP4, MOV or WebM clip.'), { status: 400 });
    try {
        const workspaceId = (req as any).workspaceId;
        const count = (await assetsCol().where('workspaceId', '==', workspaceId).count().get()).data().count;
        if (count >= MAX_ASSETS) throw Object.assign(new Error(`Your library holds up to ${MAX_ASSETS} files. Delete some first.`), { status: 409 });
        const asset = await storeAsset({ workspaceId, uid: (req as any).uid, filePath: file.path, mime: file.mimetype, bytes: file.size, name: req.body?.name || file.originalname.replace(/\.[^.]+$/, ''), note: req.body?.note || '' });
        await assetsCol().doc(asset.id).set(asset);
        res.status(201).json({ asset });
    } finally {
        fs.rm(file.path, { force: true }, () => {});
    }
}));

router.patch('/assets/:assetId', requireEditor, route(async (req, res) => {
    const ref = assetsCol().doc(String(req.params.assetId));
    const doc = await ref.get();
    if (!doc.exists || doc.data()?.workspaceId !== (req as any).workspaceId) throw Object.assign(new Error('File not found.'), { status: 404 });
    const patch: Record<string, string> = {};
    if (typeof req.body?.name === 'string') patch.name = clean(req.body.name, 80) || doc.data()!.name;
    if (typeof req.body?.note === 'string') patch.note = clean(req.body.note, 160);
    await ref.update(patch);
    res.json({ asset: { ...doc.data(), ...patch } });
}));

router.delete('/assets/:assetId', requireEditor, route(async (req, res) => {
    const ref = assetsCol().doc(String(req.params.assetId));
    const doc = await ref.get();
    if (!doc.exists || doc.data()?.workspaceId !== (req as any).workspaceId) throw Object.assign(new Error('File not found.'), { status: 404 });
    await removeAssetFiles(doc.data() as StoryAsset);
    await ref.delete();
    res.json({ ok: true }); // scenes that used it fall back to a generated picture
}));

router.get('/', route(async (req, res) => {
    const snap = await projects().where('workspaceId', '==', (req as any).workspaceId).get();
    const list = snap.docs
        .map((d) => d.data())
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
        .slice(0, 60)
        .map(({ id, kind, title, status, createdAt, render, board }) => ({ id, kind, title, status, createdAt, render: render || null, seconds: board ? totalSeconds(board) : null }));
    res.json({ projects: list });
}));

router.get('/:id', route(async (req, res) => {
    const { data } = await own(req);
    res.json({ project: data });
}));

router.post('/', requireEditor, planRateLimit(), route(async (req, res) => {
    const kind: StoryKind = req.body?.kind === 'ad' ? 'ad' : 'drama';
    const input = kind === 'drama' ? dramaInput(req.body) : adInput(req.body);
    if (!aiConfigured()) throw Object.assign(new Error('No text AI is set up on the server (AI_PROVIDER=ollama or an API key).'), { status: 503 });
    const library = await workspaceAssets((req as any).workspaceId);
    const media = forWriter(library, req.body?.assetIds);
    (input as any).assetIds = media.map((m) => m.id);
    await charge(req, 2);
    const id = uuidv4();
    const now = new Date().toISOString();
    const ref = projects().doc(id);
    await ref.set({ id, workspaceId: (req as any).workspaceId, userId: (req as any).uid, kind, input, title: kind === 'drama' ? 'Writing your episode…' : `${(input as AdInput).product} ad`, status: 'writing', board: null, render: null, createdAt: now, updatedAt: now });
    res.status(202).json({ id, status: 'writing' });
    (async () => {
        try {
            const draft = await writeDraft(kind, input, undefined, media);
            const board = await reviewAndImprove(draft, undefined, 80, media);
            await ref.update({ board, title: board.title, status: 'draft', updatedAt: new Date().toISOString() });
        } catch (err: any) {
            await refundUsage((req as any).workspaceId, (req as any).plan || 'starter', 'aiCalls', 2);
            await ref.update({ status: 'failed', error: err?.status ? err.message : 'The AI could not write this. Try again.', updatedAt: new Date().toISOString() }).catch(() => {});
        }
    })();
}));

router.put('/:id/board', requireEditor, route(async (req, res) => {
    const { ref, data } = await own(req);
    if (!data.board) throw Object.assign(new Error('Wait for the draft first.'), { status: 409 });
    const library = await workspaceAssets((req as any).workspaceId);
    const board = { ...normalizeBoard(req.body?.board, data.kind, infoMap(library)), review: data.board.review || null };
    if (!board.scenes.length) throw Object.assign(new Error('Keep at least one scene.'), { status: 400 });
    await ref.update({ board, title: board.title, updatedAt: new Date().toISOString() });
    res.json({ board });
}));

router.post('/:id/scenes/:sceneId/regenerate', requireEditor, planRateLimit(), route(async (req, res) => {
    const { ref, data } = await own(req);
    if (!data.board) throw Object.assign(new Error('Wait for the draft first.'), { status: 409 });
    const instruction = clean(req.body?.instruction, 300) || 'Make it more gripping and tighter.';
    await charge(req, 1);
    try {
        const library = await workspaceAssets((req as any).workspaceId);
        const board = await regenerateScene(data.board, String(req.params.sceneId), instruction, undefined, forWriter(library, data.input?.assetIds));
        await ref.update({ board, updatedAt: new Date().toISOString() });
        res.json({ board });
    } catch (err) {
        await refundUsage((req as any).workspaceId, (req as any).plan || 'starter', 'aiCalls', 1);
        throw err;
    }
}));

router.post('/:id/review', requireEditor, planRateLimit(), route(async (req, res) => {
    const { ref, data } = await own(req);
    if (!data.board) throw Object.assign(new Error('Wait for the draft first.'), { status: 409 });
    await charge(req, 1);
    try {
        const library = await workspaceAssets((req as any).workspaceId);
        const board = await reviewAndImprove(data.board, undefined, 80, forWriter(library, data.input?.assetIds));
        await ref.update({ board, updatedAt: new Date().toISOString() });
        res.json({ board });
    } catch (err) {
        // No review delivered, so the credit goes back (as /regenerate does).
        await refundUsage((req as any).workspaceId, (req as any).plan || 'starter', 'aiCalls', 1);
        throw err;
    }
}));

router.post('/:id/render', requireEditor, route(async (req, res) => {
    const { ref, data } = await own(req);
    if (!data.board?.scenes?.length) throw Object.assign(new Error('Wait for the draft first.'), { status: 409 });
    if (data.render?.status === 'queued' || data.render?.status === 'rendering') throw Object.assign(new Error('This video is already being made.'), { status: 409 });
    const workspaceId = (req as any).workspaceId;
    const plan = (req as any).plan || 'starter';
    const usage = await consumeUsage(workspaceId, plan, 'renders');
    if (!usage.ok) throw Object.assign(new Error(usage.body.message || 'Your video allowance is used up.'), { status: usage.status });
    const now = new Date().toISOString();
    await ref.update({ render: { status: 'queued', progress: 0, stage: 'Waiting for the renderer', startedAt: now, heartbeatAt: now }, updatedAt: now });
    res.status(202).json({ status: 'queued' });

    const board = data.board;
    const library = new Map((await workspaceAssets(workspaceId)).map((a) => [a.id, a]));
    const voice = providerStatus().voice;
    const images = imageGenerationAvailable();
    let last = 0;
    enqueueClipJob(async () => {
        // Already given up on (interrupted and refunded) while it waited: don't render it for free.
        if ((await ref.get()).data()?.render?.status !== 'queued') return;
        await ref.update({ 'render.status': 'rendering', 'render.heartbeatAt': new Date().toISOString() }).catch(() => {});
        const result = await renderStory(board, {
            image: images ? async (prompt) => (await generateImage({ prompt, tier: 'free', aspect: '9:16' })).buffer : undefined,
            speech: voice ? async (text, voiceId) => (await createSpeech(text, voiceId)).audio : undefined,
            asset: async (assetId, dir) => {
                const a = library.get(assetId);
                if (!a) throw new Error('missing asset');
                const dest = path.join(dir, `asset_${a.id}${path.extname(new URL(a.mediaUrl, 'http://x').pathname) || (a.kind === 'image' ? '.jpg' : '.mp4')}`);
                if (!fs.existsSync(dest)) await fetchAssetTo(a, dest);
                const info = a.kind === 'video' ? await probe(dest).catch(() => null) : null;
                return { kind: a.kind, path: dest, duration: info?.duration || a.duration, hasAudio: !!info?.hasAudio };
            },
            onProgress: (f, stage) => {
                if (Date.now() - last < 1500) return;
                last = Date.now();
                ref.update({ 'render.progress': Math.round(f * 100), 'render.stage': stage, 'render.heartbeatAt': new Date().toISOString() }).catch(() => {});
            },
        });
        const mediaUrl = await uploadLocalFile(result.path, `workspaces/${workspaceId}/story`, 'video/mp4');
        fs.rm(result.path, { force: true }, () => {});
        await ref.update({ render: { status: 'done', progress: 100, stage: 'Done', mediaUrl, duration: result.duration, warnings: result.warnings, finishedAt: new Date().toISOString() }, updatedAt: new Date().toISOString() });
    }).catch(async (err: any) => {
        console.error(`[Story] render ${data.id} failed:`, err?.message);
        await refundUsage(workspaceId, plan, 'renders');
        await ref.update({ render: { status: 'failed', progress: 0, error: err?.status ? err.message : 'The video could not be made. Try again.' }, updatedAt: new Date().toISOString() }).catch(() => {});
    });
}));

router.delete('/:id', requireEditor, route(async (req, res) => {
    const { ref } = await own(req);
    await ref.delete();
    res.json({ ok: true });
}));

export default router;
