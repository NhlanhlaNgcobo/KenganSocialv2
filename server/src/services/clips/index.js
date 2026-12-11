import fs from 'fs';
import os from 'os';
import path from 'path';
import { recentTrendContext } from './trend-context.js';
import axios from 'axios';
import { FieldValue } from 'firebase-admin/firestore';
import { FFMPEG, probe, run } from '../ffmpeg-runner.js';
import { CLIP_LENGTHS } from './find-clips.js';
import { selectClipMoments } from './select-clips.js';
import { capLength, PLATFORMS } from './platforms.js';
import { CAPTION_STYLES, LAYOUTS, RATIOS, renderClip } from './render-clip.js';
import { normalizeWords } from './transcript.js';
import { cloudTranscribe, useCloudTranscription } from './cloud-transcribe.js';
import { loadClipBrand } from './brand.js';

/**
 * Long video → ranked short clips, in the spirit of OpusClip:
 * transcribe → score visual/speech signals → pick standalone moments from the
 * transcript → render each clip reframed with captions.
 */

export { CAPTION_STYLES, CLIP_LENGTHS, LAYOUTS, PLATFORMS, RATIOS };

const PYTHON_URL = process.env.PYTHON_API_URL || 'http://localhost:8000';

export function normalizeClipRequest(body = {}) {
    const count = Math.round(Number(body.count) || 5);
    // A platform target (TikTok / Shorts / Reels) fixes the ratio and caps the length.
    const platform = PLATFORMS[body.platform] ? body.platform : null;
    const preset = platform ? PLATFORMS[platform] : null;
    const length = CLIP_LENGTHS[body.length] ? body.length : preset?.length || 'short';
    return {
        sourceUploadId: typeof body.sourceUploadId === 'string' ? body.sourceUploadId : '',
        sourceName: typeof body.sourceName === 'string' ? body.sourceName.slice(0, 120) : 'Video',
        count: Math.min(10, Math.max(1, count)),
        platform,
        length: capLength(platform, length),
        ratio: preset ? preset.ratio : RATIOS[body.ratio] ? body.ratio : '9:16',
        layout: LAYOUTS[body.layout] ? body.layout : 'auto',
        captionStyle: CAPTION_STYLES[body.captionStyle] ? body.captionStyle : 'bold',
        hookTitle: body.hookTitle !== false,
        // Stop after finding the moments and show an edit plan; nothing is cut until it is approved.
        reviewPlan: body.reviewPlan === true,
        progressBar: body.progressBar === true,
        // Brand kit (Marketing > Brand): logo on the clip, captions and bar in the brand colour.
        brand: body.brand === true,
        prompt: typeof body.prompt === 'string' ? body.prompt.replace(/\s+/g, ' ').trim().slice(0, 300) : '',
    };
}

function pythonError(error, step) {
    if (error.code === 'ECONNREFUSED') return new Error(`${step} needs the Kengan video service, which is not running.`);
    const detail = error.response?.data?.detail;
    return new Error(detail?.message || detail || error.response?.data?.error || error.message);
}

/**
 * Transcribes a source and finds its best moments, without rendering anything.
 * @returns {Promise<{ found: Array, words: Array, finder: string, note: string|null, duration: number }>}
 */
