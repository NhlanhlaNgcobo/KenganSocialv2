import { recentTrendContext } from '../clips/trend-context.js';
import fs from 'fs';
import axios from 'axios';
import { getFirestore as firebaseFirestore } from 'firebase-admin/firestore';
import { normalizeWords } from '../clips/transcript.js';
import { cloudTranscribe, useCloudTranscription } from '../clips/cloud-transcribe.js';
import { probe } from '../ffmpeg-runner.js';
import { planEdit } from './planner.js';
import { resolveBroll } from './broll-assets.js';
import { enrichProfile, profileFromMetrics, sanitizeProfile } from './profile.js';
import { cleanName, newTemplate, referenceFrom, withReference } from './templates.js';
import { uploadFile } from '../storage.service.js';
import { clipOptions, combinePlans } from './vlog.js';
import { aiFeature } from '../../config/ai-features.ts';
import path from 'path';

/**
 * AI Edit background jobs, run in this process one at a time (video analysis is CPU-heavy).
 * Progress lives in ai_edit_jobs/{id}; the client polls it.
 *
 *  style: reference video (link or upload) → measured, then added to a new or existing edit template
 *         (services/ai-edit/templates.js); the reference file is deleted once measured
 *  edit:  editor upload + style → edit plan the editor applies to its timeline
 */

const PYTHON_URL = process.env.PYTHON_API_URL || 'http://localhost:8000';
const db = () => firebaseFirestore();
export const jobs = () => db().collection('ai_edit_jobs');
export const STALE_AFTER_MS = 30 * 60 * 1000;

const now = () => new Date().toISOString();

/** Keeps updatedAt fresh while a job waits or runs, so long footage is not mistaken for a lost job. */
function heartbeat(ref) {
    const timer = setInterval(() => ref.update({ updatedAt: now() }).catch(() => {}), 5 * 60 * 1000);
    return () => clearInterval(timer);
}

function pythonError(error, what) {
    if (error.code === 'ECONNREFUSED') return new Error('The video service is not running.');
    const detail = error.response?.data?.detail;
    const message = (typeof detail === 'object' ? detail?.message : detail) || error.response?.data?.error || error.message;
    return new Error(`${what} failed: ${message}`);
}

