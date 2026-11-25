import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('story boards are cleaned and bounded: 60 s, scenes, lines, cast, speakers, ids', async () => {
    const { normalizeBoard, totalSeconds, MAX_SECONDS } = await import('../../src/services/story/schema');
    const longLine = 'word '.repeat(60);
    const board = normalizeBoard(
        {
            title: 'Revenge <b>bride</b>',
            characters: [
                { name: 'Mia', look: 'red dress', voice: 'af_bella' },
                { name: 'Mia', look: 'dup' },
                { name: 'Leo', voice: 'not-a-voice' },
                { name: '' },
                { name: 'A' }, { name: 'B' }, { name: 'C' },
            ],
            scenes: [
                { id: 's1', visual: 'Wedding hall', lines: [{ speaker: 'Mia', text: 'You lied to me.' }, { speaker: 'leo', text: 'Let me explain.' }, { speaker: 'Ghost', text: 'Narration.' }] },
                { id: 's1', visual: 'Rooftop', lines: [{ speaker: 'mia', text: 'Hi' }], locked: true },
                ...Array.from({ length: 12 }, (_, i) => ({ visual: `Scene ${i}`, lines: [{ speaker: 'Mia', text: longLine }] })),
            ],
            hooks: ['one', 'two'],
        },
        'drama'
    );
    assert.equal(board.characters.length, 4, 'cast capped at 4');
    assert.deepEqual(board.characters.map((c) => c.id).slice(0, 2), ['mia', 'leo'], 'duplicate names dropped');
    assert.ok(['af_heart', 'af_bella', 'af_nicole', 'bf_emma', 'am_michael', 'am_adam', 'am_fenrir', 'bm_george'].includes(board.characters[2].voice), 'unknown voice replaced');
    assert.deepEqual(board.scenes[0].lines.map((l) => l.speaker), ['mia', 'leo', 'narrator'], 'names map to ids, unknown → narrator');
    assert.notEqual(board.scenes[0].id, board.scenes[1].id, 'scene ids unique');
    assert.equal(board.scenes[1].locked, true);
    assert.ok(totalSeconds(board) <= MAX_SECONDS, `total ${totalSeconds(board)}`);
    assert.ok(board.scenes.length < 14, 'scenes that would pass 60 s are dropped');
});

test('writer: draft, editor review rewrites weak unlocked scenes only, single-scene regeneration', async () => {
    const { writeDraft, reviewAndImprove, regenerateScene } = await import('../../src/services/story/writer');
    const prompts: string[] = [];
    const draft = {
        title: 'The Fake CEO',
        characters: [{ name: 'Ava', look: 'black blazer, sharp bob', voice: 'af_heart' }, { name: 'Ken', look: 'grey suit' }],
        scenes: [
            { id: 's1', visual: 'Boardroom', lines: [{ speaker: 'Ava', text: 'You are fired.' }] },
            { id: 's2', visual: 'Lift', lines: [{ speaker: 'Ken', text: 'Long boring explanation.' }] },
            { id: 's3', visual: 'Car park', lines: [{ speaker: 'Ken', text: 'She has no idea who I am.' }] },
        ],
        cliffhanger: 'Ken owns the company.',
    };
    const fake = async (parts: { text: string }[]) => {
        const p = parts[0].text;
        prompts.push(p);
        if (p.includes('tough script editor')) return { score: 62, weakScenes: ['s2', 's3'], notes: ['s2 drags'] };
        if (p.includes('Rewrite ONE scene')) {
            const id = /"id":"(s\d)"/.exec(p.split('Scene to rewrite')[1])![1];
            return { id, visual: 'Lift, tight close-up', lines: [{ speaker: 'Ken', text: `Rewritten ${id}` }] };
        }
        return draft;
    };
    const board = await writeDraft('drama', { premise: 'A CEO fires the man who secretly owns the company', genre: 'billionaire', characters: [{ name: 'Ava', voice: 'bf_emma' }] }, fake);
    assert.equal(board.characters.find((c) => c.name === 'Ava')!.voice, 'bf_emma', 'the user-chosen voice wins');
    assert.match(prompts[0], /cliffhanger/);

    board.scenes[2].locked = true;
    const reviewed = await reviewAndImprove(board, fake);
    assert.equal(reviewed.review!.score, 62);
    assert.equal(reviewed.review!.rewritten, true);
    assert.equal(reviewed.scenes[1].lines[0].text, 'Rewritten s2');
    assert.equal(reviewed.scenes[2].lines[0].text, 'She has no idea who I am.', 'locked scene untouched');

    const again = await regenerateScene(reviewed, 's1', 'make it a slap', fake);
    assert.equal(again.scenes[0].lines[0].text, 'Rewritten s1');
    await assert.rejects(regenerateScene(again, 's3', 'x', fake), /locked/);
    await assert.rejects(regenerateScene(again, 'nope', 'x', fake), /not found/);

    // A good score keeps the script as written.
    const kept = await reviewAndImprove(board, async () => ({ score: 91, weakScenes: ['s1'], notes: [] }));
    assert.equal(kept.review!.rewritten, false);

    // Ads: the prompt carries the framework and the claims rule.
    await writeDraft('ad', { product: 'GlowSkin serum', whatItDoes: 'vitamin C serum', audience: 'women 25-40', framework: 'ugc', seconds: 30 }, fake);
    assert.match(prompts.at(-1)!, /UGC testimonial/);
    assert.match(prompts.at(-1)!, /no invented statistics/);
});

