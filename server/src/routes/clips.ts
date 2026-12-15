import { features, YOUTUBE_LINK_IMPORT_OFF } from '../utils/features';
import express from 'express';
import type { Request, Response } from 'express';
import path from 'path';
import os from 'os';
import fs from 'fs';
import axios from 'axios';
import { v4 as uuidv4 } from 'uuid';
import { db } from '../utils/firestore';
import { withWorkspace } from '../middleware/withWorkspace';
import { checkLimit, consumeUsage, isBeta, maxSourceMinutes, mediaPlan, planRateLimit, refundUsage } from '../middleware/planGate';
import { transcriptionMinutes } from '../utils/planLimits';
import { retentionMs } from '../jobs/temp-sweeper.js';
import { effectivePlan } from '../utils/trial';
import { probe } from '../services/ffmpeg-runner.js';
import { getUploadPath, storeUpload } from '../services/manual-edit.service.js';
import { signClipSourceUrl } from '../services/media-links.js';
import { enqueueClipJob } from '../services/clips/queue.js';
import { analyzeSource, CAPTION_STYLES, CLIP_LENGTHS, createClips, LAYOUTS, normalizeClipRequest, planFrames, PLATFORMS, RATIOS, renderClips } from '../services/clips/index.js';
import { applyApproval, buildEditPlan } from '../services/clips/edit-plan.js';
import { normalizeWords } from '../services/clips/transcript.js';

/**
 * Clips: long video → ranked short clips (OpusClip-style).
 *  GET    /api/clips/options   lengths, ratios, layouts, platforms, caption templates
 *  POST   /api/clips           { sourceUploadId, platform, count, length, ratio, layout, captionStyle, hookTitle, progressBar, prompt }
 *  POST   /api/clips/from-url  { url, rightsConfirmed: true, ...same settings }  YouTube link → clips
 *  POST   /api/clips/:id/approve  { clips: [{ id, keep, start, end, title, hook, caption, layout }], settings }
 *         renders an edit plan (projects created with reviewPlan: true stop at 'awaiting_approval')
 *  GET    /api/clips           this workspace's recent projects
 *  GET    /api/clips/:id       one project with its clips
 *  DELETE /api/clips/:id
 * Clip files download through /api/video/manual-edit/download/:filename (workspace members only).
 *
 * Projects run in this process. A running project touches `updatedAt` at least every
 * HEARTBEAT_MS (also while it waits in the queue or downloads), so a project still marked
 * 'processing' with no update for STALE_AFTER_MS was lost (e.g. the server restarted) and is
 * reported as failed.
 */
const router = express.Router();
const projects = db.collection('clip_projects');

// withWorkspace lets users without a workspace through with workspaceId = null;
// clip projects are always scoped to a workspace, so those requests stop here.
router.use(withWorkspace, (req: Request, res: Response, next) => {
    if (!(req as any).workspaceId) return res.status(403).json({ error: 'Create or join a workspace first.' });
    next();
});

const HEARTBEAT_MS = 5 * 60 * 1000;
const STALE_AFTER_MS = 20 * 60 * 1000;
const STALE_ERROR = 'Processing stopped before it finished (the server restarted or the job was interrupted). Delete this project and try again.';

/** Keeps `updatedAt` fresh while a project is alive, so it isn't mistaken for a lost one. Returns a stop function. */
function startHeartbeat(ref: FirebaseFirestore.DocumentReference) {
    const timer = setInterval(() => {
        ref.update({ updatedAt: new Date().toISOString() }).catch(() => {});
    }, HEARTBEAT_MS);
    timer.unref?.();
    return () => clearInterval(timer);
}

function isStale(p: any): boolean {
    if (p?.status !== 'processing') return false;
    const last = Date.parse(p.updatedAt || p.createdAt || '');
    return Number.isFinite(last) && Date.now() - last > STALE_AFTER_MS;
}

/** Marks a lost 'processing' project as failed (best effort) and returns the corrected data. */
function settleStale(ref: FirebaseFirestore.DocumentReference, p: any) {
    if (!isStale(p)) return p;
    const update = { status: 'failed', stage: 'Failed', error: STALE_ERROR, errorCode: 'INTERRUPTED', updatedAt: new Date().toISOString() };
    ref.update(update).catch((error: any) => console.warn(`[Clips] Could not mark project ${p.id} as failed:`, error.message));
    return { ...p, ...update };
}

