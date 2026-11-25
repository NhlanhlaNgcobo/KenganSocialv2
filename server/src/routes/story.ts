/**
 * /api/story — Story Studio: short dramas and video ads (max 60 s).
 *
 *  POST /            write a draft (drama | ad), reviewed by the AI editor          2 AI credits
 *  PUT  /:id/board   save edits (scene text, locks, cast, voices)
 *  POST /:id/scenes/:sceneId/regenerate  rewrite one scene with an instruction     1 AI credit
 *  POST /:id/review  run the editor again                                           1 AI credit
 *  POST /:id/render  make the video (images, voices, captions, mastering)           1 render
 *
 * Writing and rendering run in the background; the app polls GET /:id.
 */
import express from 'express';
import type { Request, Response } from 'express';
import fs from 'node:fs';
import { v4 as uuidv4 } from 'uuid';
import { db } from '../utils/firestore';
import { withWorkspace } from '../middleware/withWorkspace';
import { consumeUsage, planRateLimit, refundUsage } from '../middleware/planGate';
import { requireEditor, requireWorkspace, route } from '../services/marketing/http';
import { AD_FRAMEWORKS, AD_LENGTHS, DRAMA_GENRES, normalizeBoard, totalSeconds, VOICES, type AdFramework, type StoryKind } from '../services/story/schema';
import { regenerateScene, reviewAndImprove, writeDraft, type AdInput, type DramaInput } from '../services/story/writer';
import { renderStory } from '../services/story/render';
import { enqueueClipJob } from '../services/clips/queue.js';
import { generateImage, imageGenerationAvailable } from '../services/marketing/image-gen.js';
import { createSpeech, providerStatus } from '../services/video-ads/providers.js';
import { aiConfigured } from '../services/gemini-json.js';
import { uploadLocalFile } from '../services/storage.service.js';

const router = express.Router();
router.use(withWorkspace, requireWorkspace);
const projects = () => db.collection('story_projects');
const clean = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

async function own(req: Request) {
    const ref = projects().doc(String(req.params.id));
    const snap = await ref.get();
    if (!snap.exists || snap.data()?.workspaceId !== (req as any).workspaceId) throw Object.assign(new Error('Project not found.'), { status: 404 });
    return { ref, data: snap.data() as any };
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
    await charge(req, 2);
    const id = uuidv4();
    const now = new Date().toISOString();
    const ref = projects().doc(id);
    await ref.set({ id, workspaceId: (req as any).workspaceId, userId: (req as any).uid, kind, input, title: kind === 'drama' ? 'Writing your episode…' : `${(input as AdInput).product} ad`, status: 'writing', board: null, render: null, createdAt: now, updatedAt: now });
    res.status(202).json({ id, status: 'writing' });
    (async () => {
        try {
            const draft = await writeDraft(kind, input);
            const board = await reviewAndImprove(draft);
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
    const board = { ...normalizeBoard(req.body?.board, data.kind), review: data.board.review || null };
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
        const board = await regenerateScene(data.board, String(req.params.sceneId), instruction);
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
    const board = await reviewAndImprove(data.board);
    await ref.update({ board, updatedAt: new Date().toISOString() });
    res.json({ board });
}));

router.post('/:id/render', requireEditor, route(async (req, res) => {
    const { ref, data } = await own(req);
    if (!data.board?.scenes?.length) throw Object.assign(new Error('Wait for the draft first.'), { status: 409 });
    if (data.render?.status === 'queued' || data.render?.status === 'rendering') throw Object.assign(new Error('This video is already being made.'), { status: 409 });
    const workspaceId = (req as any).workspaceId;
    const plan = (req as any).plan || 'starter';
    const usage = await consumeUsage(workspaceId, plan, 'renders');
    if (!usage.ok) throw Object.assign(new Error(usage.body.message || 'Your video allowance is used up.'), { status: usage.status });
    await ref.update({ render: { status: 'queued', progress: 0, stage: 'Waiting for the renderer', startedAt: new Date().toISOString() }, updatedAt: new Date().toISOString() });
    res.status(202).json({ status: 'queued' });

    const board = data.board;
    const voice = providerStatus().voice;
    const images = imageGenerationAvailable();
    let last = 0;
    enqueueClipJob(async () => {
        await ref.update({ 'render.status': 'rendering' }).catch(() => {});
        const result = await renderStory(board, {
            image: images ? async (prompt) => (await generateImage({ prompt, tier: 'free', aspect: '9:16' })).buffer : undefined,
            speech: voice ? async (text, voiceId) => (await createSpeech(text, voiceId)).audio : undefined,
            onProgress: (f, stage) => {
                if (Date.now() - last < 1500) return;
                last = Date.now();
                ref.update({ 'render.progress': Math.round(f * 100), 'render.stage': stage }).catch(() => {});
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
