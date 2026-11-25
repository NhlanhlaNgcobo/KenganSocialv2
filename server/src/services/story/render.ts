/**
 * Renders a Story Studio storyboard to a vertical MP4 (1080x1920, at most 60 s) with FFmpeg only:
 *  - one AI still per scene (generateImage, free tier first), the cast's looks in every prompt so
 *    characters stay recognisable; a designed gradient if no image can be made
 *  - each line spoken in its character's voice (createSpeech: local Kokoro or ElevenLabs); without a
 *    voice provider the video is captions-only, timed at a natural reading pace
 *  - slow push-in / pull-out on each still, burned captions with the speaker's name, big on-screen
 *    text for ads, cuts between scenes
 *  - audio mastered to -14 LUFS (the loudness YouTube and TikTok normalise to)
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FFMPEG, probe, run } from '../ffmpeg-runner.js';
import { type Board, type Scene, MAX_CLIP_SECONDS, MAX_SECONDS, speakerName, voiceFor, WORDS_PER_SECOND } from './schema';

export const RENDER_DIR = path.join(os.tmpdir(), 'kengan-renders');
const W = 1080;
const H = 1920;
const FPS = 30;
const GAP = 0.3; // pause between lines

/** One of the user's own files, copied locally for rendering. */
export interface LocalAsset {
    kind: 'image' | 'video';
    path: string;
    duration: number;
    hasAudio: boolean;
}

export interface RenderDeps {
    image?: (prompt: string) => Promise<Buffer>;
    speech?: (text: string, voice: string) => Promise<Buffer>;
    /** Copies the user's asset `id` into `dir` and describes it (scenes with an asset use it). */
    asset?: (id: string, dir: string) => Promise<LocalAsset>;
    onProgress?: (fraction: number, stage: string) => void;
}
export interface RenderResult {
    path: string;
    duration: number;
    warnings: string[];
}

/** The still-image prompt for a scene: style, framing, setting, and the look of who's in it. */
export function imagePrompt(board: Board, scene: Scene): string {
    const present = board.characters.filter((c) => scene.lines.some((l) => l.speaker === c.id) || scene.visual.toLowerCase().includes(c.name.toLowerCase()));
    const cast = present.map((c) => `${c.name}: ${c.look}`).join('; ');
    return [board.style, `${scene.shot}, vertical 9:16 frame`, scene.visual, cast && `Characters — ${cast}`, 'no text, no captions, no watermark, no logos'].filter(Boolean).join('. ').slice(0, 1500);
}

/** ASS subtitle escaping: braces and backslashes would be read as override tags. */
const assText = (s: string) => s.replace(/\\/g, '\\\\').replace(/[{}]/g, '').replace(/\n/g, ' ');
const assTime = (t: number) => {
    const cs = Math.max(0, Math.round(t * 100));
    const h = Math.floor(cs / 360000);
    const m = Math.floor((cs % 360000) / 6000);
    const s = Math.floor((cs % 6000) / 100);
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
};

export function sceneAss(board: Board, scene: Scene, timings: { start: number; end: number }[], duration: number): string {
    const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
WrapStyle: 0

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Line,Arial,58,&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,4,2,2,80,80,330,1
Style: Big,Arial,92,&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,6,3,8,70,70,260,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
    const events: string[] = [];
    if (scene.onScreen) events.push(`Dialogue: 1,${assTime(0)},${assTime(duration)},Big,,0,0,0,,${assText(scene.onScreen.toUpperCase())}`);
    scene.lines.forEach((line, i) => {
        const t = timings[i];
        if (!t) return;
        const name = speakerName(board, line.speaker);
        const label = name ? `{\\c&H33D7FF&}${assText(name)}:{\\r} ` : '';
        events.push(`Dialogue: 0,${assTime(t.start)},${assTime(t.end)},Line,,0,0,0,,${label}${assText(line.text)}`);
    });
    return header + events.join('\n') + '\n';
}

const estimate = (text: string) => Math.max(0.8, (text.match(/\S+/g) || []).length / WORDS_PER_SECOND);

/**
 * Integrated loudness (LUFS) of a file's audio, measured with FFmpeg's EBU R128 meter. Returns
 * null when it can't be read. (loudnorm itself turns long digital silence into invalid samples.)
 */
