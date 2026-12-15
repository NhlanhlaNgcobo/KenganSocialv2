import test from 'node:test';
import assert from 'node:assert/strict';

const S = (text: string, start: number, end: number) => ({ text, start, end });

test('rough cut: a restarted line and a false start are removed, the last take stays', async () => {
    const { findRetakes } = await import('../../src/services/ai-edit/enhance.js');
    const sentences = [
        S('So today I want to show you how we', 0, 2.2),
        S('So today I want to show you how we price our work.', 2.6, 5.4),
        S('The first thing.', 6, 6.8),
        S('The first thing you need is a clear offer.', 7.1, 9.9),
        S('Then you write it down.', 10.4, 11.8),
        S('Pricing is hard for everyone.', 30, 32),
    ];
    const removed = findRetakes(sentences);
    assert.equal(removed.length, 2);
    assert.ok(removed[0].start <= 0 && removed[0].end >= 2.2 && removed[0].end <= 2.6, 'first take cut up to the restart');
    assert.ok(removed[1].start < 6 && removed[1].end <= 7.1, 'false start cut');
    // Different sentences, and the same words far apart, are kept.
    assert.ok(!removed.some((r) => r.text.startsWith('Then you') || r.text.startsWith('Pricing')));
});

test('rough cut: retake ranges are subtracted from the kept segments', async () => {
    const { subtractRanges } = await import('../../src/services/ai-edit/enhance.js');
    const out = subtractRanges([{ start: 0, end: 10 }, { start: 12, end: 20 }], [{ start: 2, end: 4 }, { start: 11, end: 12.1 }, { start: 19.9, end: 25 }]);
    assert.deepEqual(
        out.map((s: any) => [s.start, s.end]),
        [
            [0, 2],
            [4, 10],
            [12.1, 19.9],
        ]
    );
});

test('B-roll: cues follow AI suggestions first, are spaced, and keep clear of the hook and callouts', async () => {
    const { brollCues } = await import('../../src/services/ai-edit/enhance.js');
    const sentences = Array.from({ length: 30 }, (_, i) => S(`We walked through the busy market downtown number ${i}`, i * 4, i * 4 + 3.5));
    const cues = brollCues({
        sentences,
        toOut: (t: number) => (t <= 120 ? t : null),
        outDuration: 120,
        perMinute: 3,
        clipSec: 3,
        suggested: [{ time: 40, query: 'city traffic night' }, { time: 2, query: 'too early' }, { time: 500, query: 'cut out' }],
        avoid: [{ start: 0, end: 3.2 }, { start: 60, end: 62 }],
    });
    assert.equal(cues.length, 6);
    assert.equal(cues.find((c: any) => c.query === 'city traffic night')?.start, 40.15);
    assert.ok(!cues.some((c: any) => c.query === 'too early' || c.query === 'cut out'));
    assert.ok(cues.every((c: any) => c.start >= 3.5 && c.end <= 118.5 && !(c.start < 62 && c.end > 60)));
    for (let i = 1; i < cues.length; i += 1) assert.ok(cues[i].start - cues[i - 1].start >= 5, 'spaced out');
});

test('sound effects: the hook hit comes first, the budget is kept, and sounds never stack', async () => {
    const { sfxCues } = await import('../../src/services/ai-edit/enhance.js');
    const cues = sfxCues({ outDuration: 60, hook: true, callouts: [10, 10.5, 30], broll: [{ start: 20, end: 23 }], punchIns: [5, 40, 41, 50], perMinute: 5 });
    assert.equal(cues[0].kind, 'impact');
    assert.ok(cues.length <= 6);
    for (let i = 1; i < cues.length; i += 1) assert.ok(cues[i].at - cues[i - 1].at >= 1.4);
    assert.deepEqual(sfxCues({ outDuration: 60, hook: true, perMinute: 0 }), []);
});