test('render: a real vertical MP4 with voices, captions and mastered audio, under 60 s', { timeout: 600000 }, async () => {
    const { normalizeBoard } = await import('../../src/services/story/schema');
    const { renderStory, imagePrompt, sceneAss } = await import('../../src/services/story/render');
    const { FFMPEG, run, probe } = await import('../../src/services/ffmpeg-runner.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'story-assets-'));
    try {
        const png = path.join(dir, 'still.png');
        await run(FFMPEG, ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=768x1365', '-frames:v', '1', png]);
        const tone = path.join(dir, 'tone.mp3');
        await run(FFMPEG, ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'sine=frequency=300:sample_rate=48000', '-t', '1.2', '-c:a', 'libmp3lame', tone]);

        const board = normalizeBoard(
            {
                title: 'Test',
                characters: [{ name: 'Mia', look: 'red dress, long black hair' }],
                scenes: [
                    { id: 's1', visual: 'Mia at a wedding', shot: 'close-up', lines: [{ speaker: 'Mia', text: 'You {lied} to me!' }, { speaker: 'narrator', text: 'She knew.' }] },
                    { id: 's2', visual: 'Rain', onScreen: 'Part 2 tomorrow', lines: [] },
                    { id: 's3', visual: 'Door', lines: [{ speaker: 'Mia', text: 'Open it.' }] },
                ],
            },
            'drama'
        );
        assert.match(imagePrompt(board, board.scenes[0]), /Mia: red dress, long black hair/);
        assert.match(imagePrompt(board, board.scenes[0]), /no text/);
        const ass = sceneAss(board, board.scenes[0], [{ start: 0.25, end: 1.45 }, { start: 1.75, end: 2.95 }], 3.5);
        assert.match(ass, /Mia:\{\\r\} You lied to me!/, 'speaker label, braces stripped');

        let imageCalls = 0;
        const stages: string[] = [];
        const result = await renderStory(board, {
            // The second picture fails: that scene must fall back to a background, not fail.
            image: async () => {
                imageCalls += 1;
                if (imageCalls === 2) throw new Error('provider down');
                return fs.readFileSync(png);
            },
            speech: async () => fs.readFileSync(tone),
            onProgress: (_f, stage) => stages.push(stage),
        });
        try {
            const info = await probe(result.path);
            assert.equal(info.width, 1080);
            assert.equal(info.height, 1920);
            assert.ok(info.hasAudio);
            // s1: 0.25 + 1.2 + 0.3 + 1.2 + 0.5 = 3.45; s2: 2.5 (on-screen only); s3: 0.25 + 1.2 + 0.5 = 1.95 → 2
            assert.ok(Math.abs(info.duration - (3.45 + 2.5 + 2)) < 0.4, `duration ${info.duration}`);
            assert.ok(result.warnings.some((w) => /plain background/.test(w)));
            assert.ok(stages.includes('Mastering audio'));
            const { measureLufs, masterGain } = await import('../../src/services/story/render');
            const lufs = await measureLufs(result.path);
            assert.ok(lufs !== null && Math.abs(lufs - -14) < 2, `mastered loudness ${lufs} LUFS`);
            assert.equal(masterGain(null), 0);
            assert.equal(masterGain(-70), 0, 'silence is not amplified');
            assert.equal(masterGain(-40), 12, 'gain capped');
            assert.equal(masterGain(-8), -6);
        } finally {
            fs.rmSync(result.path, { force: true });
        }

        // Without any providers: captions-only video, still valid.
        const silent = await renderStory(normalizeBoard({ scenes: [{ visual: 'x', lines: [{ speaker: 'narrator', text: 'Five words are spoken here.' }] }] }, 'ad'));
        try {
            const info = await probe(silent.path);
            assert.ok(info.duration > 2 && info.duration < 4, `silent duration ${info.duration}`);
        } finally {
            fs.rmSync(silent.path, { force: true });
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