export function measureLufs(file: string, cwd?: string): Promise<number | null> {
    return new Promise((resolve) => {
        const p = spawn(FFMPEG, ['-hide_banner', '-nostats', '-i', file, '-map', '0:a:0', '-af', 'ebur128', '-f', 'null', '-'], { cwd, windowsHide: true });
        let err = '';
        p.stderr.on('data', (d) => {
            err = (err + d).slice(-20000);
        });
        p.on('error', () => resolve(null));
        p.on('close', () => {
            const summary = err.slice(err.lastIndexOf('Summary:'));
            const m = /I:\s*(-?[\d.]+|-inf)\s*LUFS/.exec(summary);
            resolve(m && m[1] !== '-inf' ? Number(m[1]) : null);
        });
    });
}

/** Gain (dB) that brings `lufs` to -14 LUFS, capped so near-silence isn't blown up into noise. */
export function masterGain(lufs: number | null): number {
    if (lufs === null || !Number.isFinite(lufs) || lufs < -60) return 0;
    return Math.max(-20, Math.min(12, -14 - lufs));
}

async function audioSeconds(file: string) {
    try {
        return (await probe(file)).duration || 0;
    } catch {
        return 0;
    }
}

export async function renderStory(board: Board, deps: RenderDeps = {}): Promise<RenderResult> {
    if (!board.scenes.length) throw Object.assign(new Error('The storyboard has no scenes.'), { status: 400 });
    fs.mkdirSync(RENDER_DIR, { recursive: true });
    const work = fs.mkdtempSync(path.join(RENDER_DIR, 'story-'));
    const warnings = new Set<string>();
    const progress = (f: number, stage: string) => deps.onProgress?.(Math.min(0.99, f), stage);
    const clips: string[] = [];
    let elapsed = 0;
    try {
        for (const [i, scene] of board.scenes.entries()) {
            if (elapsed >= MAX_SECONDS) break;
            const share = 0.9 / board.scenes.length;
            const base = i * share;

            // 1. Picture: the user's own image or clip if the scene has one, else an AI picture.
            progress(base, `Scene ${i + 1}: picture`);
            let img = path.join(work, `img_${i}.png`);
            let haveImage = false;
            let clip: (LocalAsset & { start: number; length: number; keepAudio: boolean }) | null = null;
            if (scene.asset && deps.asset) {
                try {
                    const local = await deps.asset(scene.asset.id, work);
                    if (local.kind === 'image') {
                        img = local.path;
                        haveImage = true;
                    } else {
                        const start = Math.min(scene.asset.start, Math.max(0, local.duration - 0.5));
                        const end = Math.min(scene.asset.end ?? local.duration, local.duration, start + MAX_CLIP_SECONDS);
                        clip = { ...local, start, length: Math.max(0.5, end - start), keepAudio: scene.asset.audio && local.hasAudio };
                    }
                } catch {
                    warnings.add("Some of your media couldn't be read, so those scenes use a generated picture instead.");
                }
            }
            if (!haveImage && !clip && deps.image) {
                try {
                    fs.writeFileSync(img, await deps.image(imagePrompt(board, scene)));
                    haveImage = true;
                } catch {
                    warnings.add('Some pictures could not be generated, so those scenes use a plain background.');
                }
            }
            if (!haveImage && !clip) {
                // A dark gradient that suits both drama and ads.
                await run(FFMPEG, ['-hide_banner', '-y', '-f', 'lavfi', '-i', `gradients=s=${W}x${H}:c0=0x1b1035:c1=0x0d3b4f:x0=0:y0=0:x1=${W}:y1=${H}:d=1`, '-frames:v', '1', img], { cwd: work });
            }

            // 2. Voices
            progress(base + share * 0.4, `Scene ${i + 1}: voices`);
            const timings: { start: number; end: number; file: string | null }[] = [];
            let t = 0.25;
            for (const [j, line] of scene.lines.entries()) {
                let file: string | null = null;
                let dur = estimate(line.text);
                if (deps.speech) {
                    try {
                        const audio = await deps.speech(line.text, voiceFor(board, line.speaker));
                        file = `line_${i}_${j}.mp3`;
                        fs.writeFileSync(path.join(work, file), audio);
                        dur = (await audioSeconds(path.join(work, file))) || dur;
                    } catch {
                        file = null;
                        warnings.add('Some lines could not be voiced, so they appear as captions only.');
                    }
                }
                timings.push({ start: t, end: t + dur, file });
                t += dur + GAP;
            }
            const duration = Math.min(MAX_SECONDS - elapsed, Math.max(2, (timings[timings.length - 1]?.end ?? 0) + 0.5, scene.onScreen ? 2.5 : 0, clip?.length ?? 0));
            if (duration < 0.5) break;

            // 3. Scene audio: each voiced line placed at its start time over silence.
            const sceneAudio = `audio_${i}.wav`;
            const voiced = timings.filter((x) => x.file);
            const inputs = voiced.flatMap((x) => ['-i', x.file as string]);
            const mix = voiced.map((x, k) => `[${k + 1}:a]aresample=48000,aformat=channel_layouts=stereo,adelay=${Math.round(x.start * 1000)}:all=1[a${k}]`);
            const labels = voiced.map((_, k) => `[a${k}]`);
            if (clip?.keepAudio) {
                // Under speech the clip's sound is lowered; on its own it plays at full level.
                const k = voiced.length + 1;
                inputs.push('-ss', clip.start.toFixed(3), '-t', clip.length.toFixed(3), '-i', clip.path);
                mix.push(`[${k}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${voiced.length ? 0.35 : 1}[clipa]`);
                labels.push('[clipa]');
            }
            const filter = labels.length ? `${mix.join(';')};[0:a]${labels.join('')}amix=inputs=${labels.length + 1}:duration=first:normalize=0[out]` : '[0:a]anull[out]';
            await run(FFMPEG, ['-hide_banner', '-y', '-f', 'lavfi', '-t', duration.toFixed(3), '-i', 'anullsrc=r=48000:cl=stereo', ...inputs, '-filter_complex', filter, '-map', '[out]', '-t', duration.toFixed(3), sceneAudio], { cwd: work });

            // 4. Captions
            fs.writeFileSync(path.join(work, `subs_${i}.ass`), sceneAss(board, scene, timings, duration));

            // 5. Moving picture + captions + audio
            progress(base + share * 0.6, `Scene ${i + 1}: animating`);
            const frames = Math.max(1, Math.round(duration * FPS));
            const zoom = i % 2 === 0 ? `1+0.10*on/${frames}` : `1.10-0.10*on/${frames}`;
            const out = `scene_${i}.mp4`;
            if (clip) {
                await run(FFMPEG, [
                    '-hide_banner', '-y', '-ss', clip.start.toFixed(3), '-t', clip.length.toFixed(3), '-i', clip.path, '-i', sceneAudio,
                    '-filter_complex', `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=${FPS},tpad=stop_mode=clone:stop_duration=${MAX_SECONDS},trim=duration=${duration.toFixed(3)},setpts=PTS-STARTPTS,subtitles=subs_${i}.ass,format=yuv420p[v]`,
                    '-map', '[v]', '-map', '1:a', '-t', duration.toFixed(3),
                    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-r', String(FPS), '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', out,
                ], { cwd: work });
                clips.push(out);
                elapsed += duration;
                continue;
            }
            await run(FFMPEG, [
                '-hide_banner', '-y', '-loop', '1', '-framerate', String(FPS), '-i', path.relative(work, img) || img, '-i', sceneAudio,
                '-filter_complex', `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,zoompan=z='${zoom}':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${W}x${H}:fps=${FPS},subtitles=subs_${i}.ass,format=yuv420p[v]`,
                '-map', '[v]', '-map', '1:a', '-t', duration.toFixed(3),
                '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-r', String(FPS), '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', out,
            ], { cwd: work });
            clips.push(out);
            elapsed += duration;
        }

        // 6. Join and master
        progress(0.92, 'Mastering audio');
        fs.writeFileSync(path.join(work, 'list.txt'), clips.map((c) => `file '${c}'`).join('\n'));
        await run(FFMPEG, ['-hide_banner', '-y', '-f', 'concat', '-safe', '0', '-i', 'list.txt', '-c', 'copy', 'joined.mp4'], { cwd: work });
        const final = path.join(RENDER_DIR, `story_${path.basename(work)}.mp4`);
        const gain = masterGain(await measureLufs('joined.mp4', work));
        // -14 LUFS with a limiter at about -1.5 dBTP.
        await run(FFMPEG, ['-hide_banner', '-y', '-i', 'joined.mp4', '-t', String(MAX_SECONDS), '-c:v', 'copy', '-af', `volume=${gain.toFixed(2)}dB,alimiter=limit=0.84:level=false`, '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-movflags', '+faststart', final], { cwd: work });
        progress(1, 'Done');
        return { path: final, duration: Math.round(((await probe(final)).duration || elapsed) * 10) / 10, warnings: [...warnings] };
    } finally {
        fs.rm(work, { recursive: true, force: true }, () => {});
    }
}