test('profiles: B-roll is learned from shots without the speaker, sound effects from the cutting pace; old styles get defaults', async () => {
    const { profileFromMetrics, sanitizeProfile } = await import('../../src/services/ai-edit/profile.js');
    const p = profileFromMetrics(
        {
            durationSec: 300,
            width: 1080,
            height: 1920,
            pacing: { cutsPerMinute: 20, avgShotSec: 3, medianShotSec: 2.4 },
            faces: { share: 0.6 },
            color: {},
            captions: {},
        },
        []
    );
    assert.equal(p.broll.enabled, true);
    assert.equal(p.broll.share, 0.4);
    assert.ok(p.broll.clipSec >= 2 && p.broll.clipSec <= 5);
    assert.equal(p.sfx.enabled, true);
    assert.equal(p.sfx.perMinute, 8);
    assert.equal(p.sfx.estimated, true);

    const old = sanitizeProfile({ name: 'Old', pacing: { label: 'slow' } });
    assert.equal(old.broll.enabled, false);
    assert.equal(old.sfx.enabled, false);
    const clamped = sanitizeProfile({ broll: { enabled: true, perMinute: 99, clipSec: 0 }, sfx: { enabled: true, perMinute: 3, volume: 7 } });
    assert.equal(clamped.broll.perMinute, 12);
    assert.equal(clamped.broll.clipSec, 3);
    assert.equal(clamped.sfx.volume, 1);
});

test('templates: B-roll and sound-effect settings merge across references', async () => {
    const { referenceFrom, newTemplate, withReference } = await import('../../src/services/ai-edit/templates.js');
    const { sanitizeProfile } = await import('../../src/services/ai-edit/profile.js');
    const base = (broll: any, sfx: any) => sanitizeProfile({ pacing: { label: 'medium', maxPauseSec: 0.4, avgShotSec: 4, cutsPerMinute: 12 }, broll, sfx });
    let t: any = newTemplate({ id: 't1', name: 'Podcast v2', createdBy: 'u1', reference: referenceFrom(base({ enabled: true, perMinute: 2, clipSec: 3 }, { enabled: true, perMinute: 3, volume: 0.4 }), { id: 'a', source: { type: 'upload' } }) });
    t = withReference(t, referenceFrom(base({ enabled: true, perMinute: 4, clipSec: 3 }, { enabled: false, perMinute: 0, volume: 0.4 }), { id: 'b', source: { type: 'upload' } }));
    t = withReference(t, referenceFrom(base({ enabled: false, perMinute: 0, clipSec: 3 }, { enabled: true, perMinute: 5, volume: 0.4 }), { id: 'c', source: { type: 'upload' } }));
    assert.equal(t.broll.enabled, true);
    assert.equal(t.broll.perMinute, 2);
    assert.equal(t.sfx.enabled, true);
    assert.equal(t.sfx.perMinute, 3);
});

test('B-roll lookup: video first, then a photo, no repeats, and a note when nothing is found', async () => {
    const { resolveBroll } = await import('../../src/services/ai-edit/broll-assets.js');
    const clip = (id: string, duration: number) => ({ id, kind: 'video', source: 'pexels', duration, width: 1080, height: 1920, fileUrl: `/api/assets/file/pexels-video/${id}` });
    const search = {
        videos: async (q: string) => (q === 'city' ? [clip('1', 2), clip('2', 10)] : q === 'again' ? [clip('2', 10)] : []),
        images: async (q: string) => (q === 'cat' ? [{ id: 'img1', kind: 'image', source: 'openverse', fileUrl: '/api/assets/file/openverse-image/img1' }] : []),
    };
    const out = await resolveBroll(
        [
            { start: 5, end: 8, query: 'city' },
            { start: 15, end: 18, query: 'again' },
            { start: 25, end: 28, query: 'cat' },
            { start: 35, end: 38, query: 'nothing' },
        ],
        { ratio: '9:16', search }
    );
    assert.deepEqual(
        out.cues.map((c: any) => [c.query, c.asset.id]),
        [
            ['city', '2'],
            ['cat', 'img1'],
        ]
    );
    assert.match(out.note, /2 of 4/);
    const none = await resolveBroll([{ start: 5, end: 8, query: 'x' }], { search: { videos: async () => { throw new Error('down'); }, images: async () => [] } });
    assert.equal(none.cues.length, 0);
    assert.match(none.note, /unavailable/);
});

