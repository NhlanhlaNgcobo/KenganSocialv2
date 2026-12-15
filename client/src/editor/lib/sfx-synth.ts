/**
 * Built-in sound effects for AI Edit: short impact, whoosh, pop and riser sounds generated in the
 * browser (seeded, so the same kind always sounds the same) and returned as 16-bit mono WAV files.
 * No downloads and no third-party samples, so there is nothing to license.
 */
export type SfxKind = 'impact' | 'whoosh' | 'pop' | 'riser';

const RATE = 44100;

/** Small deterministic PRNG (mulberry32). */
function rng(seed: number) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** One-pole low-pass, cutoff in Hz per sample (lets a filter sweep). */
function lowpass(input: Float32Array, cutoff: (i: number) => number) {
    const out = new Float32Array(input.length);
    let y = 0;
    for (let i = 0; i < input.length; i++) {
        const a = 1 - Math.exp((-2 * Math.PI * Math.min(cutoff(i), RATE / 2.2)) / RATE);
        y += a * (input[i] - y);
        out[i] = y;
    }
    return out;
}

function noise(n: number, seed: number) {
    const r = rng(seed);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = r() * 2 - 1;
    return out;
}

function normalize(x: Float32Array, peak = 0.89) {
    let max = 0;
    for (const v of x) max = Math.max(max, Math.abs(v));
    if (max > 0) for (let i = 0; i < x.length; i++) x[i] = (x[i] / max) * peak;
    return x;
}

/** Short fades so a sound never clicks in or out. */
function fade(x: Float32Array, inSec = 0.003, outSec = 0.02) {
    const fi = Math.max(1, Math.round(inSec * RATE));
    const fo = Math.max(1, Math.round(outSec * RATE));
    for (let i = 0; i < Math.min(fi, x.length); i++) x[i] *= i / fi;
    for (let i = 0; i < Math.min(fo, x.length); i++) x[x.length - 1 - i] *= i / fo;
    return x;
}

export function synthesize(kind: SfxKind): Float32Array {
    switch (kind) {
        case 'impact': {
            // Sub-bass thump with a falling pitch, plus a short filtered noise crack.
            const n = Math.round(0.9 * RATE);
            const body = new Float32Array(n);
            let phase = 0;
            for (let i = 0; i < n; i++) {
                const t = i / RATE;
                const f = 45 + 110 * Math.exp(-t * 18);
                phase += (2 * Math.PI * f) / RATE;
                body[i] = Math.sin(phase) * Math.exp(-t * 5.5);
            }
            const crack = lowpass(noise(n, 11), () => 2400);
            for (let i = 0; i < n; i++) body[i] += 0.5 * crack[i] * Math.exp((-i / RATE) * 38);
            return fade(normalize(body), 0.001, 0.08);
        }
        case 'whoosh': {
            // Noise swept up then down through a low-pass, with a swell in the middle.
            const n = Math.round(0.55 * RATE);
            const swept = lowpass(noise(n, 23), (i) => {
                const p = i / n;
                return 300 + 5200 * Math.sin(Math.PI * p) ** 2;
            });
            for (let i = 0; i < n; i++) {
                const p = i / n;
                swept[i] *= Math.sin(Math.PI * p) ** 1.6;
            }
            return fade(normalize(swept, 0.8), 0.005, 0.05);
        }
        case 'pop': {
            // Quick rising sine "bloop".
            const n = Math.round(0.14 * RATE);
            const out = new Float32Array(n);
            let phase = 0;
            for (let i = 0; i < n; i++) {
                const t = i / RATE;
                const f = 520 + 900 * (1 - Math.exp(-t * 60));
                phase += (2 * Math.PI * f) / RATE;
                out[i] = Math.sin(phase) * Math.exp(-t * 32);
            }
            return fade(normalize(out, 0.75), 0.001, 0.015);
        }
        case 'riser': {
            // Two detuned saws rising in pitch, with noise opening up, building to the end.
            const n = Math.round(1.6 * RATE);
            const out = new Float32Array(n);
            const hiss = lowpass(noise(n, 37), (i) => 400 + 7000 * (i / n) ** 2);
            let p1 = 0;
            let p2 = 0;
            for (let i = 0; i < n; i++) {
                const p = i / n;
                const f = 110 * 2 ** (p * 2.5);
                p1 = (p1 + f / RATE) % 1;
                p2 = (p2 + (f * 1.012) / RATE) % 1;
                const saw = (p1 * 2 - 1 + (p2 * 2 - 1)) * 0.5;
                out[i] = (saw * 0.55 + hiss[i] * 0.45) * p ** 1.8;
            }
            const smooth = lowpass(out, (i) => 800 + 6000 * (i / n));
            return fade(normalize(smooth, 0.8), 0.01, 0.03);
        }
    }
}

/** 16-bit PCM mono WAV. */
export function encodeWav(samples: Float32Array, rate = RATE): Blob {
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);
    const text = (offset: number, s: string) => [...s].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
    text(0, 'RIFF');
    view.setUint32(4, 36 + samples.length * 2, true);
    text(8, 'WAVE');
    text(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    text(36, 'data');
    view.setUint32(40, samples.length * 2, true);
    for (let i = 0; i < samples.length; i++) view.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), true);
    return new Blob([buffer], { type: 'audio/wav' });
}

export const sfxFile = (kind: SfxKind) => new File([encodeWav(synthesize(kind))], `sfx-${kind}.wav`, { type: 'audio/wav' });