export async function analyzeSource(request, ctx, { onStage = () => {} } = {}) {
    const { sourcePath, uid, workspaceId, plan, jobId, db } = ctx;
    const info = await probe(sourcePath);
    if (!info.hasVideo) throw new Error('This file has no video track.');
    const duration = info.duration;
    const { min } = CLIP_LENGTHS[request.length];
    if (duration < Math.min(min, 10)) throw new Error('This video is too short to cut into clips.');
    onStage('Transcribing', 5, { duration });
    // The video service requires a workspace id; free starter clips (no account) have none.
    const pyWorkspace = workspaceId || 'free-clip';

    // The Python service reads and writes progress on a render_jobs document.
    const analysisJob = db.collection('render_jobs').doc(jobId);
    await analysisJob.set({
        jobId,
        workspaceId,
        userId: uid,
        type: 'clips',
        status: 'transcribing',
        progress: 0,
        createdAt: FieldValue.serverTimestamp(),
    });

    let transcription = { words: [] };
    // Long videos: Whisper through OpenRouter (minutes, with progress). Short ones, or if the cloud
    // fails: Whisper on this server's CPU in the video service.
    if (plan !== 'starter' && useCloudTranscription(duration)) {
        try {
            transcription = await cloudTranscribe(sourcePath, duration, { onProgress: (f) => onStage('Transcribing', 5 + Math.round(f * 24)) });
            await analysisJob.update({ transcription, status: 'analyzing' });
        } catch (error) {
            console.warn('[Clips] Cloud transcription failed, using the local model:', String(error.message).slice(0, 300));
            transcription = { words: [] };
        }
    }
    if (!transcription.words?.length) {
        const started = Date.now();
        const progressTimer = setInterval(() => {
            const elapsed = Math.round((Date.now() - started) / 1000);
            onStage(`Transcribing locally (${Math.floor(elapsed / 60)}m ${elapsed % 60}s elapsed)`, 5);
        }, 10000);
        progressTimer.unref?.();
        try {
            const { data } = await axios.post(`${PYTHON_URL}/process/transcribe`, { videoUrl: sourcePath, jobId, workspaceId: pyWorkspace, plan, analysisPreferences: {} }, { timeout: 10 * 60 * 1000 });
            transcription = data || { words: [] };
            await analysisJob.update({ transcription, status: 'analyzing' });
        } catch (error) {
            // Starter plans and silent videos still get clips from visual signals.
            console.warn('[Clips] Transcription unavailable:', pythonError(error, 'Transcription').message);
        } finally {
            clearInterval(progressTimer);
        }
    }
    const words = normalizeWords(transcription.words);
    onStage('Finding the best moments', 30, { words: words.length });

    const trendContext = await recentTrendContext(workspaceId);
    const selectionInput = { words, duration, count: request.count, length: request.length, prompt: request.prompt, trendContext };
    // With a substantial transcript, selecting moments does not require decoding every frame
    // of a long source. Each selected short still gets face-aware framing during rendering.
    const { clips: found, finder, note } = await selectClipMoments(selectionInput, async () => {
        let signalClips = [];
        try {
            const { max } = CLIP_LENGTHS[request.length];
            const { data } = await axios.post(
                `${PYTHON_URL}/process/analyze-viral`,
                {
                    videoUrl: sourcePath,
                    jobId,
                    workspaceId: pyWorkspace,
                    plan,
                    analysisPreferences: { mode: 'viral', keepCount: request.count * 2, minClipLength: Math.min(min, 20), maxClipLength: Math.min(max, 45) },
                },
                { timeout: 60 * 60 * 1000 }
            );
            signalClips = data?.clips || [];
        } catch (error) {
            console.warn('[Clips] Signal analysis unavailable:', pythonError(error, 'Analysis').message);
        }
        return signalClips;
    });
    if (!found.length) throw new Error(note || 'No clips could be found in this video.');
    return { found, words, finder, note, duration };
}