// Clip projects are CPU heavy: run them one at a time.
function enqueue<T>(task: () => Promise<T>): Promise<T> {
    return enqueueClipJob(task) as Promise<T>;
}

/** Persistence hooks for a running project: progress on the doc, each finished clip stored and listed. */
function projectHooks(ref: FirebaseFirestore.DocumentReference, id: string, uid: string, workspaceId: string) {
    let lastWrite = 0;
    const clips: any[] = [];
    return {
        onStage: (stage: string, progress: number, extra: Record<string, unknown> = {}) => {
            const nowMs = Date.now();
            const important = Object.keys(extra).length > 0 || !stage.startsWith('Rendering');
            if (!important && nowMs - lastWrite < 1500) return;
            lastWrite = nowMs;
            ref.update({ stage, progress, ...extra, updatedAt: new Date().toISOString() }).catch(() => {});
        },
        onClip: async (clip: any) => {
            if (clip.error) {
                clips.push({ id: clip.id, rank: clip.rank, title: clip.title, start: clip.start, end: clip.end, error: clip.error });
            } else {
                const filename = path.basename(clip.outputPath);
                const outputUploadId = uuidv4();
                storeUpload(outputUploadId, clip.outputPath, uid);
                // The download route authorises files through manual_edit_jobs.
                await db.collection('manual_edit_jobs').doc(`${id}_${clip.id}`).set({
                    id: `${id}_${clip.id}`,
                    userId: uid,
                    workspaceId,
                    type: 'clip',
                    projectId: id,
                    status: 'completed',
                    outputPath: clip.outputPath,
                    outputFilename: filename,
                    createdAt: new Date().toISOString(),
                });
                const { outputPath, ...rest } = clip;
                clips.push({ ...rest, outputUploadId, downloadUrl: `/api/video/manual-edit/download/${filename}` });
            }
            await ref.update({ clips, updatedAt: new Date().toISOString() });
        },
    };
}

type RunContext = { sourcePath: string; uid: string; workspaceId: string; plan: string };

/**
 * Runs a clip project in the background queue and records progress, clips and the result on its doc.
 * With `request.reviewPlan` it stops after finding the moments and saves an edit plan
 * (status 'awaiting_approval'); `approved` then renders exactly the clips the user approved.
 */
async function runProject(
    ref: FirebaseFirestore.DocumentReference,
    id: string,
    request: any,
    { sourcePath, uid, workspaceId, plan }: RunContext,
    approved: { clips: any[]; words: any[] } | null = null
) {
    const hooks = projectHooks(ref, id, uid, workspaceId);
    const stopHeartbeat = startHeartbeat(ref);
    // The video service picks its speech model by plan; trials use Creator Starter's.
    const ctx = { sourcePath, uid, workspaceId, plan: mediaPlan(workspaceId, plan), jobId: `clips_${id}`, db };
    try {
        if (approved) {
            await enqueue(() => renderClips(request, ctx, approved.clips, approved.words, hooks));
            await ref.update({ status: 'completed', stage: 'Done', progress: 100, updatedAt: new Date().toISOString() });
            return;
        }
        if (request.reviewPlan) {
            const found: any = await enqueue(async () => {
                const result: any = await analyzeSource(request, ctx, hooks);
                hooks.onStage('Preparing the edit plan', 36);
                return { ...result, frames: await planFrames(sourcePath, result.found) };
            });
            await ref.update({
                status: 'awaiting_approval',
                stage: 'Review the plan',
                progress: 40,
                finder: found.finder,
                note: found.note || null,
                duration: found.duration,
                editPlan: buildEditPlan(found.found, found.words, request, found.duration, found.frames),
                // The source is cleaned up on the temp sweeper's clock; after that the plan can't be cut.
                planExpiresAt: planExpiry(sourcePath),
                updatedAt: new Date().toISOString(),
            });
            return;
        }
        const result: any = await enqueue(() => createClips(request, ctx, hooks));
        await ref.update({
            status: 'completed',
            stage: 'Done',
            progress: 100,
            finder: result.finder,
            note: result.note || null,
            duration: result.duration,
            updatedAt: new Date().toISOString(),
        });
    } catch (error: any) {
        console.error(`[Clips] Project ${id} failed:`, error.message);
        await ref.update({ status: 'failed', stage: 'Failed', error: error.message, updatedAt: new Date().toISOString() }).catch(() => {});
    } finally {
        stopHeartbeat();
    }
}

