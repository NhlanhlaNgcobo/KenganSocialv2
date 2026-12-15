/**
 * Autopilot: approved YouTube sources → the most-watched new video → clip finder → Shorts copy →
 * approval inbox (default) or scheduled YouTube posts. Reuses the Clips pipeline, the plan quotas,
 * storage and the scheduled-post queue.
 *
 * Firestore (server-only):
 *  autopilot_configs/{workspaceId}   settings, approved sources, last run, next run
 *  autopilot_items/{id}              one clip: copy, media, score, status, post id
 *  autopilot_seen/{ws}_{videoId}     source videos already taken (never clipped twice)
 *
 * Switches: AUTOPILOT=on (off by default), plus YOUTUBE_API_KEY and YOUTUBE_LINK_IMPORT=on.
 */
import axios from 'axios';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { db } from '../../utils/firestore';
import { readyUsageRedis } from '../../utils/usageRedis';
import { effectivePlan, onBeta, trialEndsAt } from '../../utils/trial';
import { consumeUsage, maxSourceMinutes, mediaPlan, noteBeta, noteTrial, noteUnlimited, refundUsage } from '../../middleware/planGate';
import { notePilotOverrides } from '../../config/pilot';
import { transcriptionMinutes } from '../../utils/planLimits';
import { features } from '../../utils/features';
import { probe } from '../ffmpeg-runner.js';
import { createClips, normalizeClipRequest } from '../clips/index.js';
import { enqueueClipJob } from '../clips/queue.js';
import { uploadLocalFile } from '../storage.service.js';
import { betaPlatformMessage, betaPublishAllowed } from '../../config/beta-features.js';
import { schedulePostJob } from '../../queues/postQueue';
import { pickSourceVideos, sourceVideos, type SourceVideo } from './youtube-discovery';
import { finderCopy, writeShortCopy } from './copy';
import { nextSlots } from './slots';
import { sectionsFor } from './sections';
import { DEFAULT_CONFIG, type AutopilotConfig } from './config';
export { DEFAULT_CONFIG, sanitizeConfig, type AutopilotConfig } from './config';

export const autopilotEnabled = () => String(process.env.AUTOPILOT || '').toLowerCase() === 'on';
const PYTHON_URL = process.env.PYTHON_API_URL || 'http://localhost:8000';
const IMPORT_DIR = path.join(os.tmpdir(), 'kengan-renders');

export const configs = () => db.collection('autopilot_configs');
export const items = () => db.collection('autopilot_items');
const seenRef = (workspaceId: string, videoId: string) => db.collection('autopilot_seen').doc(`${workspaceId}_${videoId}`);

export async function loadConfig(workspaceId: string): Promise<AutopilotConfig | null> {
    const snap = await configs().doc(workspaceId).get();
    return snap.exists ? ({ ...DEFAULT_CONFIG, ...(snap.data() as any) } as AutopilotConfig) : null;
}

/** Plan and quota state for a workspace outside a request (the request path does this in withWorkspace). */
async function workspacePlan(workspaceId: string): Promise<string> {
    const ws = await db.collection('workspaces').doc(workspaceId).get();
    if (!ws.exists) throw new Error('Workspace not found');
    const data: any = ws.data();
    const plan = effectivePlan(data);
    noteTrial(workspaceId, trialEndsAt(data));
    noteUnlimited(workspaceId, data.unlimited === true);
    noteBeta(workspaceId, onBeta(data));
    notePilotOverrides(workspaceId, data.pilotLimits);
    return plan;
}

/** Clips created by Autopilot in the last 24 hours (rejected ones don't count). */
async function clipsInLastDay(workspaceId: string): Promise<number> {
    const since = new Date(Date.now() - 86400000).toISOString();
    // Filtered here rather than in the query: equality + range on two fields needs a composite index.
    const snap = await items().where('workspaceId', '==', workspaceId).get();
    return snap.docs.filter((d) => d.data().createdAt >= since && d.data().status !== 'rejected').length;
}

async function takenSlots(workspaceId: string): Promise<Date[]> {
    const snap = await items().where('workspaceId', '==', workspaceId).where('status', '==', 'scheduled').get();
    return snap.docs.map((d) => new Date(d.data().scheduledAt)).filter((d) => d.getTime() > Date.now());
}