/** A small still of each clip's opening frame, for reviewing the edit plan. */
export async function planFrames(sourcePath, clips) {
    const frames = new Map();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-frames-'));
    try {
        for (const clip of clips) {
            const out = path.join(dir, `${clip.id}.jpg`);
            try {
                await run(FFMPEG, ['-hide_banner', '-y', '-ss', Math.max(0, clip.start + 0.4).toFixed(2), '-i', sourcePath, '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '6', out]);
                frames.set(clip.id, `data:image/jpeg;base64,${fs.readFileSync(out).toString('base64')}`);
            } catch {
                /* no frame: the plan shows a placeholder */
            }
        }
    } finally {
        fs.rm(dir, { recursive: true, force: true }, () => {});
    }
    return frames;
}

/**
 * Renders chosen clips. A clip's own `layout` (set when the user approved an edit plan) overrides
 * the project's.
 */
export async function renderClips(request, ctx, clips, words, { onStage = () => {}, onClip = () => {} } = {}) {
    const { sourcePath, workspaceId, jobId, db, renderSources } = ctx;
    const analysisJob = db.collection('render_jobs').doc(jobId);
    onStage(`Rendering clip 1 of ${clips.length}`, 40, { planned: clips.length });

    let brand = null;
    if (request.brand) {
        brand = await loadClipBrand(db, workspaceId).catch((error) => {
            console.warn('[Clips] Brand kit unavailable:', error.message);
            return null;
        });
    }

    let sections = new Map();
    if (renderSources) {
        onStage('Fetching the chosen moments in full quality', 38);
        sections = await renderSources(clips).catch((error) => {
            console.warn('[Clips] Full-quality sections unavailable, rendering from the analysis copy:', error.message);
            return new Map();
        });
    }

    const rendered = [];
    for (const [i, clip] of clips.entries()) {
        const base = 40 + (i / clips.length) * 58;
        onStage(`Rendering clip ${i + 1} of ${clips.length}`, Math.round(base));
        try {
            const section = sections.get(clip.id);
            const result = await renderClip({
                sourcePath: section?.path || sourcePath,
                sourceOffset: section?.path ? section.offset : 0,
                clip,
                words,
                ratio: request.ratio,
                layout: clip.layout || request.layout,
                captionStyle: words.length ? request.captionStyle : 'none',
                hookTitle: request.hookTitle,
                progressBar: request.progressBar,
                platform: request.platform,
                brand,
                onProgress: (p) => onStage(`Rendering clip ${i + 1} of ${clips.length}`, Math.round(base + (p / 100) * (58 / clips.length))),
            });
            const done = { ...clip, ...result, duration: Math.round((clip.end - clip.start) * 10) / 10, fullQuality: !!section?.path || !renderSources };
            rendered.push(done);
            await onClip(done);
        } catch (error) {
            console.error(`[Clips] Clip ${i + 1} failed:`, error.message);
            await onClip({ ...clip, error: error.message });
        }
    }
    for (const section of sections.values()) if (section?.path) fs.rm(section.path, { force: true }, () => {});
    if (!rendered.length) throw new Error('None of the clips could be rendered.');
    await analysisJob.set({ status: 'ready', progress: 100 }, { merge: true });
    return { rendered: rendered.length };
}

/**
 * Runs the whole pipeline (analyse, then render), reporting through hooks so the route owns persistence.
 * @param {object} request          normalizeClipRequest output
 * @param {object} ctx              { sourcePath, uid, workspaceId, plan, jobId, db, renderSources?, chooseClips? }
 *   renderSources(clips): optional; returns Map clipId → { path, offset } of full-quality sections
 *   to render from (the analysis then runs on a small copy in `sourcePath`). Missing ones use sourcePath.
 *   chooseClips(clips): optional; which of the found moments to render (e.g. only the best few).
 * @param {object} hooks            { onStage(stage, progress, extra), onClip(clip) }
 */
export async function createClips(request, ctx, hooks = {}) {
    const { finder, note, duration, found, words } = await analyzeSource(request, ctx, hooks);
    const clips = ctx.chooseClips ? ctx.chooseClips(found) : found;
    if (!clips.length) return { finder, note: note || 'No moment scored high enough to make a clip.', duration, skipped: found.length };
    (hooks.onStage || (() => {}))(`Rendering clip 1 of ${clips.length}`, 40, { finder, note, planned: clips.length });
    await renderClips(request, ctx, clips, words, hooks);
    return { finder, note, duration };
}
