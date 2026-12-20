import test from 'node:test';
import assert from 'node:assert/strict';

// Keep the editorial AI pass off: set before import so a .env cannot switch it on.
Object.assign(process.env, { AI_JSON_PROVIDERS: 'none', AI_FREE_FALLBACK: 'off', AI_PROVIDER: '', OPENROUTER_API_KEY: '', GEMINI_API_KEY: '' });

const piece = (srcStart: number, srcEnd: number, outStart: number, layout?: any) => ({ srcStart, srcEnd, outStart, layout });

test('transitions: only where the footage jumps, spaced, following the mix; dissolves need a real jump', async () => {
    const { planTransitions } = await import('../../src/services/ai-edit/enhance.js');
    const pieces = [
        piece(0, 6, 0),
        piece(6, 12, 6), // same take: never
        piece(20, 26, 12), // 8 s jump
        piece(26.5, 32, 18), // 0.5 s jump cut
        piece(40, 46, 23.5), // 8 s jump
        piece(50, 56, 29.5, { mode: 'split' }), // split layout: never
        piece(60, 66, 35.5), // 4 s jump, out of a split: never
        piece(70, 80, 41.5), // 4 s jump
    ];
    const dissolves = planTransitions(pieces, { outDuration: 51.5, perMinute: 10, durationSec: 0.6, mix: { fade: 1 } });
    assert.deepEqual(
        dissolves.map((t: any) => t.index),
        [2, 4, 7]
    );
    assert.ok(dissolves.every((t: any) => t.type === 'fade' && t.duration === 0.6));
    // Whips also take the short jump cut, and are kept short.
    const whips = planTransitions(pieces, { outDuration: 51.5, perMinute: 10, durationSec: 0.6, mix: { 'ks-whip-carry': 1 } });
    assert.ok(whips.some((t: any) => t.index === 3));
    assert.ok(whips.every((t: any) => t.duration <= 0.35));
    // Mix: both types used; budget respected.
    const mixed = planTransitions(pieces, { outDuration: 51.5, perMinute: 10, mix: { fade: 0.5, fadeblack: 0.5 } });
    assert.deepEqual(new Set(mixed.map((t: any) => t.type)), new Set(['fade', 'fadeblack']));
    assert.equal(planTransitions(pieces, { outDuration: 51.5, perMinute: 1.2, mix: { fade: 1 } }).length, 1);
    assert.deepEqual(planTransitions(pieces, { outDuration: 51.5, perMinute: 0 }), []);
});

test('split screen: each half is filled and the face sits in its own half', async () => {
    const { frameInBox } = await import('../../src/services/ai-edit/planner.js');
    const canvas = { width: 1080, height: 1920 };
    const src = { width: 1920, height: 1080 };
    for (const [face, top] of [
        [{ cx: 0.3, cy: 0.45, h: 0.3 }, 0],
        [{ cx: 0.72, cy: 0.5, h: 0.25 }, 960],
    ] as const) {
        const t = frameInBox(face, 1, src, canvas, { top, height: 960 });
        const fit = Math.min(canvas.width / src.width, canvas.height / src.height);
        const w = src.width * fit * t.scale;
        const h = src.height * fit * t.scale;
        const left = canvas.width / 2 + t.x - w / 2;
        const picTop = canvas.height / 2 + t.y - h / 2;
        assert.ok(left <= 0.5 && left + w >= canvas.width - 0.5, 'covers the width');
        assert.ok(picTop <= top + 0.5 && picTop + h >= top + 960 - 0.5, 'covers its half');
        const faceY = picTop + face.cy * h;
        const faceX = left + face.cx * w;
        assert.ok(faceY > top && faceY < top + 960, `face in its half (${faceY})`);
        assert.ok(Math.abs(faceX - canvas.width / 2) < 120, `face centred (${faceX})`);
    }
});

test('profiles: transitions and layout are learned from the reference, with safe defaults', async () => {
    const { transitionsFrom, layoutFrom, sanitizeProfile } = await import('../../src/services/ai-edit/profile.js');
    const t = transitionsFrom({ checked: 10, counts: { cut: 6, dissolve: 3, black: 1, whip: 0 }, medianSec: 0.5 }, 10, 'medium');
    assert.equal(t.enabled, true);
    assert.equal(t.perMinute, 4);
    assert.deepEqual(t.mix, { fade: 0.75, fadeblack: 0.25 });
    assert.equal(t.durationSec, 0.5);
    assert.equal(transitionsFrom({ checked: 10, counts: { cut: 10 } }, 10, 'fast').enabled, false);
    assert.equal(transitionsFrom(null, 10, 'slow').mix.fade, 1);
    assert.equal(layoutFrom({ stackedShare: 0.4, fitShare: 0 }).mode, 'split');
    assert.equal(layoutFrom({ stackedShare: 0, fitShare: 0.6 }).mode, 'fit');
    assert.equal(layoutFrom(null).mode, 'track');
    const clean = sanitizeProfile({ transitions: { enabled: true, perMinute: 50, durationSec: 9, mix: { fade: 2, 'not-a-transition': 5, flash: 2 } }, layout: { mode: 'weird' } });
    assert.equal(clean.transitions.perMinute, 12);
    assert.equal(clean.transitions.durationSec, 1.2);
    assert.deepEqual(clean.transitions.mix, { fade: 0.5, flash: 0.5 });
    assert.equal(clean.layout.mode, 'track');
});

