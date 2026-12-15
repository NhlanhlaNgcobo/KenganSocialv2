import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function measured(over: any = {}) {
    return {
        format: { ratio: '16:9' },
        pacing: { label: 'medium', maxPauseSec: 0.5, avgShotSec: 8, cutsPerMinute: 7 },
        zooms: { punchIns: true, perMinute: 3, amount: 0.18, slowZoom: false },
        color: { look: 'natural', stats: { saturation: 0.3, contrast: 0.2 } },
        captions: { enabled: true, y: 0.86, wordsPerCaption: 6, uppercase: false, font: 'Poppins', size: 0.045, color: '#ffffff', highlight: '#facc15', background: true, outline: false, animation: 'fade' },
        hook: { title: true, coldOpen: true },
        callouts: { enabled: true, perMinute: 0.6 },
        speech: { wordsPerSecond: 2.6 },
        measured: { durationSec: 600 },
        ...over,
    };
}

test('templates: several references combine by median and majority; an odd one does not skew the style', async () => {
    const { referenceFrom, newTemplate, withReference } = await import('../../src/services/ai-edit/templates.js');
    const r1 = referenceFrom(measured(), { id: 'r1', source: { type: 'upload', title: 'Ep 1' } });
    const r2 = referenceFrom(measured({ pacing: { label: 'medium', maxPauseSec: 0.4, avgShotSec: 7, cutsPerMinute: 8 } }), { id: 'r2', source: { type: 'link', url: 'https://youtu.be/x' } });
    // An outlier: a fast vertical teaser.
    const r3 = referenceFrom(
        measured({ format: { ratio: '9:16' }, pacing: { label: 'fast', maxPauseSec: 0.15, avgShotSec: 2, cutsPerMinute: 30 }, captions: { ...measured().captions, uppercase: true, font: 'Anton' } }),
        { id: 'r3', source: { type: 'upload' } }
    );

    let t: any = newTemplate({ id: 't1', name: '  Podcast  ', reference: r1, createdBy: 'u1' });
    assert.equal(t.name, 'Podcast');
    assert.equal(t.version, 1);
    assert.equal(t.references.length, 1);
    assert.equal(t.pacing.maxPauseSec, 0.5);
    assert.match(t.summary, /Learned from 1 reference\./);

    t = withReference(t, r2);
    t = withReference(t, r3);
    assert.equal(t.references.length, 3);
    assert.equal(t.format.ratio, '16:9', 'majority ratio');
    assert.equal(t.pacing.label, 'medium');
    assert.equal(t.pacing.maxPauseSec, 0.4, 'median pause');
    assert.equal(t.pacing.avgShotSec, 7, 'median shot length, not the mean (5.67)');
    assert.equal(t.captions.font, 'Poppins');
    assert.equal(t.captions.uppercase, false);
    assert.equal(t.color.stats.saturation, 0.3);
    assert.match(t.summary, /Learned from 3 references\./);
});

test('templates: user adjustments survive adding and removing references; versions copy everything', async () => {
    const { referenceFrom, newTemplate, withReference, withoutReference, withChanges, newVersion, nextVersionName, MAX_REFERENCES } = await import('../../src/services/ai-edit/templates.js');
    const ref = (id: string, over: any = {}) => referenceFrom(measured(over), { id, source: { type: 'upload' } });
    let t: any = newTemplate({ id: 't1', name: 'Podcast', reference: ref('r1'), createdBy: 'u1' });

    t = withChanges(t, { name: 'Podcast main', captions: { font: 'Anton', uppercase: true }, zooms: { perMinute: 5 }, references: [], id: 'hijack' });
    assert.equal(t.name, 'Podcast main');
    assert.equal(t.id, 't1', 'only name and style fields change');
    assert.equal(t.references.length, 1);
    assert.equal(t.captions.font, 'Anton');
    assert.equal(t.zooms.perMinute, 5);

    t = withReference(t, ref('r2', { zooms: { punchIns: true, perMinute: 9, amount: 0.2, slowZoom: false } }));
    assert.equal(t.captions.font, 'Anton', 'override kept after a new reference');
    assert.equal(t.zooms.perMinute, 5);
    t = withoutReference(t, 'r1');
    assert.deepEqual(t.references.map((r: any) => r.id), ['r2']);
    assert.equal(t.captions.uppercase, true);
    assert.throws(() => withoutReference(t, 'r2'), /at least one reference/);
    assert.throws(() => withoutReference(t, 'nope'), /not in this template/);

    // Values out of range are clamped like any other style.
    assert.equal(withChanges(t, { pacing: { maxPauseSec: 99 } }).pacing.maxPauseSec, 1.5);

    const v2: any = newVersion(t, { id: 't2', createdBy: 'u2' });
    assert.equal(v2.name, 'Podcast main v2');
    assert.equal(v2.version, 2);
    assert.equal(v2.parentId, 't1');
    assert.deepEqual(v2.references.map((r: any) => r.id), ['r2']);
    assert.equal(v2.captions.font, 'Anton');
    assert.equal(newVersion(v2, { id: 't3', name: 'Podcast v3 (fast)', createdBy: 'u1' }).name, 'Podcast v3 (fast)');
    assert.equal(nextVersionName('Podcast v2'), 'Podcast v3');
    assert.equal(nextVersionName('Vlog'), 'Vlog v2');

    for (let i = t.references.length; i < MAX_REFERENCES; i += 1) t = withReference(t, ref(`x${i}`));
    assert.throws(() => withReference(t, ref('one-too-many')), /up to 10 references/);
});