test('planner: the edit removes the retake and adds B-roll and sound-effect cues (no AI)', async () => {
    // Keep the editorial AI pass off: set before import so a .env cannot switch it on.
    Object.assign(process.env, { AI_JSON_PROVIDERS: 'none', AI_FREE_FALLBACK: 'off', AI_PROVIDER: '', OPENROUTER_API_KEY: '', GEMINI_API_KEY: '' });
    const { planEdit } = await import('../../src/services/ai-edit/planner.js');
    const { PRESETS } = await import('../../src/services/ai-edit/profile.js');
    const lines = [
        'So today I want to show you how we',
        'So today I want to show you how we price our projects.',
        'Last summer our team visited the coastal harbour market.',
        'Fishermen were selling their catch straight from wooden boats.',
        'Every stall had handwritten prices on little chalkboards.',
        'Nobody there used spreadsheets or fancy software.',
        'They simply watched which baskets emptied first.',
        'When something sold out quickly they raised the price tomorrow.',
        'That is exactly how a small studio should think about rates.',
        'Watch what your clients happily pay without arguing.',
        'Then nudge your number upward every single quarter.',
        'Our bakery client tried this with wedding cakes.',
        'Orders kept flowing even after three increases.',
        'Meanwhile the mountain cabin rentals behaved differently.',
        'Bookings dropped sharply once weekends cost more.',
        'So test carefully and measure demand before committing.',
        'Coffee shops nearby told us similar stories.',
        'Their espresso prices crept higher without complaints.',
        'Pastries however needed discounts during rainy afternoons.',
        'Weather changes buying habits more than people admit.',
        'Write every experiment down inside a notebook.',
        'Review those notes together each Friday evening.',
        'Patterns appear after roughly two months.',
        'Finally remember your time has real value.',
    ];
    const words: any[] = [];
    let t = 0.5;
    for (const line of lines) {
        for (const w of line.split(' ')) {
            words.push({ text: w, start: t, end: t + 0.3 });
            t += 0.35;
        }
        t += 0.9; // a breath between lines (sentences split on pauses of 0.75 s+)
    }
    const duration = Math.ceil(t + 1);
    const profile = { ...PRESETS.find((p: any) => p.id === 'preset-viral-talking') };
    const plan = await planEdit({
        words,
        footage: { durationSec: duration, width: 1080, height: 1920, sceneCuts: [], faceTrack: null, color: null },
        profile,
        options: { ratio: 'auto', mode: 'full', targetSeconds: 60, focus: '', captions: true, hook: false, zooms: true, callouts: false, colorMatch: false, removeSilence: true, removeFillers: true, removeRetakes: true, broll: true, sfx: true },
    });
    assert.equal(plan.summary.retakes, 1);
    assert.ok(plan.summary.retakeSec > 2);
    // The abandoned first take is not in the edit.
    assert.ok(!plan.pieces.some((p: any) => p.srcStart < 2 && p.srcEnd > 1));
    assert.ok(plan.broll.length >= 2, `b-roll cues: ${plan.broll.length}`);
    assert.ok(plan.broll.every((b: any) => b.start >= 3.5 && b.end <= plan.duration && b.query));
    assert.ok(plan.sfx.cues.length >= 1);
    assert.ok(plan.sfx.volume > 0 && plan.sfx.volume <= 1);

    const plain = await planEdit({
        words,
        footage: { durationSec: duration, width: 1080, height: 1920, sceneCuts: [], faceTrack: null, color: null },
        profile,
        options: { ratio: 'auto', mode: 'full', targetSeconds: 60, focus: '', captions: true, hook: false, zooms: true, callouts: false, colorMatch: false, removeSilence: true, removeFillers: true, removeRetakes: false, broll: false, sfx: false },
    });
    assert.equal(plain.summary.retakes, 0);
    assert.equal(plain.broll.length, 0);
    assert.equal(plain.sfx.cues.length, 0);
});
