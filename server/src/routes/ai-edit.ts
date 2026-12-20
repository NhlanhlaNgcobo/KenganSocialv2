import express, { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import os from 'os';
import path from 'path';
import fs from 'fs';
import axios from 'axios';
import { v4 as uuidv4 } from 'uuid';
import { db } from '../utils/firestore';
import { withWorkspace } from '../middleware/withWorkspace';
import { consumeUsage, maxSourceMinutes, mediaPlan, planRateLimit, refundUsage } from '../middleware/planGate';
import { transcriptionMinutes, videoUnits } from '../utils/planLimits';
import { fail, requireWorkspace, route } from '../services/marketing/http';
import { probe } from '../services/ffmpeg-runner.js';
import { getUploadPath } from '../services/manual-edit.service.js';
import { jobs, STALE_AFTER_MS } from '../services/ai-edit/jobs.js';
import { enqueueAiEdit } from '../services/jobs/ai-edit-queue';
import { PRESETS, sanitizeProfile } from '../services/ai-edit/profile.js';
import { SFX_KINDS } from '../services/ai-edit/enhance.js';
import { asTemplate, cleanName, MAX_REFERENCES, MAX_TEMPLATES, newVersion, withChanges, withoutReference } from '../services/ai-edit/templates.js';
import { COMING_SOON, aiFeature } from '../config/ai-features';

/**
 * AI Edit: edit raw footage in the style of a reference video.
 *
 *  GET    /api/ai-edit/presets                 built-in styles
 *  GET    /api/ai-edit/styles                  this workspace's saved styles
 *  POST   /api/ai-edit/styles/analyze          { url } or multipart "video", plus { name } for a new template or
 *                                              { templateId } to add this reference to one → { jobId }
 *  PATCH  /api/ai-edit/styles/:id              { name, ...profile }   rename, or adjust (kept as overrides on top of the references)
 *  POST   /api/ai-edit/styles/:id/versions     { name? }   save a copy as the next version ("Podcast" → "Podcast v2")
 *  DELETE /api/ai-edit/styles/:id/references/:refId
 *  DELETE /api/ai-edit/styles/:id
 *
 * Saved styles are edit templates (services/ai-edit/templates.js): one or more references combined.
 *  POST   /api/ai-edit/edits                   { sourceUploadId | sourceUploadIds[] (a vlog: 2 or more clips, in order; no clip limit, the plan's footage minutes apply),
 *                                                styleId | presetId, options } → { jobId }
 *  GET    /api/ai-edit/jobs                    your finished edits from the last day (to recover one after a crash)
 *  GET    /api/ai-edit/jobs/:id                progress; result (styleId or plan) when completed
 *  GET    /api/ai-edit/sfx/:kind               a sound effect (impact | whoosh | pop | riser) as WAV, made by the
 *                                              video service with Earshot; 503 → the editor uses its built-in synth
 *
 * The footage is the editor's own upload (/api/video/manual-edit/upload). Reference videos are
 * measured and deleted; they are never stored or republished.
 */

const router = express.Router();
const PYTHON_URL = process.env.PYTHON_API_URL || 'http://localhost:8000';
// Shared with the video service (same folder Clips uses for YouTube imports).
const IMPORT_DIR = path.join(os.tmpdir(), 'kengan-renders');
const AI_EDIT_PLANS = ['nano', 'creator', 'agency'];
const REFERENCE_MAX_BYTES = 600 * 1024 * 1024;
const VIDEO_MIME = /^video\//;

router.use(withWorkspace, requireWorkspace, (req: Request, res: Response, next) => {
    if (AI_EDIT_PLANS.includes((req as any).plan || 'starter')) return next();
    res.status(402).json({
        error: 'AI Edit is part of the paid plans. Upgrade to have your footage edited in your style.',
        code: 'UPGRADE_REQUIRED',
        upgradeUrl: '/dashboard/billing',
    });
});

const upload = multer({
    dest: IMPORT_DIR,
    limits: { fileSize: REFERENCE_MAX_BYTES, files: 1 },
    fileFilter: (_req, file, cb) => cb(null, VIDEO_MIME.test(file.mimetype)),
});

const stylesCol = (req: Request) => db.collection('workspaces').doc((req as any).workspaceId).collection('edit_styles');

function publicStyle(doc: FirebaseFirestore.DocumentSnapshot) {
    const d: any = doc.data() || {};
    return { ...d, id: doc.id };
}

router.get('/presets', (_req, res) => res.json({ presets: PRESETS }));

// Sound effects: four small files that never change for a given engine, so they're kept in memory.
// AI_EDIT_SFX_ENGINE=builtin turns Earshot off (rollback): the editor falls back to its own synth.
const sfxCache = new Map<string, Buffer>();
router.get(
    '/sfx/:kind',
    route(async (req, res) => {
        const kind = String(req.params.kind);
        if (!SFX_KINDS.includes(kind)) throw fail(404, 'Unknown sound effect.');
        if ((process.env.AI_EDIT_SFX_ENGINE || 'earshot').toLowerCase() !== 'earshot') throw fail(503, 'Sound-effect engine is off.');
        let wav = sfxCache.get(kind);
        if (!wav) {
            const response = await axios
                .get(`${PYTHON_URL}/sfx/${kind}`, { responseType: 'arraybuffer', timeout: 3 * 60 * 1000, maxContentLength: 5 * 1024 * 1024 })
                .catch(() => {
                    throw fail(503, 'Sound-effect engine is not available.');
                });
            wav = Buffer.from(response.data);
            if (wav.subarray(0, 4).toString('ascii') !== 'RIFF') throw fail(503, 'Sound-effect engine returned an unexpected file.');
            sfxCache.set(kind, wav);
        }
        res.set({ 'Content-Type': 'audio/wav', 'Cache-Control': 'private, max-age=86400' }).send(wav);
    })
);

router.get(
    '/styles',
    route(async (req, res) => {
        const snap = await stylesCol(req).orderBy('createdAt', 'desc').limit(50).get();
        res.json({ styles: snap.docs.map(publicStyle) });
    })
);

router.post(
    '/styles/analyze',
    // Measuring a reference needs no paid AI, so templates work with the AI part switched off.
    // STYLE_TEMPLATES=off restores the old behaviour (learning only with the styleLearning AI feature on).
    (_req: Request, res: Response, next: NextFunction) =>
        process.env.STYLE_TEMPLATES !== 'off' || aiFeature('styleLearning') ? next() : res.status(403).json({ error: 'FEATURE_COMING_SOON', message: COMING_SOON }),
    planRateLimit(),
    (req, res, next) => {
        fs.mkdirSync(IMPORT_DIR, { recursive: true });
        if (req.is('multipart/form-data')) {
            return upload.single('video')(req, res, (err: any) => {
                if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Reference videos can be up to 600 MB. Use a shorter example of the style.' : 'Could not read that upload.' });
                next();
            });
        }
        next();
    },
    route(async (req, res) => {
        const workspaceId = (req as any).workspaceId;
        const plan = (req as any).plan;
        const file = (req as any).file as Express.Multer.File | undefined;
        const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
        if (!file && !url) throw fail(400, 'Paste a video link or upload a video that shows the editing style.');
        const discard = () => file && fs.rm(file.path, { force: true }, () => {});
        if (!file && !/^https?:\/\//i.test(url)) throw fail(400, 'Paste a full video link (https://…).');

        // A reference goes into an existing template, or starts a new one with the given name.
        const templateId = typeof req.body?.templateId === 'string' ? req.body.templateId : '';
        const name = cleanName(req.body?.name);
        if (templateId) {
            const doc = await stylesCol(req).doc(templateId).get();
            if (!doc.exists) {
                discard();
                throw fail(404, 'That template no longer exists.');
            }
            if ((asTemplate({ ...doc.data(), id: doc.id }).references || []).length >= MAX_REFERENCES) {
                discard();
                throw fail(409, `A template can learn from up to ${MAX_REFERENCES} references. Save a new version or remove one first.`);
            }
        } else {
            const count = (await stylesCol(req).limit(MAX_TEMPLATES).get()).size;
            if (count >= MAX_TEMPLATES) {
                discard();
                throw fail(409, `You can keep up to ${MAX_TEMPLATES} templates. Delete one you no longer use.`);
            }
        }

        // Credits only for the optional AI naming; the measurements themselves are free.
        const aiCost = aiFeature('styleLearning') ? 5 : 0;
        if (aiCost) {
            const usage = await consumeUsage(workspaceId, plan, 'aiCalls', aiCost);
            if (!usage.ok) {
                discard();
                return res.status(usage.status).json(usage.body);
            }
        }

        const ref = jobs().doc(uuidv4());
        const stamp = new Date().toISOString();
        await ref.set({
            id: ref.id,
            type: 'style',
            workspaceId,
            userId: (req as any).uid,
            status: 'processing',
            stage: file ? 'Queued' : 'Downloading the reference',
            progress: 2,
            createdAt: stamp,
            updatedAt: stamp,
        });
        const source = file ? { type: 'upload', title: path.parse(file.originalname || 'Reference').name.slice(0, 80) } : { type: 'link', url };
        try {
            await enqueueAiEdit(ref.id, 'style', {
                videoPath: file?.path || '',
                outputDir: IMPORT_DIR,
                source,
                workspaceId,
                uid: (req as any).uid,
                plan: mediaPlan(workspaceId, plan),
                name,
                templateId: templateId || null,
            });
        } catch {
            await ref.update({ status: 'failed', stage: 'Queue unavailable' });
            discard();
            if (aiCost) await refundUsage(workspaceId, plan, 'aiCalls', aiCost);
            throw fail(503, 'Processing queue is unavailable. Please retry shortly.');
        }
        res.status(202).json({ jobId: ref.id });
    })
);

router.patch(
    '/styles/:id',
    route(async (req, res) => {
        const ref = stylesCol(req).doc(String(req.params.id));
        const doc = await ref.get();
        if (!doc.exists) throw fail(404, 'That style no longer exists.');
        await ref.set(withChanges({ ...doc.data(), id: doc.id }, req.body || {}));
        res.json({ style: publicStyle(await ref.get()) });
    })
);

router.post(
    '/styles/:id/versions',
    route(async (req, res) => {
        const doc = await stylesCol(req).doc(String(req.params.id)).get();
        if (!doc.exists) throw fail(404, 'That template no longer exists.');
        if ((await stylesCol(req).limit(MAX_TEMPLATES).get()).size >= MAX_TEMPLATES) throw fail(409, `You can keep up to ${MAX_TEMPLATES} templates. Delete one you no longer use.`);
        const ref = stylesCol(req).doc(uuidv4());
        await ref.set(newVersion({ ...doc.data(), id: doc.id }, { id: ref.id, name: req.body?.name, createdBy: (req as any).uid }));
        res.status(201).json({ style: publicStyle(await ref.get()) });
    })
);

router.delete(
    '/styles/:id/references/:refId',
    route(async (req, res) => {
        const ref = stylesCol(req).doc(String(req.params.id));
        const doc = await ref.get();
        if (!doc.exists) throw fail(404, 'That template no longer exists.');
        try {
            await ref.set(withoutReference({ ...doc.data(), id: doc.id }, String(req.params.refId)));
        } catch (error: any) {
            if (error.status) throw fail(error.status, error.message);
            throw error;
        }
        res.json({ style: publicStyle(await ref.get()) });
    })
);

router.delete(
    '/styles/:id',
    route(async (req, res) => {
        await stylesCol(req).doc(String(req.params.id)).delete();
        res.json({ ok: true });
    })
);

const RATIO_OPTIONS = ['auto', '9:16', '16:9', '1:1'];

// Spoken language for transcription ('auto' detects it). Whisper codes only; detection guesses from
// the first 30 s and can be badly wrong (a South African podcast came back as Yoruba).
export const SPOKEN_LANGUAGES = ['auto', 'en', 'af', 'fr', 'pt', 'es', 'de', 'nl', 'it', 'sw', 'sn', 'yo', 'ha', 'ar', 'hi', 'zh'];

function normalizeOptions(raw: any = {}) {
    const target = Number(raw.targetSeconds);
    return {
        language: SPOKEN_LANGUAGES.includes(raw.language) ? raw.language : 'auto',
        ratio: RATIO_OPTIONS.includes(raw.ratio) ? raw.ratio : 'auto',
        mode: raw.mode === 'highlights' ? 'highlights' : 'full',
        targetSeconds: [30, 60, 90].includes(target) ? target : 60,
        focus: typeof raw.focus === 'string' ? raw.focus.trim().slice(0, 200) : '',
        captions: raw.captions !== false,
        hook: raw.hook !== false,
        zooms: raw.zooms !== false,
        callouts: raw.callouts !== false,
        colorMatch: raw.colorMatch !== false,
        removeSilence: raw.removeSilence !== false,
        removeFillers: raw.removeFillers !== false,
        removeRetakes: raw.removeRetakes !== false,
        broll: raw.broll !== false,
        sfx: raw.sfx !== false,
        transitions: raw.transitions !== false,
        // 'style' uses the template's layout; the others override it.
        layout: ['style', 'auto', 'track', 'split', 'fit'].includes(raw.layout) ? raw.layout : 'style',
    };
}

router.post(
    '/edits',
    planRateLimit(),
    route(async (req, res) => {
        const uid = (req as any).uid;
        const workspaceId = (req as any).workspaceId;
        const plan = (req as any).plan;
        // One clip, or a vlog: several clips edited in this order and joined into one edit.
        const ids: unknown[] = Array.isArray(req.body?.sourceUploadIds) ? req.body.sourceUploadIds : [req.body?.sourceUploadId];
        if (new Set(ids).size !== ids.length) throw fail(400, 'Each clip can be used once.');
        const videoPaths = ids.map((id) => (typeof id === 'string' ? getUploadPath(id, uid) : null));
        if (!videoPaths.length || videoPaths.some((p) => !p)) throw fail(400, 'Upload the footage first. If you already did, upload it again.');
        const videoPath = videoPaths[0] as string;

        let profile: any = null;
        if (typeof req.body?.styleId === 'string' && req.body.styleId) {
            const doc = await stylesCol(req).doc(req.body.styleId).get();
            if (!doc.exists) throw fail(404, 'That style no longer exists. Pick another one.');
            profile = sanitizeProfile(doc.data());
        } else {
            const preset = PRESETS.find((p) => p.id === req.body?.presetId) || PRESETS[0];
            profile = { ...sanitizeProfile(preset), color: { ...preset.color, stats: null } };
        }
        const options = normalizeOptions(req.body?.options);

        // Same limits as Clips: video length per plan, transcription hours, one render credit.
        const durations: number[] = [];
        for (const [i, p] of videoPaths.entries()) {
            try {
                durations.push((await probe(p as string)).duration || 0);
            } catch {
                throw fail(400, videoPaths.length > 1 ? `Clip ${i + 1} could not be read as a video. Try exporting it again as MP4.` : 'This file could not be read as a video. Try exporting it again as MP4.');
            }
        }
        // The plan's length limit and the charges apply to all the clips together.
        const seconds = durations.reduce((a, b) => a + b, 0);
        const maxMinutes = maxSourceMinutes(workspaceId, plan);
        if (seconds / 60 > maxMinutes) {
            return res.status(402).json({
                error: 'VIDEO_TOO_LONG',
                message: `${videoPaths.length > 1 ? 'These clips are' : 'This video is'} ${Math.round(seconds / 60)} minutes long${videoPaths.length > 1 ? ' together' : ''}. Your plan edits footage up to ${maxMinutes} minutes. Trim it or upgrade.`,
                upgradeUrl: '/dashboard/billing',
            });
        }
        // Charged by length: a render unit per started 5 minutes, and transcription by the minute.
        const renderUnits = videoUnits(seconds);
        const minutes = transcriptionMinutes(seconds);
        const renders = await consumeUsage(workspaceId, plan, 'renders', renderUnits);
        if (!renders.ok) return res.status(renders.status).json(renders.body);
        const transcription = await consumeUsage(workspaceId, plan, 'transcribeMinutes', minutes);
        if (!transcription.ok) {
            await refundUsage(workspaceId, plan, 'renders', renderUnits);
            return res.status(transcription.status).json(transcription.body);
        }

        const ref = jobs().doc(uuidv4());
        const stamp = new Date().toISOString();
        await ref.set({
            id: ref.id,
            type: 'edit',
            workspaceId,
            userId: uid,
            status: 'processing',
            stage: 'Queued',
            progress: 1,
            styleName: profile.name,
            options,
            clips: videoPaths.length,
            createdAt: stamp,
            updatedAt: stamp,
        });
        try {
            await enqueueAiEdit(ref.id, 'edit', { videoPath, videoPaths, durations, profile, options, workspaceId, plan: mediaPlan(workspaceId, plan) });
        } catch {
            await ref.update({ status: 'failed', stage: 'Queue unavailable' });
            await refundUsage(workspaceId, plan, 'renders', renderUnits);
            await refundUsage(workspaceId, plan, 'transcribeMinutes', minutes);
            throw fail(503, 'Processing queue is unavailable. Please retry shortly.');
        }
        res.status(202).json({ jobId: ref.id });
    })
);

// Finished edits from the last day, newest first, so an edit whose tab crashed can still be applied.
// Light fields only (the plan itself comes from /jobs/:id). Equality filters only: no composite index.
router.get(
    '/jobs',
    route(async (req, res) => {
        const since = Date.now() - 24 * 3600 * 1000;
        const snap = await jobs()
            .where('workspaceId', '==', (req as any).workspaceId)
            .where('status', '==', 'completed')
            .select('type', 'styleName', 'createdAt', 'clips', 'userId')
            .get();
        const recent = snap.docs
            .map((d: any) => ({ id: d.id, ...d.data() }))
            .filter((j: any) => j.type === 'edit' && j.userId === (req as any).uid && Date.parse(j.createdAt) > since)
            .sort((a: any, b: any) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
            .slice(0, 5)
            .map(({ id, styleName, createdAt, clips }: any) => ({ id, styleName, createdAt, clips: clips || 1 }));
        res.json({ jobs: recent });
    })
);

router.get(
    '/jobs/:id',
    route(async (req, res) => {
        const ref = jobs().doc(String(req.params.id));
        const doc = await ref.get();
        let job: any = doc.data();
        if (!doc.exists || job.workspaceId !== (req as any).workspaceId) throw fail(404, 'Job not found.');
        // A running job updates itself at least every 5 minutes (progress, or the heartbeat). Silence
        // for STALE_AFTER_MS means its worker is gone (the server restarted or crashed): end it with
        // a clear message instead of leaving the screen waiting forever.
        if (jobIsStale(job)) {
            job = await db.runTransaction(async (tx) => {
                const fresh: any = ((await tx.get(ref as any)) as any).data();
                if (!jobIsStale(fresh)) return fresh;
                const failed = { status: 'failed', errorCode: 'JOB_LOST', error: 'This edit stopped part-way (the server restarted). Start it again.', updatedAt: new Date().toISOString() };
                tx.update(ref, failed);
                return { ...fresh, ...failed };
            });
        }
        res.json({ job });
    })
);

/** Processing with no update for STALE_AFTER_MS: the worker running it is gone. */
export function jobIsStale(job: any, now = Date.now()) {
    if (!job || job.status !== 'processing') return false;
    const last = Date.parse(job.updatedAt || job.createdAt || '');
    return Number.isFinite(last) && now - last > STALE_AFTER_MS;
}

export default router;