test('templates: a style saved before templates becomes a one-reference template when changed', async () => {
    const { withReference, referenceFrom } = await import('../../src/services/ai-edit/templates.js');
    const { sanitizeProfile } = await import('../../src/services/ai-edit/profile.js');
    const legacy = { id: 'old', ...sanitizeProfile({ ...measured(), name: 'Old style', source: { type: 'link', url: 'https://x' } }), thumbnail: 'data:x', createdAt: '2026-01-01' };
    const t: any = withReference(legacy, referenceFrom(measured(), { id: 'r2', source: { type: 'upload' } }));
    assert.deepEqual(t.references.map((r: any) => r.id), ['old', 'r2']);
    assert.equal(t.name, 'Old style');
    assert.equal(t.kind, 'template');
});

test('reference videos are deleted after measuring, but only inside the import folder', async () => {
    const { removeReference, shortTitle } = await import('../../src/services/ai-edit/jobs.js');
    // Templates named after a long video title are cut at a word, not mid-word.
    assert.equal(shortTitle('I Trained ChatGPT on the Most Addictive Editing Style! (And It Worked)'), 'I Trained ChatGPT on the Most Addictive');
    assert.equal(shortTitle('Short title'), 'Short title');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'refs-'));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'other-'));
    try {
        const inside = path.join(dir, 'ref.mp4');
        const elsewhere = path.join(outside, 'keep.mp4');
        fs.writeFileSync(inside, 'x');
        fs.writeFileSync(elsewhere, 'x');
        assert.equal(removeReference(inside, dir), true);
        assert.equal(removeReference(elsewhere, dir), false);
        assert.equal(removeReference(path.join(dir, '..', path.basename(outside), 'keep.mp4'), dir), false);
        await new Promise((r) => setTimeout(r, 100));
        assert.equal(fs.existsSync(inside), false);
        assert.equal(fs.existsSync(elsewhere), true);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
        fs.rmSync(outside, { recursive: true, force: true });
    }
});

test('edit templates: style edits are sanitised before they are saved as overrides', async () => {
    const { newTemplate, referenceFrom, withChanges } = await import('../../src/services/ai-edit/templates.js');
    const { sanitizeProfile } = await import('../../src/services/ai-edit/profile.js');
    const profile = sanitizeProfile({ format: { aspect: '9:16' }, pacing: { avgShotSec: 2, cutsPerMinute: 28 } });
    const t = newTemplate({ id: 't', name: 'Podcast', reference: referenceFrom(profile, { id: 'r' }), createdBy: 'u' });
    const next = withChanges(t, { captions: { font: 'x'.repeat(900000), junk: { deep: true } }, pacing: { cutsPerMinute: 99999 } });
    assert.ok(JSON.stringify(next.overrides).length < 2000, 'no oversized values are stored');
    assert.equal(next.overrides.captions?.junk, undefined, 'unknown fields are dropped');
    assert.ok(next.overrides.pacing.cutsPerMinute <= 120, 'values are clamped');
});