const YOUTUBE_URL = /^https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|live\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/;
const PYTHON_URL = process.env.PYTHON_API_URL || 'http://localhost:8000';
// Shared with the video service and the clip renderer (render-clip.js uses the same folder).
const IMPORT_DIR = path.join(os.tmpdir(), 'kengan-renders');

router.get('/options', withWorkspace, (_req: Request, res: Response) => {
    res.json({
        lengths: Object.entries(CLIP_LENGTHS as Record<string, { label: string }>).map(([id, l]) => ({ id, label: l.label })),
        ratios: Object.keys(RATIOS),
        layouts: Object.entries(LAYOUTS as Record<string, { label: string; description: string }>).map(([id, l]) => ({ id, ...l })),
        platforms: Object.entries(PLATFORMS as Record<string, { label: string; ratio: string; length: string; maxLength: string }>).map(([id, p]) => ({
            id,
            label: p.label,
            ratio: p.ratio,
            length: p.length,
            maxLength: p.maxLength,
        })),
        captionStyles: Object.entries(CAPTION_STYLES as Record<string, { label: string; description: string }>).map(([id, s]) => ({ id, label: s.label, description: s.description })),
    });
});

/**
 * Checks a source video against the plan: its length must be within MAX_SOURCE_MINUTES, and its
 * transcription (rounded up to whole hours) is taken from the monthly transcription allowance.
 * Returns null when allowed, or an error message.
 */
async function chargeSource(sourcePath: string, workspaceId: string, plan: string): Promise<{ status: number; body: any } | null> {
    let seconds = 0;
    try {
        seconds = (await probe(sourcePath)).duration || 0;
    } catch {
        return { status: 400, body: { error: 'This file could not be read as a video. Try exporting it again as MP4.' } };
    }
    const limitPlan = mediaPlan(workspaceId, plan);
    const maxMinutes = maxSourceMinutes(workspaceId, plan);
    if (seconds / 60 > maxMinutes) {
        const who = isBeta(workspaceId) ? 'During the beta, KenganSocial turns' : limitPlan === plan ? 'Your plan turns' : 'During your free trial, KenganSocial turns';
        return {
            status: 402,
            body: {
                error: 'VIDEO_TOO_LONG',
                message: `This video is ${Math.round(seconds / 60)} minutes long. ${who} videos of up to ${maxMinutes} minutes into clips. Trim it or upgrade.`,
                upgradeUrl: '/settings/billing',
            },
        };
    }
    const usage = await consumeUsage(workspaceId, plan, 'transcribeMinutes', transcriptionMinutes(seconds));
    return usage.ok ? null : { status: usage.status, body: usage.body };
}

router.post('/', withWorkspace, planRateLimit(), checkLimit('clipAnalysis'), async (req: Request, res: Response) => {
    const request: any = normalizeClipRequest(req.body);
    const uid = (req as any).uid;
    const workspaceId = (req as any).workspaceId;
    const plan = (req as any).plan;

    const sourcePath = request.sourceUploadId ? getUploadPath(request.sourceUploadId, uid) : null;
    if (!sourcePath) {
        await refundUsage(workspaceId, plan, 'clipAnalysis');
        return res.status(400).json({ error: 'Upload the video first. If you already did, upload it again.' });
    }
    const refused = await chargeSource(sourcePath, workspaceId, plan);
    if (refused) {
        await refundUsage(workspaceId, plan, 'clipAnalysis');
        return res.status(refused.status).json(refused.body);
    }

    const id = uuidv4();
    const ref = projects.doc(id);
    const now = new Date().toISOString();
    const { sourceUploadId, ...settings } = request;
    try {
        await ref.set({
            id,
            workspaceId,
            userId: uid,
            status: 'processing',
            stage: 'Queued',
            progress: 0,
            request: settings,
            sourceName: request.sourceName,
            // Kept so thumbnails can use clean frames from the original (before captions are burned in).
            sourceUploadId,
            clips: [],
            createdAt: now,
            updatedAt: now,
        });
    } catch (error: any) {
        console.error('[Clips] Could not create project:', error.message);
        return res.status(500).json({ error: 'Could not start the clip project. Try again.' });
    }
    res.status(202).json({ id, status: 'processing' });

    runProject(ref, id, request, { sourcePath, uid, workspaceId, plan });
});