/** Puts an approved item on the YouTube posting queue at `at`. */
export async function scheduleItem(workspaceId: string, itemId: string, at: Date, config: AutopilotConfig, plan: string, edits: { title?: string; description?: string } = {}) {
    if (!betaPublishAllowed(['youtube'])) throw Object.assign(new Error(betaPlatformMessage()), { status: 403 });
    const conn = await db.collection('workspaces').doc(workspaceId).collection('connections').doc('youtube').get();
    if (!conn.exists) throw Object.assign(new Error('Connect your YouTube channel first (Connections).'), { status: 400 });
    if (conn.data()?.status && conn.data()?.status !== 'active') throw Object.assign(new Error('Your YouTube connection expired. Reconnect it in Connections.'), { status: 400 });

    const ref = items().doc(itemId);
    const item = (await ref.get()).data();
    if (!item || item.workspaceId !== workspaceId) throw Object.assign(new Error('Clip not found'), { status: 404 });
    if (item.status !== 'awaiting_approval') throw Object.assign(new Error(`This clip is already ${item.status}.`), { status: 409 });
    const title = (edits.title ?? item.copy.title).toString().replace(/[<>]/g, '').slice(0, 100);
    const description = (edits.description ?? item.copy.description).toString().replace(/[<>]/g, '').slice(0, 4900);

    const usage = await consumeUsage(workspaceId, plan, 'posts');
    if (!usage.ok) throw Object.assign(new Error(usage.body.message || 'Your scheduled-post allowance is used up.'), { status: usage.status });
    const postId = `post_ap_${itemId}`;
    const data = {
        postId,
        workspaceId,
        status: 'pending',
        platforms: ['youtube'],
        mediaUrl: item.mediaUrl,
        caption: description,
        platformOptions: { youtube: { title, privacyStatus: config.privacyStatus } },
        scheduledAt: at,
        createdAt: new Date(),
        source: 'autopilot',
        autopilotItemId: itemId,
    };
    try {
        await db.collection('scheduled_posts').doc(postId).create(data);
    } catch (err: any) {
        await refundUsage(workspaceId, plan, 'posts');
        if (err?.code === 6 || /already exists/i.test(err?.message || '')) throw Object.assign(new Error('This clip is already scheduled.'), { status: 409 });
        throw err;
    }
    await ref.update({ status: 'scheduled', postId, scheduledAt: at.toISOString(), 'copy.title': title, 'copy.description': description, updatedAt: new Date().toISOString() });
    try {
        await schedulePostJob(data as any, Math.max(0, at.getTime() - Date.now()));
    } catch (err: any) {
        // Post recovery (every 10 minutes) re-queues pending posts missing from Redis.
        console.warn(`[Autopilot] queue unavailable for ${postId}:`, err?.message);
    }
    return { postId, scheduledAt: at.toISOString() };
}

export async function approveItem(workspaceId: string, itemId: string, edits: { title?: string; description?: string } = {}) {
    const config = await loadConfig(workspaceId);
    if (!config) throw Object.assign(new Error('Autopilot is not set up.'), { status: 400 });
    const plan = await workspacePlan(workspaceId);
    const [at] = nextSlots({ count: 1, times: config.postTimes, timeZone: config.timeZone, taken: await takenSlots(workspaceId) });
    return scheduleItem(workspaceId, itemId, at, config, plan, edits);
}

/** Height of the analysis copy (transcript and moment picking only need a small file). */
const ANALYSIS_HEIGHT = 360;
/** Height the chosen moments are fetched at for rendering. */
const RENDER_HEIGHT = 1080;

/** Downloads a source video through the video service (yt-dlp), small: it's only analysed. */
async function downloadSource(video: SourceVideo): Promise<{ path: string; title?: string; channel?: string; channelId?: string }> {
    fs.mkdirSync(IMPORT_DIR, { recursive: true });
    try {
        const { data } = await axios.post(`${PYTHON_URL}/process/download-url`, { url: video.url, outputDir: IMPORT_DIR, maxHeight: ANALYSIS_HEIGHT }, { timeout: 45 * 60 * 1000 });
        return data;
    } catch (error: any) {
        const detail = error.response?.data?.detail?.message || (error.code === 'ECONNREFUSED' ? 'The video service is not running.' : error.message);
        if (/not a bot|sign in to confirm|cookies|HTTP Error 429|Too Many Requests/i.test(detail)) throw new Error('YouTube blocked the automatic download. Try again later, or download the video and use Clips.');
        throw new Error(`Could not download the video: ${detail}`);
    }
}

