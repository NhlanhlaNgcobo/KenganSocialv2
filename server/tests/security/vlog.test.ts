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

test('vlog: B-roll and sound effects from every clip move onto the joined timeline', () => {
    const one = plan(20, 'one', {
        broll: [{ start: 5, end: 8, query: 'city' }],
        sfx: { volume: 0.4, cues: [{ at: 0.05, kind: 'impact', why: 'hook' }] },
        retakes: [{ start: 2, end: 4 }],
        summary: { ...plan(20, 'one').summary, retakes: 1, retakeSec: 2, transitions: 1, split: 2, fit: 0 },
    });
    const two = plan(30, 'two', {
        broll: [{ start: 6, end: 9, query: 'coffee' }],
        sfx: { volume: 0.9, cues: [{ at: 10, kind: 'whoosh', why: 'b-roll' }] },
        retakes: [{ start: 1, end: 3 }],
        summary: { ...plan(30, 'two').summary, retakes: 2, retakeSec: 3.5, transitions: 2, split: 0, fit: 1 },
    });
    const v = combinePlans([one, two]);
    assert.deepEqual(v.broll.map((b: any) => [b.start, b.end, b.query]), [[5, 8, 'city'], [26, 29, 'coffee']]);
    assert.deepEqual(v.sfx.cues.map((c: any) => [c.at, c.kind]), [[0.05, 'impact'], [30, 'whoosh']]);
    assert.equal(v.sfx.volume, 0.4, 'one volume for the whole edit: the opening clip sets it');
    assert.deepEqual(v.retakes.map((r: any) => r.source), [0, 1], 'retakes stay in their own clip\'s source time');
    assert.equal(v.summary.broll, 2);
    assert.equal(v.summary.sfx, 2);
    assert.equal(v.summary.retakes, 3);
    assert.equal(v.summary.retakeSec, 5.5);
    assert.equal(v.summary.transitions, 3);
    assert.equal(v.summary.split, 2);
    assert.equal(v.summary.fit, 1);
});

test('vlog: no clip limit, and a long vlog still lands near its target length', () => {
    const options = { hook: true, mode: 'highlights', targetSeconds: 60 };
    const durations = Array.from({ length: 40 }, () => 15);
    const per = durations.map((_, i) => clipOptions(options, i, durations));
    assert.equal(per.length, 40);
    assert.ok(per.every((o: any) => o.targetSeconds === 3), 'each of 40 clips gets the 3 s floor');
    assert.ok(per.reduce((n: number, o: any) => n + o.targetSeconds, 0) <= 120, 'the floor no longer multiplies the target');
    const plans = durations.map(() => ({ duration: 3, sourceDuration: 15, pieces: [{ start: 0, end: 3, outStart: 0 }], captions: { items: [] }, titles: [], summary: {} }));
    const v = combinePlans(plans);
    assert.equal(v.clipStarts.length, 39);
    assert.equal(v.pieces[39].source, 39);
});