/**
 * YouTube link → clips. The video service downloads the video (yt-dlp) into the shared render folder,
 * then the normal pipeline runs. Only for videos the user owns or has the rights to repurpose.
 */
router.post('/from-url', withWorkspace, planRateLimit(), checkLimit('clipAnalysis'), async (req: Request, res: Response) => {
    if (!features.youtubeLinkImport()) return res.status(403).json({ error: YOUTUBE_LINK_IMPORT_OFF, code: 'YOUTUBE_LINK_IMPORT_OFF' });
    const url = String(req.body?.url || '').trim();
    const match = YOUTUBE_URL.exec(url);
    if (!match) return res.status(400).json({ error: 'Paste a YouTube video link (youtube.com/watch, youtu.be or /shorts).' });
    if (req.body?.rightsConfirmed !== true) {
        return res.status(400).json({ error: 'Confirm that you own this video or have permission to repurpose it.' });
    }

    const uid = (req as any).uid;
    const workspaceId = (req as any).workspaceId;
    const plan = (req as any).plan;
    const request: any = normalizeClipRequest({ ...req.body, sourceName: 'YouTube video' });
    const { sourceUploadId, ...settings } = request;

    const id = uuidv4();
    const ref = projects.doc(id);
    const now = new Date().toISOString();
    try {
        await ref.set({
            id,
            workspaceId,
            userId: uid,
            status: 'processing',
            stage: 'Downloading from YouTube',
            progress: 1,
            request: settings,
            sourceName: 'YouTube video',
            source: { type: 'youtube', url, videoId: match[1] },
            clips: [],
            createdAt: now,
            updatedAt: now,
        });
    } catch (error: any) {
        console.error('[Clips] Could not create project:', error.message);
        return res.status(500).json({ error: 'Could not start the clip project. Try again.' });
    }
    res.status(202).json({ id, status: 'processing' });

    let sourcePath: string;
    const stopHeartbeat = startHeartbeat(ref);
    try {
        fs.mkdirSync(IMPORT_DIR, { recursive: true });
        const { data } = await axios.post(`${PYTHON_URL}/process/download-url`, { url, outputDir: IMPORT_DIR }, { timeout: 45 * 60 * 1000 });
        sourcePath = data.path;
        const refused = await chargeSource(sourcePath, workspaceId, plan);
        if (refused) {
            await refundUsage(workspaceId, plan, 'clipAnalysis');
            fs.rm(sourcePath, { force: true }, () => {});
            await ref.update({ status: 'failed', stage: 'Failed', error: refused.body.message || refused.body.error, errorCode: refused.body.error, updatedAt: new Date().toISOString() }).catch(() => {});
            return;
        }
        const sourceName = String(data.title || 'YouTube video').slice(0, 150);
        request.sourceName = sourceName;
        const importedUploadId = uuidv4();
        storeUpload(importedUploadId, sourcePath, uid);
        await ref.update({
            sourceName,
            // Kept so an edit plan can be rendered later and thumbnails can use clean frames.
            sourceUploadId: importedUploadId,
            source: { type: 'youtube', url, videoId: data.videoId || match[1], channel: data.channel || null, channelId: data.channelId || null },
            stage: 'Queued',
            progress: 3,
            updatedAt: new Date().toISOString(),
        });
    } catch (error: any) {
        const detail = error.response?.data?.detail?.message || (error.code === 'ECONNREFUSED' ? 'The video service is not running.' : error.message);
        // YouTube often blocks automated downloads ("confirm you're not a bot"), especially from servers.
        const blocked = /not a bot|sign in to confirm|cookies|HTTP Error 429|Too Many Requests/i.test(detail);
        const message = blocked
            ? 'YouTube blocked the automatic download. Download the video from YouTube Studio (Content → ⋮ → Download) and upload the file instead.'
            : `Could not import the video: ${detail}`;
        console.error(`[Clips] YouTube import for ${id} failed:`, detail);
        await ref
            .update({ status: 'failed', stage: 'Failed', error: message, errorCode: blocked ? 'YOUTUBE_BLOCKED' : 'IMPORT_FAILED', updatedAt: new Date().toISOString() })
            .catch(() => {});
        return;
    } finally {
        stopHeartbeat();
    }
    runProject(ref, id, request, { sourcePath, uid, workspaceId, plan });
});