/**
 * The chosen moments at full quality: only these ranges are downloaded (yt-dlp download sections).
 * Returns clip id → { path, offset }; a moment that fails is rendered from the analysis copy.
 */
async function fetchSections(video: SourceVideo, clips: { id: string; start: number; end: number }[]) {
    const wanted = sectionsFor(clips);
    const { data } = await axios.post(
        `${PYTHON_URL}/process/download-sections`,
        { url: video.url, outputDir: IMPORT_DIR, maxHeight: RENDER_HEIGHT, sections: wanted.map(({ start, end }) => ({ start, end })) },
        { timeout: 30 * 60 * 1000 }
    );
    const out = new Map<string, { path: string; offset: number }>();
    (data?.sections || []).forEach((s: any, i: number) => {
        if (s?.path && wanted[i]) out.set(wanted[i].id, { path: s.path, offset: wanted[i].start });
    });
    const failed = (data?.sections || []).filter((s: any) => !s?.path).length;
    if (failed) console.warn(`[Autopilot] ${failed} moment(s) could not be fetched in full quality; using the analysis copy for them`);
    return out;
}

type RunResult = { status: 'ok' | 'skipped' | 'failed'; message: string; clips: number; sourceVideoId?: string | null };

async function lock(workspaceId: string): Promise<(() => Promise<void>) | null> {
    try {
        const redis = await readyUsageRedis();
        const key = `autopilot:run:${workspaceId}`;
        const ok = await redis.set(key, String(process.pid), 'EX', 4 * 3600, 'NX');
        return ok === 'OK' ? async () => void (await redis.del(key).catch(() => 0)) : null;
    } catch {
        // No Redis (local dev without it): allow, there is only one process.
        return process.env.NODE_ENV === 'production' ? null : async () => {};
    }
}

/**
 * One Autopilot run for a workspace. Safe to call from the cron and from "Run now".
 * With `video` (a pasted link), discovery is skipped and that video is clipped; the next scheduled
 * run time is left as it was.
 */
