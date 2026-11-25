import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.PYTHON_API_URL = 'http://127.0.0.1:1';

test('assets: scenes keep only the workspace media; clip in/out points set the timing', async () => {
    const { normalizeBoard, MAX_CLIP_SECONDS } = await import('../../src/services/story/schema');
    const assets = new Map([
        ['img1', { id: 'img1', kind: 'image' as const, duration: 0 }],
        ['vid1', { id: 'vid1', kind: 'video' as const, duration: 40 }],
    ]);
    const board = normalizeBoard(
        {
            scenes: [
                { id: 's1', visual: 'product', asset: { id: 'img1' }, lines: [{ speaker: 'narrator', text: 'Meet it.' }] },
                { id: 's2', visual: 'gym', asset: { id: 'vid1', start: 12, end: 20, audio: true }, lines: [] },
                { id: 's3', visual: 'x', asset: { id: 'someone-elses' }, lines: [{ speaker: 'narrator', text: 'Hi.' }] },
                { id: 's4', visual: 'long clip', asset: { id: 'vid1', start: 5 }, lines: [] },
                { id: 's5', visual: 'bad range', asset: { id: 'vid1', start: 39.9, end: 3 }, lines: [] },
            ],
        },
        'ad',
        assets
    );
    assert.deepEqual(board.scenes[0].asset, { id: 'img1', start: 0, end: null, audio: false });
    assert.deepEqual(board.scenes[1].asset, { id: 'vid1', start: 12, end: 20, audio: true });
    assert.equal(board.scenes[1].durationS, 8, 'a silent clip scene lasts as long as its clip');
    assert.equal(board.scenes[2].asset, null, 'unknown media is dropped');
    assert.equal(board.scenes[3].asset!.end, 5 + MAX_CLIP_SECONDS, 'no out point: capped clip length');
    assert.equal(board.scenes[3].durationS, MAX_CLIP_SECONDS);
    assert.equal(board.scenes[4].asset!.start, 39.5, 'start clamped inside the clip');
    assert.equal(board.scenes[4].asset!.end, null, 'an out point before the in point is ignored');
});

test('writer: media is offered, valid picks kept, unknown ids dropped, rewrites keep the scene media', async () => {
    const { writeDraft, regenerateScene, mediaSection } = await import('../../src/services/story/writer');
    const media = [
        { id: 'prod1', kind: 'image' as const, duration: 0, name: 'Serum bottle', note: 'front, white background' },
        { id: 'gym1', kind: 'video' as const, duration: 30, name: 'Our gym', note: 'warm-up, wide' },
    ];
    assert.match(mediaSection(media), /prod1: photo: Serum bottle \(front, white background\)/);
    assert.match(mediaSection(media), /gym1: video clip, 30 s/);
    assert.equal(mediaSection([]), '');
    let prompt = '';
    const fake = async (parts: { text: string }[]) => {
        prompt = parts[0].text;
        if (prompt.includes('Rewrite ONE scene')) return { visual: 'new', lines: [{ speaker: 'narrator', text: 'Rewritten.' }] };
        return {
            scenes: [
                { id: 's1', visual: 'bottle', asset: { id: 'prod1' }, lines: [{ speaker: 'narrator', text: 'This is it.' }] },
                { id: 's2', visual: 'gym', asset: { id: 'gym1', start: 2, end: 6 }, lines: [{ speaker: 'narrator', text: 'Train hard.' }] },
                { id: 's3', visual: 'made up', asset: { id: 'invented' }, lines: [{ speaker: 'narrator', text: 'Buy.' }] },
            ],
        };
    };
    const board = await writeDraft('ad', { product: 'Glow', whatItDoes: 'a vitamin C serum', audience: 'x', framework: 'pas', seconds: 30 }, fake, media);
    assert.match(prompt, /uploaded their own media/);
    assert.deepEqual(board.scenes.map((s) => s.asset?.id ?? null), ['prod1', 'gym1', null]);
    const next = await regenerateScene(board, 's2', 'shorter', fake, media);
    assert.equal(next.scenes[1].asset!.id, 'gym1', 'the rewrite kept the clip');
    assert.equal(next.scenes[1].lines[0].text, 'Rewritten.');
});

