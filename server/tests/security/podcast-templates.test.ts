import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS, sanitizeProfile } from '../../src/services/ai-edit/profile.js';
import { reframeSpans } from '../../src/services/ai-edit/planner.js';

test('podcast templates: grouped, and their speaker-switch speed survives sanitising', () => {
    const podcast = PRESETS.filter((p: any) => p.category === 'podcast');
    assert.deepEqual(
        podcast.map((p: any) => p.id),
        ['preset-podcast', 'preset-podcast-shorts', 'preset-podcast-split', 'preset-outdoor-interview', 'preset-sitdown-interview', 'preset-panel']
    );
    for (const p of podcast) {
        const clean = sanitizeProfile(p);
        assert.equal(clean.layout.mode, (p as any).layout.mode, p.id);
        assert.equal(clean.layout.switchSec, (p as any).layout.switchSec, p.id);
    }
    assert.equal(sanitizeProfile({ layout: { mode: 'track', switchSec: 99 } }).layout.switchSec, 3, 'clamped');
    assert.equal(sanitizeProfile({ layout: { mode: 'track' } }).layout.switchSec, null, 'default when unset');
});

// Two people side by side: A (left) talks 0–6 s, then B (right) answers 6–12 s.
const track = {
    samples: Array.from({ length: 49 }, (_, i) => {
        const t = i * 0.25;
        const aTalks = t < 6;
        return { t, faces: [{ cx: 0.3, cy: 0.4, w: 0.12, h: 0.2, act: aTalks ? 0.9 : 0.05 }, { cx: 0.7, cy: 0.4, w: 0.12, h: 0.2, act: aTalks ? 0.05 : 0.9 }] };
    }),
};
const words = Array.from({ length: 24 }, (_, i) => ({ text: 'w', start: i * 0.5, end: i * 0.5 + 0.4 }));

test('podcast templates: the frame cuts to the new speaker, sooner with quick switching', () => {
    const quick = reframeSpans(track, 0, 12, words, 0.7);
    const calm = reframeSpans(track, 0, 12, words, 1.6);
    assert.equal(quick.length, 2, 'one switch, A then B');
    assert.ok(quick[0].focusCx! < 0.5 && quick[1].focusCx! > 0.5, 'left speaker, then right speaker');
    assert.equal(calm.length, 2);
    assert.ok(quick[0].end <= calm[0].end, `quick switch (${quick[0].end}s) is not later than calm (${calm[0].end}s)`);
    assert.ok(Math.abs(quick[0].end - 6) < 1, `switch lands near the answer at 6 s, got ${quick[0].end}`);
    assert.ok(words.some((w) => w.end === quick[0].end), 'cut on a word end');
});
