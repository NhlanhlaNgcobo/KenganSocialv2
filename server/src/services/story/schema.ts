/**
 * Story Studio storyboards: short dramas (episodes of a vertical series) and video ads, both at
 * most 60 seconds. One shape for both, so writing, review, editing and rendering are shared.
 * Everything from the AI or the browser goes through normalizeBoard before it is stored or rendered.
 */

export const MAX_SECONDS = 60;
export const MAX_SCENES = 10;
export const MAX_LINES = 6;
export const MAX_CHARACTERS = 4;
/** Spoken words per second used to estimate timing before audio exists (natural pace). */
export const WORDS_PER_SECOND = 2.6;

export type StoryKind = 'drama' | 'ad';

/** Local Kokoro voices (scripts/local-ai/kokoro_server.py); ElevenLabs uses its own ids. */
export const VOICES = [
    { id: 'af_heart', label: 'Warm female (US)' },
    { id: 'af_bella', label: 'Bright female (US)' },
    { id: 'af_nicole', label: 'Soft female (US)' },
    { id: 'bf_emma', label: 'Female (UK)' },
    { id: 'am_michael', label: 'Calm male (US)' },
    { id: 'am_adam', label: 'Deep male (US)' },
    { id: 'am_fenrir', label: 'Gritty male (US)' },
    { id: 'bm_george', label: 'Male (UK)' },
] as const;
export const NARRATOR_VOICE = 'am_michael';

export const DRAMA_GENRES = ['romance', 'revenge', 'billionaire', 'family secrets', 'thriller', 'workplace', 'campus', 'fantasy', 'comedy'] as const;
export const AD_FRAMEWORKS = {
    pas: { label: 'Problem → Agitate → Solve', guide: 'Open on a painful problem, twist the knife with a vivid consequence, then reveal the product as the relief.' },
    aida: { label: 'Attention → Interest → Desire → Action', guide: 'Pattern-interrupt hook, an intriguing fact, a desire-building benefit picture, then a direct call to action.' },
    ugc: { label: 'UGC testimonial', guide: 'A real-sounding creator talking to camera: "I didn\'t believe it until…", personal story, specific result, casual CTA.' },
    before_after: { label: 'Before / after', guide: 'Show life before (frustrating, specific), the switch moment, life after (specific, visual), then the CTA.' },
    problem_solution: { label: 'Problem → solution demo', guide: 'Name the problem in one line, demonstrate the product solving it step by step, end on the result and CTA.' },
    listicle: { label: '3 reasons', guide: 'Hook with the promise of reasons, give three punchy reasons each with a visual, then the CTA.' },
} as const;
export type AdFramework = keyof typeof AD_FRAMEWORKS;
export const AD_LENGTHS = [15, 30, 45, 60] as const;

export interface Character {
    id: string;
    name: string;
    /** How they look, repeated in every image prompt so they stay recognisable. */
    look: string;
    voice: string;
}
export interface Line {
    speaker: string; // a character id, or 'narrator'
    text: string;
    emotion?: string;
}
/** One of the user's own uploaded images or clips used for a scene (instead of an AI picture). */
export interface SceneAsset {
    id: string;
    /** Clips: the part to use, in seconds of the clip. */
    start: number;
    end: number | null;
    /** Clips: keep the clip's own sound under the voices. */
    audio: boolean;
}
/** What the board knows about an asset when timing a scene (kind and clip length). */
export interface AssetInfo {
    id: string;
    kind: 'image' | 'video';
    duration: number;
}
export const MAX_CLIP_SECONDS = 15;

export interface Scene {
    id: string;
    /** What the camera sees: used as the image prompt. */
    visual: string;
    shot: string;
    /** Big on-screen words (ads); optional. */
    onScreen: string;
    lines: Line[];
    durationS: number;
    locked: boolean;
    asset: SceneAsset | null;
}
export interface Board {
    kind: StoryKind;
    title: string;
    logline: string;
    style: string;
    characters: Character[];
    scenes: Scene[];
    /** Ads: alternative opening hooks to test. Dramas: the cliffhanger the episode ends on. */
    hooks: string[];
    cliffhanger: string;
    review?: { score: number; notes: string[]; rewritten: boolean } | null;
}

const text = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const slug = (v: string, fallback: string) => (v.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 24) || fallback);
const words = (s: string) => (s.match(/\S+/g) || []).length;

/** Seconds of a clip a scene uses (its in/out points, at most MAX_CLIP_SECONDS). */
export function clipSeconds(asset: SceneAsset | null, info?: AssetInfo): number {
    if (!asset || info?.kind !== 'video') return 0;
    const end = asset.end ?? info.duration;
    return Math.max(0, Math.min(MAX_CLIP_SECONDS, Math.min(end, info.duration) - asset.start));
}

/**
 * Seconds a scene needs: its spoken lines at a natural pace plus short pauses, at least 2 s, and at
 * least the length of the clip it uses.
 */
export function estimateSceneSeconds(lines: Line[], onScreen = '', clip = 0): number {
    const spoken = lines.reduce((n, l) => n + words(l.text), 0) / WORDS_PER_SECOND + Math.max(0, lines.length - 1) * 0.3;
    const reading = onScreen ? words(onScreen) / 3 : 0;
    return Math.round(Math.max(2, spoken + 0.6, reading, clip) * 10) / 10;
}