/** A video title cut to about 40 characters at a word boundary, for naming a template after it. */
export function shortTitle(title) {
    const clean = String(title).replace(/\s+/g, ' ').trim();
    if (clean.length <= 40) return clean;
    const cut = clean.slice(0, 41);
    const at = cut.lastIndexOf(' ');
    return (at > 15 ? cut.slice(0, at) : clean.slice(0, 40)).replace(/[\s,;:!?(–-]+$/, '');
}

/** Deletes a reference video once measured, but only inside the import folder it was saved to. */
export function removeReference(videoPath, outputDir) {
    if (!videoPath || !outputDir) return false;
    const rel = path.relative(path.resolve(outputDir), path.resolve(videoPath));
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
    fs.rm(videoPath, { force: true }, () => {});
    return true;
}

/**
 * A reference's keyframe thumbnail (a JPEG data URL) stored as a file, keeping only its link: a
 * template holds up to 10 references, and inline thumbnails could push it past Firestore's 1 MiB
 * document limit. No thumbnail rather than an inline one if the upload fails.
 */
async function storedThumbnail(dataUrl, workspaceId) {
    const match = /^data:image\/jpeg;base64,(.+)$/.exec(String(dataUrl || ''));
    if (!match) return null;
    try {
        return await uploadFile(Buffer.from(match[1], 'base64'), `workspaces/${workspaceId}/edit_styles`, 'image/jpeg');
    } catch (error) {
        console.warn('[AI Edit] Reference thumbnail not stored:', error.message);
        return null;
    }
}

async function stage(ref, stageName, progress, extra = {}) {
    await ref.update({ stage: stageName, progress, updatedAt: now(), ...extra }).catch(() => {});
}

/**
 * Same rule as Clips: long footage goes to cloud Whisper (minutes instead of roughly the video's
 * length on CPU) on paid plans; short footage, or a cloud failure, uses the video service.
 */
async function transcribe(videoPath, jobKey, workspaceId, plan, { language = null, onProgress = null } = {}) {
    const duration = (await probe(videoPath).catch(() => null))?.duration || 0;
    if (plan !== 'starter' && duration > 0 && useCloudTranscription(duration)) {
        try {
            const { words } = await cloudTranscribe(videoPath, duration, { language: language || undefined, onProgress: (f) => onProgress?.(f, null) });
            if (words.length) return normalizeWords(words);
        } catch (error) {
            console.warn('[AI Edit] Cloud transcription failed, using the local model:', String(error.message).slice(0, 300));
        }
    }
    // Local Whisper reports how far through the audio it is; poll it so the job shows real progress
    // and time left instead of sitting on one number for minutes.
    const poll = onProgress
        ? setInterval(async () => {
              try {
                  const { data } = await axios.get(`${PYTHON_URL}/process/transcribe-progress/${encodeURIComponent(jobKey)}`, { timeout: 3000 });
                  const fraction = Number(data?.fraction) || 0;
                  const left = fraction > 0.03 ? (Number(data.elapsed) / fraction) * (1 - fraction) : null;
                  onProgress(fraction, left);
              } catch {
                  /* not started yet (queued behind another job) or already finished */
              }
          }, 3000)
        : null;
    try {
        const { data } = await axios.post(`${PYTHON_URL}/process/transcribe`, { videoUrl: videoPath, jobId: jobKey, workspaceId, plan, language }, { timeout: 2 * 60 * 60 * 1000 });
        return normalizeWords(data?.words || []);
    } finally {
        if (poll) clearInterval(poll);
    }
}

/** "about 3 min left", "under a minute left", or '' when unknown. */
export function timeLeft(seconds) {
    if (!Number.isFinite(seconds) || seconds == null) return '';
    if (seconds < 60) return 'under a minute left';
    return `about ${Math.round(seconds / 60)} min left`;
}

/**
 * @param {FirebaseFirestore.DocumentReference} ref job document
 * @param {{ videoPath: string, outputDir: string, source: object, workspaceId: string, uid: string, plan: string, name?: string, templateId?: string }} ctx
 */
export async function runStyleJob(ref, ctx) {
    const stop = heartbeat(ref);
    {
        let { videoPath, source, workspaceId, uid, plan } = ctx;
        try {
            if (!videoPath && source.url) {
                await stage(ref, 'Downloading the reference', 5);
                const { data } = await axios.post(`${PYTHON_URL}/process/download-reference`, { url: source.url, outputDir: ctx.outputDir }, { timeout: 20 * 60 * 1000 });
                videoPath = data.path;
                source = { ...source, title: String(data.title || '').slice(0, 80), platform: data.platform || null };
            }
            await stage(ref, 'Measuring cuts, colour and captions', 15);
            const { data: metrics } = await axios
                .post(`${PYTHON_URL}/process/analyze-style`, { videoPath }, { timeout: 30 * 60 * 1000 })
                .catch((e) => {
                    throw pythonError(e, 'Style analysis');
                });

            await stage(ref, 'Listening to the pacing', 55);
            let words = [];
            try {
                words = await transcribe(videoPath, `aiedit_${ref.id}`, workspaceId, plan);
            } catch (error) {
                console.warn('[AI Edit] Reference transcription skipped:', error.message);
            }

            await stage(ref, 'Saving to the template', 80);
            const measured = profileFromMetrics(metrics, words);
            const keyframes = metrics.keyframes || [];
            const opening = words.filter((w) => w.start < 12).map((w) => w.text).join(' ');
            // The AI fills in what pixels can't tell (caption case, hook type) only when style learning
            // AI is switched on; the measurements alone make a complete template.
            const named = aiFeature('styleLearning') ? await enrichProfile(measured, { keyframes, transcript: opening, title: source.title || '' }) : measured;
            const thumbnail = await storedThumbnail(keyframes[1] || keyframes[0] || null, workspaceId);
            const reference = referenceFrom(sanitizeProfile({ ...named, source }), { id: ref.id, source, thumbnail });

            const templates = db().collection('workspaces').doc(workspaceId).collection('edit_styles');
            const styleRef = ctx.templateId ? templates.doc(ctx.templateId) : templates.doc(ref.id);
            await db().runTransaction(async (t) => {
                const snap = await t.get(styleRef);
                if (ctx.templateId) {
                    if (!snap.exists) throw new Error('The template was deleted while this reference was being learned.');
                    // Retried job: the reference is already in.
                    if ((snap.data().references || []).some((r) => r.id === reference.id)) return;
                    t.set(styleRef, withReference(snap.data(), reference, now()));
                } else if (!snap.exists) {
                    const name = cleanName(ctx.name) || (named.name && named !== measured ? named.name : '') || (source.title ? `${shortTitle(source.title)} style` : 'My template');
                    t.set(styleRef, newTemplate({ id: styleRef.id, name, reference, createdBy: uid, now: now() }));
                }
            });
            // Only the measurements are kept: the reference video itself is deleted.
            removeReference(videoPath, ctx.outputDir);
            await ref.update({ status: 'completed', stage: 'Done', progress: 100, styleId: styleRef.id, updatedAt: now() });
        } catch (error) {
            console.error(`[AI Edit] Style job ${ref.id} failed:`, error.message);
            throw error;
        } finally {
            stop();
            // Shared-volume retention removes reference files after retry/recovery is possible.
        }
    }
}

/**
 * @param {FirebaseFirestore.DocumentReference} ref job document
 * @param {{ videoPath: string, profile: object, options: object, workspaceId: string, plan: string }} ctx
 */
export async function runEditJob(ref, ctx) {
    const stop = heartbeat(ref);
    const { profile, options, workspaceId, plan } = ctx;
    // One clip, or a vlog: several clips edited one by one and joined (services/ai-edit/vlog.js).
    const videoPaths = Array.isArray(ctx.videoPaths) && ctx.videoPaths.length ? ctx.videoPaths : [ctx.videoPath];
    const durations = Array.isArray(ctx.durations) ? ctx.durations : videoPaths.map(() => 1);
    const many = videoPaths.length > 1;
    try {
        const trendContext = await recentTrendContext(workspaceId);
        const plans = [];
        for (const [i, videoPath] of videoPaths.entries()) {
            // Progress spread over the clips: each one is transcribed, analysed, then planned.
            const span = 90 / videoPaths.length;
            const at = (f) => Math.round(5 + i * span + f * span);
            const label = many ? ` (clip ${i + 1} of ${videoPaths.length})` : '';
            await stage(ref, `Transcribing your footage${label}`, at(0.05));
            let words = [];
            try {
                // Transcription is most of the wait: 5% → 45% of this clip's share, with time left.
                const onProgress = (fraction, left) => {
                    const pct = Math.round(fraction * 100);
                    const eta = timeLeft(left);
                    stage(ref, `Transcribing your footage${label}: ${pct}%${eta ? `, ${eta}` : ''}`, at(0.05 + 0.4 * fraction)).catch(() => {});
                };
                words = await transcribe(videoPath, `aiedit_${ref.id}${many ? `_${i}` : ''}`, workspaceId, plan, { language: options.language === 'auto' ? null : options.language, onProgress });
            } catch (error) {
                // Music-only or silent footage still gets framing, grade and titles.
                console.warn('[AI Edit] Footage transcription unavailable:', error.message);
            }

            await stage(ref, `Finding faces and speakers${label}`, at(0.45), { words: words.length });
            const { data: footage } = await axios
                .post(`${PYTHON_URL}/process/analyze-footage`, { videoPath }, { timeout: 60 * 60 * 1000 })
                .catch((e) => {
                    throw pythonError(e, many ? `Footage analysis of clip ${i + 1}` : 'Footage analysis');
                });

            await stage(ref, `Editing: cuts, zooms, captions and titles${label}`, at(0.75));
            plans.push(await planEdit({ words, footage, profile, options: many ? clipOptions(options, i, durations) : options, trendContext }));
        }
        const editPlan = many ? combinePlans(plans) : plans[0];
        // Stock footage for the B-roll cues, once for the whole edit (no clip repeats across a vlog).
        if (editPlan.broll?.length) {
            await stage(ref, 'Finding B-roll footage', 95);
            const found = await resolveBroll(editPlan.broll, { ratio: editPlan.ratio });
            editPlan.broll = found.cues;
            editPlan.summary.broll = found.cues.length;
            if (found.note) editPlan.notes = [...(editPlan.notes || []), found.note];
        }
        await ref.update({ status: 'completed', stage: 'Done', progress: 100, plan: editPlan, updatedAt: now() });
    } catch (error) {
        console.error(`[AI Edit] Edit job ${ref.id} failed:`, error.message);
        throw error;
    } finally {
        stop();
    }
}