router.get('/', withWorkspace, async (req: Request, res: Response) => {
    try {
        const snap = await projects.where('workspaceId', '==', (req as any).workspaceId).limit(60).get();
        const list = snap.docs
            .map((d: any) => settleStale(d.ref, d.data()))
            .sort((a: any, b: any) => String(b.createdAt).localeCompare(String(a.createdAt)))
            .slice(0, 30)
            .map((p: any) => ({
                id: p.id,
                sourceName: p.sourceName,
                sourceType: p.source?.type || 'upload',
                status: p.status,
                stage: p.stage,
                progress: p.progress,
                createdAt: p.createdAt,
                clipCount: (p.clips || []).filter((c: any) => !c.error).length,
                plannedCount: p.editPlan?.items?.length || 0,
                poster: (p.clips || []).find((c: any) => c.poster)?.poster || null,
                topScore: Math.max(0, ...(p.clips || []).map((c: any) => c.score || 0)),
            }));
        res.json({ projects: list });
    } catch (error: any) {
        console.error('[Clips] List failed:', error.message);
        res.status(500).json({ error: 'Could not load your clip projects.' });
    }
});

async function loadOwned(req: Request, res: Response) {
    const id = String(req.params.id || '');
    if (!/^[0-9a-f-]{36}$/.test(id)) {
        res.status(404).json({ error: 'Project not found' });
        return null;
    }
    const doc = await projects.doc(id).get();
    const data: any = doc.exists ? doc.data() : null;
    // Tenant isolation: another workspace's project looks the same as a missing one.
    if (!data || data.workspaceId !== (req as any).workspaceId) {
        res.status(404).json({ error: 'Project not found' });
        return null;
    }
    return { doc, data };
}

router.get('/:id', withWorkspace, async (req: Request, res: Response) => {
    try {
        const found = await loadOwned(req, res);
        if (found) res.json({ project: settleStale(found.doc.ref, found.data) });
    } catch (error: any) {
        res.status(500).json({ error: 'Could not load this project.' });
    }
});

/** When an edit plan stops being approvable: the source upload's age plus the temp retention. */
function planExpiry(sourcePath: string) {
    let uploaded = Date.now();
    try {
        uploaded = fs.statSync(sourcePath).mtimeMs;
    } catch {
        // keep now
    }
    return new Date(uploaded + retentionMs()).toISOString();
}

/** A 1-hour link to play this project's source video (plan review previews). 410 once it is gone. */
router.get('/:id/source-link', withWorkspace, async (req: Request, res: Response) => {
    try {
        const found = await loadOwned(req, res);
        if (!found) return;
        const p = found.data;
        const file = p.sourceUploadId ? getUploadPath(p.sourceUploadId, p.userId) : null;
        if (!file || !fs.existsSync(file)) return res.status(410).json({ error: 'The original video is no longer on the server.', code: 'SOURCE_GONE' });
        res.json({ url: signClipSourceUrl(p.id), expiresIn: 3600 });
    } catch (error: any) {
        console.error('[Clips] Source link failed:', error.message);
        if (!res.headersSent) res.status(500).json({ error: 'Could not prepare the video. Try again.' });
    }
});

/**
 * Approves an edit plan: only the kept clips are cut, with the user's trims, text and framing.
 * The project moves from 'awaiting_approval' to 'processing' in a transaction, so a plan renders once.
 */