test('planner: two people in a wide shot become a split screen; follow-face otherwise', async () => {
    const { planEdit } = await import('../../src/services/ai-edit/planner.js');
    const { PRESETS } = await import('../../src/services/ai-edit/profile.js');
    const words: any[] = [];
    for (let i = 0; i < 60; i += 1) words.push({ text: `word${i}${i % 8 === 7 ? '.' : ''}`, start: i * 0.4, end: i * 0.4 + 0.3 });
    const samples = Array.from({ length: 50 }, (_, i) => ({
        t: i * 0.5,
        faces: [
            { cx: 0.28, cy: 0.42, w: 0.1, h: 0.22, act: 0.5 },
            { cx: 0.74, cy: 0.45, w: 0.1, h: 0.2, act: 0.4 },
        ],
    }));
    const footage = { durationSec: 25, width: 1920, height: 1080, sceneCuts: [], faceTrack: { samples }, color: null };
    const options = { ratio: '9:16', mode: 'full', targetSeconds: 60, focus: '', captions: false, hook: false, zooms: false, callouts: false, colorMatch: false, removeSilence: true, removeFillers: true, removeRetakes: false, broll: false, sfx: false };
    const podcast = PRESETS.find((p: any) => p.id === 'preset-podcast');
    const split = await planEdit({ words, footage, profile: podcast, options });
    assert.ok(split.pieces.length && split.pieces.every((p: any) => p.layout?.mode === 'split'));
    assert.deepEqual(split.pieces[0].layout.mask, { x: 0, y: 0.5, w: 1, h: 0.5 });
    assert.equal(split.summary.split, split.pieces.length);

    const tracked = await planEdit({ words, footage, profile: podcast, options: { ...options, layout: 'track' } });
    assert.ok(tracked.pieces.every((p: any) => !p.layout));
    const fit = await planEdit({ words, footage, profile: podcast, options: { ...options, layout: 'fit' } });
    assert.ok(fit.pieces.every((p: any) => p.layout?.mode === 'fit' && p.layout.overlay.scale === 1));
    // A 16:9 edit of 16:9 footage has nothing to split.
    const wide = await planEdit({ words, footage, profile: podcast, options: { ...options, ratio: '16:9' } });
    assert.ok(wide.pieces.every((p: any) => !p.layout));
});

test('transitions fit the cut: whips on short jump cuts, the calm type on big jumps, dips only on big jumps', async () => {
    const { planTransitions } = await import('../../src/services/ai-edit/enhance.js');
    const pieces = [
        piece(0, 6, 0),
        piece(6.6, 12, 6), // 0.6 s jump cut
        piece(40, 46, 11.4), // 28 s jump: a new moment
        piece(48, 54, 17.4), // 2 s jump
        piece(54.5, 60, 23.4), // 0.5 s jump cut
        piece(90, 96, 28.9), // 30 s jump
    ];
    const plan = planTransitions(pieces, { outDuration: 35, perMinute: 30, mix: { 'ks-whip-carry': 0.5, fade: 0.3, fadeblack: 0.2 } });
    const at = (i: number) => plan.find((t: any) => t.index === i)?.type;
    assert.equal(at(1), 'ks-whip-carry');
    assert.equal(at(4), 'ks-whip-carry');
    assert.equal(at(2), 'fadeblack');
    assert.equal(at(5), 'fadeblack');
    assert.notEqual(at(3), 'fadeblack');
});

test('sound effects follow the picture: whooshes on moving transitions only, none on dissolves', async () => {
    const { sfxCues } = await import('../../src/services/ai-edit/enhance.js');
    const cues = sfxCues({
        outDuration: 60,
        transitions: [
            { at: 10, type: 'ks-whip-carry' },
            { at: 20, type: 'fade' },
            { at: 30, type: 'fadeblack' },
            { at: 40, type: 'slideleft' },
        ],
        perMinute: 10,
    });
    assert.deepEqual(
        cues.map((c: any) => [c.kind, c.at]),
        [
            ['whoosh', 9.73],
            ['whoosh', 39.73],
        ]
    );
});
