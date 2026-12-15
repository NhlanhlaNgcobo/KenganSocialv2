import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.PYTHON_API_URL = 'http://127.0.0.1:1'; // no video service: no transcript, evenly spaced moments, centre crop

const LAYOUTS = { auto: {}, track: {}, split: {}, fit: {} };
const STYLES = { bold: {}, clean: {}, none: {} };

function words(from: number, to: number) {
    const list = [];
    for (let t = from; t < to; t += 0.5) list.push({ text: `w${t}`, start: t, end: t + 0.4 });
    return list;
}

const found = [
    { id: 'clip_1', rank: 1, start: 30, end: 50, title: 'First', hook: 'Hook one', caption: 'Cap one', why: 'Strong', score: 81, scores: { hook: 80 }, source: 'ai' },
    { id: 'clip_2', rank: 2, start: 100, end: 125, title: 'Second', hook: 'Hook two', caption: '', why: '', score: 70, scores: null, source: 'ai' },
];
const request = { length: 'short', layout: 'auto', captionStyle: 'bold', hookTitle: true, progressBar: false, brand: false };

test('edit plan: each proposed cut carries its settings and only the transcript around it', async () => {
    const { buildEditPlan, CONTEXT_PAD_S } = await import('../../src/services/clips/edit-plan.js');
    const plan = buildEditPlan(found, words(0, 200), request, 200, new Map([['clip_1', 'data:image/jpeg;base64,AA']]));
    assert.equal(plan.duration, 200);
    assert.equal(plan.maxLength, 45, 'short clips (15–30 s) may be stretched to 45 s');
    assert.deepEqual(plan.settings, { layout: 'auto', captionStyle: 'bold', hookTitle: true, progressBar: false, brand: false });
    assert.equal(plan.items[0].frame, 'data:image/jpeg;base64,AA');
    assert.equal(plan.items[1].frame, null);
    const ctx = plan.items[0].context;
    assert.ok(ctx[0][1] >= 30 - CONTEXT_PAD_S - 0.5 && ctx[ctx.length - 1][1] <= 50 + CONTEXT_PAD_S, 'context bounded to the cut ± the pad');
    assert.ok(ctx.length < 200, 'not the whole transcript');
});

test('edit plan approval: drops, trims, rewrites and framing are applied; everything is checked against the plan', async () => {
    const { buildEditPlan, applyApproval } = await import('../../src/services/clips/edit-plan.js');
    const all = words(0, 200);
    const plan = buildEditPlan(found, all, request, 200);
    const opts = { words: all, layouts: LAYOUTS, captionStyles: STYLES };

    // Nothing said: the plan as proposed.
    const asIs = applyApproval(plan, {}, opts);
    assert.deepEqual(asIs.clips.map((c: any) => [c.id, c.start, c.end, c.edited]), [['clip_1', 30, 50, false], ['clip_2', 100, 125, false]]);

    const approved = applyApproval(
        plan,
        {
            clips: [
                { id: 'clip_1', keep: false },
                { id: 'clip_2', start: 98, end: 120.04, title: '  New\u0007 title  ', hook: 'Better hook', caption: 'x'.repeat(900), layout: 'split' },
            ],
            settings: { captionStyle: 'clean', layout: 'nonsense', hookTitle: false, progressBar: 'yes', brand: true },
        },
        opts
    );
    assert.equal(approved.clips.length, 1);
    const [clip] = approved.clips;
    assert.equal(clip.id, 'clip_2');
    assert.equal(clip.rank, 1, 'renumbered after drops');
    assert.equal(clip.start, 98);
    assert.equal(clip.end, 120.04);
    assert.equal(clip.edited, true);
    assert.equal(clip.title, 'New title', 'control characters removed');
    assert.equal(clip.hook, 'Better hook');
    assert.equal(clip.caption.length, 400);
    assert.equal(clip.layout, 'split');
    assert.match(clip.transcript, /^w98 /, 'transcript follows the trimmed cut');
    assert.deepEqual(approved.settings, { layout: 'auto', captionStyle: 'clean', hookTitle: false, progressBar: false, brand: true }, 'unknown values fall back to the plan');

    // Cuts are clamped into the video.
    const clamped = applyApproval(plan, { clips: [{ id: 'clip_2', start: 190, end: 999 }] }, opts);
    assert.deepEqual([clamped.clips[1].start, clamped.clips[1].end], [190, 200]);

    assert.throws(() => applyApproval(plan, { clips: [{ id: 'clip_9' }] }, opts), /not in this plan/);
    assert.throws(() => applyApproval(plan, { clips: [{ id: 'clip_1', start: 30, end: 31 }] }, opts), /at least 3 seconds/);
    // Empty values are not numbers: the planned cut stays (they used to become 0).
    const blank = applyApproval(plan, { clips: [{ id: 'clip_2', start: null, end: '' }, { id: 'clip_1', start: ' ', end: '45' }] }, opts);
    assert.deepEqual(blank.clips.map((c: any) => [c.id, c.start, c.end]), [['clip_1', 30, 50], ['clip_2', 100, 125]]);
    assert.throws(() => applyApproval(plan, { clips: [{ id: 'clip_1', start: 0, end: 120 }] }, opts), /at most 45 seconds/);
    assert.throws(() => applyApproval(plan, { clips: [{ id: 'clip_1', keep: false }, { id: 'clip_2', keep: false }] }, opts), /Keep at least one/);
    assert.throws(() => applyApproval(null, {}, opts), /no plan/);
});

