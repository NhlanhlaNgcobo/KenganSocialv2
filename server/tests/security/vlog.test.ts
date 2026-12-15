import test from 'node:test';
import assert from 'node:assert/strict';
import { clipOptions, combinePlans } from '../../src/services/ai-edit/vlog.js';

const plan = (duration: number, label: string, extra: any = {}) => ({
    ratio: '9:16',
    sourceDuration: duration + 10,
    duration,
    pieces: [
        { srcStart: 0, srcEnd: duration / 2, outStart: 0, label: `${label} a`, transform: {} },
        { srcStart: duration / 2 + 5, srcEnd: duration + 5, outStart: duration / 2, label: `${label} b`, transform: {} },
    ],
    captions: { style: { y: 0.7 }, highlightColor: null, items: [{ text: label, start: 1, end: 2, highlight: false }] },
    titles: [
        { role: 'hook', content: `${label} hook`, start: 0, end: 2 },
        { role: 'callout', content: `${label} callout`, start: 3, end: 4 },
    ],
    grade: { look: label },
    highlight: null,
    summary: { cuts: 1, removedSec: 10, punchIns: 2, captions: 1, callouts: 1, hookTitle: `${label} hook`, coldOpenSec: 0, speakers: 1, graded: true },
    ...extra,
});

test('vlog: clips are joined end to end, each piece keeps its clip, transitions go where a clip starts', () => {
    const v = combinePlans([plan(20, 'one'), plan(30, 'two'), plan(10, 'three')]);
    assert.equal(v.duration, 60);
    assert.deepEqual(v.pieces.map((p: any) => [p.source, p.outStart]), [[0, 0], [0, 10], [1, 20], [1, 35], [2, 50], [2, 55]]);
    assert.deepEqual(v.clipStarts, [20, 50], 'one boundary per clip after the first');
    assert.deepEqual(v.captions.items.map((c: any) => c.start), [1, 21, 51], 'captions move with their clip');
    assert.deepEqual(v.titles.filter((t: any) => t.role === 'hook').map((t: any) => t.content), ['one hook'], 'only the opening clip has a hook title');
    assert.deepEqual(v.titles.filter((t: any) => t.role === 'callout').map((t: any) => t.start), [3, 23, 53]);
    assert.deepEqual(v.pieces.map((p: any) => p.grade.look), ['one', 'one', 'two', 'two', 'three', 'three'], 'each clip keeps its own grade');
    assert.equal(v.summary.clips, 3);
    assert.equal(v.summary.cuts, 3 + 2, 'cuts inside clips plus the joins');
});

test('vlog: a single clip passes through unchanged, with its pieces tagged', () => {
    const one = plan(20, 'solo');
    const v = combinePlans([one]);
    assert.equal(v.duration, 20);
    assert.deepEqual(v.clipStarts, []);
    assert.ok(v.pieces.every((p: any) => p.source === 0));
});

test('vlog: only the first clip opens with a hook; a highlights target is shared by length', () => {
    const options = { hook: true, mode: 'highlights', targetSeconds: 60 };
    const durations = [120, 60, 20];
    const per = durations.map((_, i) => clipOptions(options, i, durations));
    assert.deepEqual(per.map((o: any) => o.hook), [true, false, false]);
    assert.deepEqual(per.map((o: any) => o.targetSeconds), [36, 18, 8], 'proportional, at least 8 s each');
    assert.equal(clipOptions({ hook: true, mode: 'full', targetSeconds: 60 }, 1, durations).targetSeconds, 60, 'full mode keeps every clip whole');
});