router.post('/:id/approve', withWorkspace, planRateLimit(), async (req: Request, res: Response) => {
    try {
        const found = await loadOwned(req, res);
        if (!found) return;
        const p = found.data;
        if (p.status !== 'awaiting_approval' || !p.editPlan) return res.status(409).json({ error: 'This plan is not waiting for approval.' });

        const job = await db.collection('render_jobs').doc(`clips_${p.id}`).get().catch(() => null);
        const words = normalizeWords(job?.exists ? job.data()?.transcription?.words : []);
        let approved: any;
        try {
            approved = applyApproval(p.editPlan, req.body, { words, layouts: LAYOUTS, captionStyles: CAPTION_STYLES });
        } catch (error: any) {
            if (error.code === 'BAD_PLAN') return res.status(400).json({ error: error.message });
            throw error;
        }

        // The upload belongs to whoever started the project (a teammate may approve it).
        const sourcePath = p.sourceUploadId ? getUploadPath(p.sourceUploadId, p.userId) : null;
        if (!sourcePath || !fs.existsSync(sourcePath)) {
            // The plan can never be cut now: close it (once) and give the clip analysis back. The
            // transcription minutes stay used: that work was done to build the plan.
            const closed = await db.runTransaction(async (t: any) => {
                const snap = await t.get(found.doc.ref);
                if (snap.data()?.status !== 'awaiting_approval') return false;
                t.update(found.doc.ref, { status: 'failed', stage: 'Plan expired', error: 'This plan expired: the original video is no longer on the server. Start a new project to cut these clips.', errorCode: 'PLAN_EXPIRED', updatedAt: new Date().toISOString() });
                return true;
            });
            if (closed) await refundUsage(p.workspaceId, (req as any).plan, 'clipAnalysis');
            return res.status(410).json({ error: 'The original video is no longer on the server. Start a new project to cut these clips.', code: 'SOURCE_GONE' });
        }

        const request = { ...p.request, ...approved.settings, sourceName: p.sourceName };
        const claimed = await db.runTransaction(async (t: any) => {
            const snap = await t.get(found.doc.ref);
            if (snap.data()?.status !== 'awaiting_approval') return false;
            t.update(found.doc.ref, {
                status: 'processing',
                stage: 'Queued',
                progress: 40,
                request,
                approval: {
                    by: (req as any).uid,
                    at: new Date().toISOString(),
                    kept: approved.clips.length,
                    dropped: p.editPlan.items.length - approved.clips.length,
                    trimmed: approved.clips.filter((c: any) => c.edited).length,
                },
                updatedAt: new Date().toISOString(),
            });
            return true;
        });
        if (!claimed) return res.status(409).json({ error: 'This plan was already approved.' });
        res.status(202).json({ id: p.id, status: 'processing', clips: approved.clips.length });

        runProject(found.doc.ref, p.id, request, { sourcePath, uid: p.userId, workspaceId: p.workspaceId, plan: (req as any).plan }, { clips: approved.clips, words });
    } catch (error: any) {
        console.error('[Clips] Approve failed:', error.message);
        if (!res.headersSent) res.status(500).json({ error: 'Could not start the clips. Try again.' });
    }
});

router.delete('/:id', withWorkspace, async (req: Request, res: Response) => {
    try {
        const found = await loadOwned(req, res);
        if (!found) return;
        // A lost (stale) project can be deleted; a live one can't, because it is still writing to its doc.
        if (found.data.status === 'processing' && !isStale(found.data)) return res.status(409).json({ error: 'This project is still processing.' });
        await found.doc.ref.delete();
        res.json({ success: true });
    } catch (error: any) {
        res.status(500).json({ error: 'Could not delete this project.' });
    }
});

/**
 * Clip projects run in this process only, so at startup any project still 'processing' was cut off
 * by a restart: mark it failed straight away (instead of 20 minutes later) and give the allowance back.
 */
export async function recoverInterruptedClipProjects(): Promise<number> {
    const snap = await projects.where('status', '==', 'processing').limit(500).get();
    for (const doc of snap.docs) {
        const p = doc.data();
        await doc.ref.update({ status: 'failed', stage: 'Failed', error: STALE_ERROR, errorCode: 'INTERRUPTED', updatedAt: new Date().toISOString() }).catch(() => {});
        if (!p.workspaceId) continue;
        const ws = await db.collection('workspaces').doc(p.workspaceId).get().catch(() => null);
        if (ws?.exists) await refundUsage(p.workspaceId, effectivePlan(ws.data()), 'clipAnalysis');
    }
    return snap.size;
}

export default router;