function normalizeSceneAsset(v: any, assets?: Map<string, AssetInfo>): SceneAsset | null {
    const id = typeof v === 'string' ? v : v?.id;
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(id)) return null;
    // When the workspace's assets are known, a reference to anything else is dropped.
    if (assets && !assets.has(id)) return null;
    const info = assets?.get(id);
    const num = (x: unknown) => (Number.isFinite(Number(x)) && Number(x) >= 0 ? Math.round(Number(x) * 100) / 100 : null);
    let start = num(v?.start) ?? 0;
    let end = v?.end === null || v?.end === undefined ? null : num(v.end);
    if (info?.kind === 'video') {
        start = Math.min(start, Math.max(0, info.duration - 0.5));
        if (end !== null && end <= start + 0.3) end = null;
        if (end !== null) end = Math.min(end, info.duration);
        // A clip without an out point uses its first MAX_CLIP_SECONDS.
        if (end === null && info.duration - start > MAX_CLIP_SECONDS) end = Math.round((start + MAX_CLIP_SECONDS) * 100) / 100;
    }
    return { id, start, end, audio: v?.audio === true };
}

export function totalSeconds(board: Pick<Board, 'scenes'>): number {
    return Math.round(board.scenes.reduce((n, s) => n + s.durationS, 0) * 10) / 10;
}

const VOICE_IDS = new Set<string>(VOICES.map((v) => v.id));

/** Cleans and bounds a storyboard (from the AI or the browser). Keeps ids stable where given. */
export function normalizeBoard(input: any, kind: StoryKind, assets?: Map<string, AssetInfo>): Board {
    const characters: Character[] = [];
    const usedIds = new Set<string>();
    for (const [i, c] of (Array.isArray(input?.characters) ? input.characters : []).slice(0, 20).entries()) {
        if (characters.length >= MAX_CHARACTERS) break;
        const name = text(c?.name, 40);
        if (!name || characters.some((x) => x.name.toLowerCase() === name.toLowerCase())) continue; // blank or duplicate
        let id = slug(String(c?.id || name), `c${i + 1}`);
        while (usedIds.has(id) || id === 'narrator') id = `${id}_${i + 1}`;
        usedIds.add(id);
        const voice = VOICE_IDS.has(c?.voice) ? c.voice : VOICES[i % VOICES.length].id;
        characters.push({ id, name, look: text(c?.look, 240), voice });
    }
    const byName = new Map(characters.map((c) => [c.name.toLowerCase(), c.id]));
    const speakerId = (s: unknown) => {
        const v = String(s ?? '').trim();
        if (usedIds.has(v)) return v;
        return byName.get(v.toLowerCase()) || 'narrator';
    };

    const scenes: Scene[] = [];
    let total = 0;
    for (const [i, s] of (Array.isArray(input?.scenes) ? input.scenes : []).slice(0, MAX_SCENES).entries()) {
        const lines: Line[] = (Array.isArray(s?.lines) ? s.lines : [])
            .slice(0, MAX_LINES)
            .map((l: any) => ({ speaker: speakerId(l?.speaker), text: text(l?.text, 220), emotion: text(l?.emotion, 30) }))
            .filter((l: Line) => l.text);
        const onScreen = text(s?.onScreen, 80);
        const visual = text(s?.visual, 400);
        const asset = normalizeSceneAsset(s?.asset, assets);
        if (!visual && !lines.length && !onScreen && !asset) continue;
        const durationS = estimateSceneSeconds(lines, onScreen, clipSeconds(asset, asset ? assets?.get(asset.id) : undefined));
        if (total + durationS > MAX_SECONDS + 0.01) break; // the rest wouldn't fit in 60 s
        total += durationS;
        scenes.push({
            id: /^[a-z0-9_-]{1,20}$/i.test(String(s?.id || '')) ? String(s.id) : `s${i + 1}`,
            visual: visual || 'Simple cinematic background',
            shot: text(s?.shot, 40) || 'medium shot',
            onScreen,
            lines,
            durationS,
            locked: s?.locked === true,
            asset,
        });
    }
    // Scene ids must be unique (regeneration and locking address scenes by id).
    const seen = new Set<string>();
    for (const [i, s] of scenes.entries()) {
        if (seen.has(s.id)) s.id = `s${i + 1}_${i}`;
        seen.add(s.id);
    }
    return {
        kind,
        title: text(input?.title, 80) || (kind === 'drama' ? 'Untitled episode' : 'Untitled ad'),
        logline: text(input?.logline, 300),
        style: text(input?.style, 160) || (kind === 'drama' ? 'cinematic, moody lighting, shallow depth of field, photorealistic' : 'clean commercial photography, bright, high contrast'),
        characters,
        scenes,
        hooks: (Array.isArray(input?.hooks) ? input.hooks : []).map((h: unknown) => text(h, 140)).filter(Boolean).slice(0, 5),
        cliffhanger: text(input?.cliffhanger, 200),
        review: input?.review && typeof input.review === 'object' ? { score: Math.max(0, Math.min(100, Math.round(Number(input.review.score) || 0))), notes: (Array.isArray(input.review.notes) ? input.review.notes : []).map((n: unknown) => text(n, 200)).slice(0, 6), rewritten: input.review.rewritten === true } : null,
    };
}

/** The voice a line is spoken with. */
export function voiceFor(board: Board, speaker: string): string {
    return board.characters.find((c) => c.id === speaker)?.voice || NARRATOR_VOICE;
}

/** Name shown in captions for a speaker (none for the narrator). */
export function speakerName(board: Board, speaker: string): string {
    return board.characters.find((c) => c.id === speaker)?.name || '';
}