test('render: the user image and clip are used, the clip trimmed, cropped to 9:16 and held to the scene length', { timeout: 600000 }, async () => {
    const { normalizeBoard } = await import('../../src/services/story/schema');
    const { renderStory } = await import('../../src/services/story/render');
    const { FFMPEG, run, probe } = await import('../../src/services/ffmpeg-runner.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'story-own-'));
    try {
        const photo = path.join(dir, 'photo.jpg');
        await run(FFMPEG, ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1200x800', '-frames:v', '1', photo]);
        const clip = path.join(dir, 'clip.mp4');
        await run(FFMPEG, ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000', '-t', '10', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', clip]);
        const assets = new Map([
            ['p', { id: 'p', kind: 'image' as const, duration: 0 }],
            ['c', { id: 'c', kind: 'video' as const, duration: 10 }],
        ]);
        const board = normalizeBoard(
            {
                scenes: [
                    { id: 's1', visual: 'product', asset: { id: 'p' }, lines: [], onScreen: 'Meet Glow' },
                    // 3 s of clip, but the line needs longer: the clip holds its last frame
                    { id: 's2', visual: 'gym', asset: { id: 'c', start: 2, end: 5, audio: true }, lines: [{ speaker: 'narrator', text: 'one two three four five six seven eight nine ten eleven twelve' }] },
                    { id: 's3', visual: 'gym', asset: { id: 'c', start: 0, end: 4, audio: true }, lines: [] },
                ],
            },
            'ad',
            assets
        );
        let images = 0;
        const result = await renderStory(board, {
            image: async () => {
                images += 1;
                throw new Error('should not be called');
            },
            asset: async (id, work) => {
                const src = id === 'p' ? photo : clip;
                const dest = path.join(work, path.basename(src));
                fs.copyFileSync(src, dest);
                return { kind: id === 'p' ? 'image' : 'video', path: dest, duration: id === 'p' ? 0 : 10, hasAudio: id !== 'p' };
            },
        });
        try {
            const info = await probe(result.path);
            assert.equal(images, 0, 'no AI pictures for scenes with the user media');
            assert.equal(info.width, 1080);
            assert.equal(info.height, 1920);
            // s1: on-screen text only = 2.5 s; s2: 0.25 + 12 words / 2.6 + 0.5 = 5.37 s (> the 3 s clip); s3: the 4 s clip
            assert.ok(Math.abs(info.duration - (2.5 + 5.37 + 4)) < 0.5, `duration ${info.duration}`);
            assert.ok(info.hasAudio);
            assert.deepEqual(result.warnings, []);
        } finally {
            fs.rmSync(result.path, { force: true });
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('assets: files are only read from this workspace storage', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uploads-'));
    process.env.LOCAL_UPLOAD_DIR = root;
    process.env.SERVER_URL = 'http://localhost:5000';
    const { fetchAssetTo } = await import('../../src/services/story/assets');
    const { storedMediaUrl } = await import('../../src/services/media-links.js');
    const key = 'workspaces/ws1/story/assets/a.jpg';
    fs.mkdirSync(path.join(root, 'workspaces/ws1/story/assets'), { recursive: true });
    fs.writeFileSync(path.join(root, key), 'img');
    const dest = path.join(root, 'out.jpg');
    await fetchAssetTo({ mediaUrl: storedMediaUrl('local', key), workspaceId: 'ws1' }, dest);
    assert.equal(fs.readFileSync(dest, 'utf8'), 'img');
    await assert.rejects(fetchAssetTo({ mediaUrl: storedMediaUrl('local', key), workspaceId: 'ws2' }, dest), /not in this workspace/);
    await assert.rejects(fetchAssetTo({ mediaUrl: 'https://evil.example/a.jpg', workspaceId: 'ws1' }, dest), /not in this workspace/);
    fs.rmSync(root, { recursive: true, force: true });
});