export async function runAutopilot(workspaceId: string, { manual = false, video: pasted = null as SourceVideo | null } = {}): Promise<RunResult> {
    const release = await lock(workspaceId);
    if (!release) return { status: 'skipped', message: 'Autopilot is already running for this workspace.', clips: 0 };
    const config = await loadConfig(workspaceId);
    const finish = async (result: RunResult) => {
        if (config) {
            const next = new Date(Date.now() + (config.runEveryHours || 24) * 3600000).toISOString();
            await configs().doc(workspaceId).set({ lastRun: { at: new Date().toISOString(), ...result, ...(pasted ? { pasted: true } : {}) }, ...(pasted ? {} : { nextRunAt: next }) }, { merge: true }).catch(() => {});
        }
        await release();
        return result;
    };
    let sourcePath: string | null = null;
    try {
        if (!autopilotEnabled()) return finish({ status: 'skipped', message: 'Autopilot is switched off on this server (AUTOPILOT=on).', clips: 0 });
        if (!config) return finish({ status: 'skipped', message: 'Autopilot is not set up.', clips: 0 });
        if (!config.enabled && !manual) return finish({ status: 'skipped', message: 'Autopilot is paused.', clips: 0 });
        if (!pasted && !config.sources.length) return finish({ status: 'skipped', message: 'Add at least one approved source channel or playlist.', clips: 0 });
        if (!features.youtubeLinkImport()) return finish({ status: 'skipped', message: 'Downloading from YouTube is switched off on this server (YOUTUBE_LINK_IMPORT=on).', clips: 0 });

        const remaining = config.clipsPerDay - (await clipsInLastDay(workspaceId));
        if (remaining <= 0) return finish({ status: 'skipped', message: `Already made ${config.clipsPerDay} clips in the last 24 hours.`, clips: 0 });
        const plan = await workspacePlan(workspaceId);

        let video: SourceVideo | undefined;
        if (pasted) {
            video = pasted;
            await seenRef(workspaceId, video.videoId).set({ workspaceId, videoId: video.videoId, title: video.title, channelId: video.channelId, at: new Date().toISOString(), approvedVia: 'pasted-link' });
        } else {
        // 1. Discover: recent videos from every approved source, ranked by momentum.
        const videos: SourceVideo[] = [];
        const errors: string[] = [];
        for (const source of config.sources) {
            try {
                videos.push(...(await sourceVideos(source)));
            } catch (err: any) {
                errors.push(`${source.label || source.id}: ${err.message}`);
                if (err.code === 'YOUTUBE_QUOTA' || err.code === 'YOUTUBE_API_KEY_MISSING') return finish({ status: 'failed', message: err.message, clips: 0 });
            }
        }
        const approvedChannels = new Set(config.sources.filter((s) => s.type === 'channel').map((s) => s.id));
        const seenDocs = videos.length ? await db.getAll(...videos.map((v) => seenRef(workspaceId, v.videoId))) : [];
        const seen = new Set(seenDocs.filter((d) => d.exists).map((d) => d.id.slice(workspaceId.length + 1)));
        const maxMinutes = Math.min(config.maxSourceMinutes, maxSourceMinutes(workspaceId, plan) || config.maxSourceMinutes);
        [video] = pickSourceVideos(videos, { seen, keywords: config.keywords, maxDurationS: maxMinutes * 60 });
        if (!video) return finish({ status: 'skipped', message: errors.length ? `No new videos. ${errors.join(' ')}` : 'No new videos from your sources yet.', clips: 0 });
        // Recorded first so a failing video isn't retried every run.
        await seenRef(workspaceId, video.videoId).set({ workspaceId, videoId: video.videoId, title: video.title, channelId: video.channelId, at: new Date().toISOString(), approvedVia: approvedChannels.has(video.channelId) ? 'channel' : 'playlist' });
        }

        // 2. Quotas, as the Clips page charges them.
        const analysis = await consumeUsage(workspaceId, plan, 'clipAnalysis');
        if (!analysis.ok) return finish({ status: 'failed', message: analysis.body.message || 'Your clip allowance is used up.', clips: 0, sourceVideoId: video.videoId });
        try {
            const downloaded = await downloadSource(video);
            sourcePath = downloaded.path;
            // A pasted link without the YouTube API: fill in what the download reported.
            video = { ...video, title: video.title || downloaded.title || 'YouTube video', channelTitle: video.channelTitle || downloaded.channel || 'YouTube', channelId: video.channelId || downloaded.channelId || '' };
        } catch (err) {
            await refundUsage(workspaceId, plan, 'clipAnalysis');
            throw err;
        }
        const seconds = (await probe(sourcePath)).duration || video.durationS;
        const maxSeconds = Math.min(config.maxSourceMinutes, maxSourceMinutes(workspaceId, plan) || config.maxSourceMinutes) * 60;
        if (seconds > maxSeconds) {
            await refundUsage(workspaceId, plan, 'clipAnalysis');
            return finish({ status: 'failed', message: `This video is ${Math.round(seconds / 60)} minutes long; the limit is ${Math.round(maxSeconds / 60)} minutes.`, clips: 0, sourceVideoId: video.videoId });
        }
        const minutes = await consumeUsage(workspaceId, plan, 'transcribeMinutes', transcriptionMinutes(seconds));
        if (!minutes.ok) {
            await refundUsage(workspaceId, plan, 'clipAnalysis');
            return finish({ status: 'failed', message: minutes.body.message || 'Your transcription allowance is used up.', clips: 0, sourceVideoId: video.videoId });
        }

        const source: SourceVideo = video;
        // 3. Clip it (same pipeline and queue as the Clips page), as YouTube Shorts.
        const request: any = normalizeClipRequest({ platform: 'shorts', count: Math.min(6, remaining * 2), captionStyle: config.captionStyle, hookTitle: true, sourceName: video.title, prompt: config.keywords.length ? `Prefer moments about: ${config.keywords.join(', ')}` : '' });
        // Moments are picked on the small copy; only the best `remaining` at or above the minimum
        // score are rendered, from full-quality downloads of just those ranges.
        const best = (found: any[]) => found.filter((c) => (Number(c.score) || 0) >= config.minScore).sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, remaining);
        const rendered: any[] = [];
        const jobId = `autopilot_${uuidv4()}`;
        await enqueueClipJob(() =>
            createClips(
                request,
                { sourcePath, uid: config.ownerUid, workspaceId, plan: mediaPlan(workspaceId, plan), jobId, db, chooseClips: best, renderSources: (chosen: any[]) => fetchSections(source, chosen) },
                { onClip: async (clip: any) => void (!clip.error && rendered.push(clip)) }
            )
        );

        // 4. Write the copy, store the video, add to the inbox (or schedule).
        const keep = rendered;
        const credit = `Clip from "${video.title}" by ${video.channelTitle}: ${video.url}`;
        const slots = config.approvalRequired ? [] : nextSlots({ count: keep.length, times: config.postTimes, timeZone: config.timeZone, taken: await takenSlots(workspaceId) });
        let made = 0;
        for (const [i, clip] of keep.entries()) {
            // AI copy only within the allowance; past it, the finder's copy (no AI call at all).
            // If the AI call fails and the finder's copy is used, the credit goes back.
            const ai = await consumeUsage(workspaceId, plan, 'aiCalls');
            const copy = ai.ok ? await writeShortCopy(clip, { niche: config.keywords.join(', '), credit }) : finderCopy(clip, credit);
            if (ai.ok && copy.source === 'finder') await refundUsage(workspaceId, plan, 'aiCalls');
            const mediaUrl = await uploadLocalFile(clip.outputPath, `workspaces/${workspaceId}/autopilot`, 'video/mp4');
            const id = uuidv4();
            await items().doc(id).set({
                id,
                workspaceId,
                status: 'awaiting_approval',
                source: { videoId: video.videoId, title: video.title, channelTitle: video.channelTitle, channelId: video.channelId, url: video.url, views: video.views, publishedAt: video.publishedAt },
                clip: { start: clip.start, end: clip.end, duration: clip.duration, score: clip.score ?? null, scores: clip.scores ?? null, title: clip.title || '', hook: clip.hook || '', why: clip.why || '' },
                copy,
                mediaUrl,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
            });
            made += 1;
            fs.rm(clip.outputPath, { force: true }, () => {});
            if (!config.approvalRequired && slots[i]) {
                try {
                    await scheduleItem(workspaceId, id, slots[i], config, plan);
                } catch (err: any) {
                    // Stays in the inbox for a manual approve.
                    await items().doc(id).update({ scheduleError: err.message, updatedAt: new Date().toISOString() }).catch(() => {});
                }
            }
        }
        return finish({
            status: 'ok',
            message: made
                ? `${made} clip${made === 1 ? '' : 's'} from "${video.title}"${config.approvalRequired ? ' waiting for your approval' : ' scheduled'}.`
                : `No moment in "${video.title}" scored ${config.minScore} or more. Lower the minimum score to get more clips.`,
            clips: made,
            sourceVideoId: video.videoId,
        });
    } catch (err: any) {
        console.error(`[Autopilot] ${workspaceId} run failed:`, err?.message);
        return finish({ status: 'failed', message: err?.message || 'Autopilot run failed.', clips: 0 });
    } finally {
        if (sourcePath) fs.rm(sourcePath, { force: true }, () => {});
    }
}

/** Every 15 minutes: run each enabled workspace whose next run is due (one at a time). */
let timer: NodeJS.Timeout | null = null;
export function startAutopilotScheduler(intervalMs = 15 * 60 * 1000) {
    if (!autopilotEnabled() || timer) return;
    const tick = async () => {
        try {
            const snap = await configs().where('enabled', '==', true).get();
            for (const doc of snap.docs) {
                const next = Date.parse(doc.data().nextRunAt || '');
                if (Number.isFinite(next) && next > Date.now()) continue;
                const result = await runAutopilot(doc.id);
                console.log(`[Autopilot] ${doc.id}: ${result.status} — ${result.message}`);
            }
        } catch (err: any) {
            console.error('[Autopilot] scheduler tick failed:', err?.message);
        }
    };
    timer = setInterval(tick, intervalMs);
    setTimeout(tick, 60_000);
}
