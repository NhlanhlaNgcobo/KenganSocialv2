import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.PYTHON_API_URL = 'http://127.0.0.1:1'; // no video service: framing falls back to a centre crop

test('autopilot asks for padded sections of the chosen moments only', async () => {
    const { sectionsFor } = await import('../../src/services/autopilot/sections');
    assert.deepEqual(sectionsFor([{ id: 'a', start: 0.5, end: 20 }, { id: 'b', start: 100, end: 130 }]), [
        { id: 'a', start: 0, end: 21.5 },
        { id: 'b', start: 98.5, end: 131.5 },
    ]);
});

test('a clip rendered from a full-quality section matches the clip rendered from the whole video', { timeout: 300000 }, async () => {
    const { FFMPEG, run, probe } = await import('../../src/services/ffmpeg-runner.js');
    const { renderClip } = await import('../../src/services/clips/render-clip.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sections-'));
    const full = path.join(dir, 'full.mp4');
    const section = path.join(dir, 'section.mp4');
    try {
        // 30 s landscape test pattern (it shows a running clock) with a tone.
        await run(FFMPEG, ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000', '-t', '30', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', full]);
        // What yt-dlp --download-sections "*8.5-21.5" --force-keyframes-at-cuts produces.
        await run(FFMPEG, ['-hide_banner', '-y', '-ss', '8.5', '-i', full, '-t', '13', '-c:v', 'libx264', '-preset', 'ultrafast', '-force_key_frames', 'expr:eq(n,0)', '-c:a', 'aac', section]);

        const clip = { id: 'clip_1', start: 10, end: 20, title: 'Test', hook: '' };
        const common = { clip, words: [], ratio: '9:16', layout: 'auto', captionStyle: 'none', hookTitle: false };
        const a: any = await renderClip({ ...common, sourcePath: full });
        const b: any = await renderClip({ ...common, sourcePath: section, sourceOffset: 8.5 });
        const [ia, ib] = [await probe(a.outputPath), await probe(b.outputPath)];
        assert.equal(ib.width, ia.width);
        assert.equal(ib.height, ia.height);
        assert.ok(Math.abs(ia.duration - ib.duration) < 0.1, `durations ${ia.duration} vs ${ib.duration}`);
        assert.ok(ib.hasAudio);

        // Same picture: the frame 2 s in (the test pattern's clock) is near-identical in both.
        const frame = async (file: string, out: string) => run(FFMPEG, ['-hide_banner', '-y', '-ss', '2', '-i', file, '-frames:v', '1', out]);
        await frame(a.outputPath, path.join(dir, 'a.png'));
        await frame(b.outputPath, path.join(dir, 'b.png'));
        const ssim = await new Promise<string>((resolve, reject) => {
            import('node:child_process').then(({ spawn }) => {
                const p = spawn(FFMPEG, ['-hide_banner', '-i', path.join(dir, 'a.png'), '-i', path.join(dir, 'b.png'), '-lavfi', 'ssim', '-f', 'null', '-']);
                let err = '';
                p.stderr.on('data', (d) => (err += d));
                p.on('close', () => resolve(err));
                p.on('error', reject);
            });
        });
        const all = Number(/All:([\d.]+)/.exec(ssim)?.[1]);
        assert.ok(all > 0.9, `SSIM ${all}: the section render shows the same moment`);
        for (const r of [a, b]) fs.rmSync(r.outputPath, { force: true });
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