test('pipeline: analysis stops before rendering; only the approved, trimmed clips are cut', { timeout: 600000 }, async () => {
    const { FFMPEG, run, probe } = await import('../../src/services/ffmpeg-runner.js');
    const { analyzeSource, normalizeClipRequest, planFrames, renderClips } = await import('../../src/services/clips/index.js');
    const { buildEditPlan, applyApproval } = await import('../../src/services/clips/edit-plan.js');
    const { CAPTION_STYLES, LAYOUTS: REAL_LAYOUTS } = await import('../../src/services/clips/render-clip.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edit-plan-'));
    const docs = new Map<string, any>();
    const db = {
        collection: (name: string) => ({
            doc: (id: string) => ({
                set: async (data: any, opts?: any) => docs.set(`${name}/${id}`, opts?.merge ? { ...docs.get(`${name}/${id}`), ...data } : data),
                update: async (data: any) => docs.set(`${name}/${id}`, { ...docs.get(`${name}/${id}`), ...data }),
            }),
        }),
    };
    const outputs: string[] = [];
    try {
        const source = path.join(dir, 'source.mp4');
        await run(FFMPEG, ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000', '-t', '60', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', source]);
        const req = normalizeClipRequest({ platform: 'shorts', count: 2, length: 'short', captionStyle: 'bold', reviewPlan: true });
        assert.equal(req.reviewPlan, true);
        assert.equal(normalizeClipRequest({}).reviewPlan, false, 'off unless asked for');
        const ctx = { sourcePath: source, uid: 'u1', workspaceId: null, plan: 'starter', jobId: 'clips_test', db };

        const analysis: any = await analyzeSource(req, ctx);
        assert.ok(analysis.found.length >= 1);
        assert.equal(outputs.length, 0);
        assert.ok(![...docs.keys()].some((k) => k.startsWith('manual_edit_jobs')), 'nothing rendered during analysis');

        const frames = await planFrames(source, analysis.found);
        assert.match(frames.get(analysis.found[0].id) || '', /^data:image\/jpeg;base64,/);

        const plan = buildEditPlan(analysis.found, analysis.words, req, analysis.duration, frames);
        const first = plan.items[0];
        const approved = applyApproval(
            plan,
            { clips: plan.items.map((item: any, i: number) => (i === 0 ? { id: item.id, start: first.start + 2, end: first.start + 9, hook: 'Edited hook' } : { id: item.id, keep: false })) },
            { words: analysis.words, layouts: REAL_LAYOUTS, captionStyles: CAPTION_STYLES }
        );
        assert.equal(approved.clips.length, 1);

        const rendered: any[] = [];
        await renderClips({ ...req, ...approved.settings }, ctx, approved.clips, analysis.words, {
            onClip: async (clip: any) => {
                rendered.push(clip);
                if (clip.outputPath) outputs.push(clip.outputPath);
            },
        });
        assert.equal(rendered.length, 1, 'dropped clips are not cut');
        assert.equal(rendered[0].hook, 'Edited hook');
        const info = await probe(rendered[0].outputPath);
        assert.equal(info.width, 1080);
        assert.equal(info.height, 1920);
        assert.ok(Math.abs(info.duration - 7) < 0.3, `trimmed length ${info.duration}`);
    } finally {
        for (const file of outputs) fs.rmSync(file, { force: true });
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
