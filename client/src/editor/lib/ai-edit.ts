/**
 * AI Edit: learn an editing style from a reference video, then edit footage in that style.
 * Server calls plus applying the returned edit plan to the timeline.
 */
import { apiClient } from '../../lib/api';
import { CANVAS_SIZES, DEFAULT_TEXT } from '../constants';
import { useMediaStore } from '../stores/media-store';
import { useProjectStore } from '../stores/project-store';
import { useTimelineStore } from '../stores/timeline-store';
import type { AspectRatio, ColorGrade, FrameMask, MediaElement, TextAnimation, TextElement, TransitionType } from '../types';
import { generateId } from './time';
import { colorFromLegacy } from './grade';
import { editorApi } from './editor-api';
import { layoutTransform } from './overlay-layouts';
import { sfxFile, type SfxKind } from './sfx-synth';

export interface StyleProfile {
    id: string;
    name: string;
    summary: string;
    thumbnail?: string | null;
    source?: { type: 'preset' | 'link' | 'upload' | 'template'; url?: string | null; title?: string | null; platform?: string | null };
    /** Edit templates: a named style learned from one or more references, with versions. */
    kind?: 'template';
    version?: number;
    parentId?: string | null;
    references?: TemplateReference[];
    format: { ratio: AspectRatio };
    pacing: { label: 'fast' | 'medium' | 'slow'; maxPauseSec: number; avgShotSec: number; cutsPerMinute?: number };
    zooms: { punchIns: boolean; perMinute: number; amount: number; slowZoom: boolean };
    color: { look: string; stats?: Record<string, number> | null; target?: ColorGrade | null };
    captions: {
        enabled: boolean;
        y: number;
        wordsPerCaption: number;
        uppercase: boolean;
        font: string;
        size: number;
        color: string;
        highlight: string | null;
        background: boolean;
        outline: boolean;
        animation: TextAnimation;
    };
    hook: { title: boolean; coldOpen: boolean };
    callouts: { enabled: boolean; perMinute: number };
    /** Cutaways to stock footage (share = part of the reference without the speaker on screen). */
    broll?: { enabled: boolean; perMinute: number; clipSec: number; share?: number };
    /** Sound effects on hooks, callouts and cuts (estimated from the reference's cutting pace). */
    sfx?: { enabled: boolean; perMinute: number; volume: number; estimated?: boolean };
    /** Transitions instead of hard cuts at jumps: how often, how long, and which ({type: share}). */
    transitions?: { enabled: boolean; perMinute: number; durationSec: number; mix: Partial<Record<TransitionType, number>>; share?: number };
    /** split: two people stacked; fit: the whole shot over a blur; track: follow the face; auto: split when two people are on screen. */
    layout?: { mode: LayoutMode; /** Seconds a new speaker talks before the frame moves to them. */ switchSec?: number | null };
    /** Built-in presets: "podcast" groups the podcast and interview templates. */
    category?: string;
    measured?: Record<string, number | null> | null;
}

export interface TemplateReference {
    id: string;
    source: { type: 'link' | 'upload' | string; title?: string | null; url?: string | null; platform?: string | null };
    thumbnail?: string | null;
    addedAt?: string;
}

/** Where a learned reference goes: a new template with this name, or an existing template. */
export type LearnTarget = { name?: string; templateId?: string };

export type LayoutMode = 'auto' | 'track' | 'split' | 'fit';

export interface EditOptions {
    ratio: 'auto' | AspectRatio;
    mode: 'full' | 'highlights';
    targetSeconds: 30 | 60 | 90;
    focus: string;
    /** Spoken language for transcription: 'auto' detects it from the first 30 s. */
    language: string;
    captions: boolean;
    hook: boolean;
    zooms: boolean;
    callouts: boolean;
    colorMatch: boolean;
    removeSilence: boolean;
    removeFillers: boolean;
    removeRetakes: boolean;
    broll: boolean;
    sfx: boolean;
    transitions: boolean;
    layout: 'style' | LayoutMode;
}

/** Languages the transcriber is told to expect (Whisper codes; the server accepts the same list). */
export const SPOKEN_LANGUAGES: { code: string; label: string }[] = [
    { code: 'auto', label: 'Detect automatically' },
    { code: 'en', label: 'English' },
    { code: 'af', label: 'Afrikaans' },
    { code: 'fr', label: 'French' },
    { code: 'pt', label: 'Portuguese' },
    { code: 'es', label: 'Spanish' },
    { code: 'de', label: 'German' },
    { code: 'nl', label: 'Dutch' },
    { code: 'it', label: 'Italian' },
    { code: 'sw', label: 'Swahili' },
    { code: 'sn', label: 'Shona' },
    { code: 'yo', label: 'Yoruba' },
    { code: 'ha', label: 'Hausa' },
    { code: 'ar', label: 'Arabic' },
    { code: 'hi', label: 'Hindi' },
    { code: 'zh', label: 'Chinese' },
];
const LANGUAGE_KEY = 'ke-aiedit-language';
/** The language picked last time on this device, so it does not have to be chosen every edit. */
export function rememberedLanguage(): string {
    try {
        const saved = localStorage.getItem(LANGUAGE_KEY) || 'auto';
        return SPOKEN_LANGUAGES.some((l) => l.code === saved) ? saved : 'auto';
    } catch {
        return 'auto';
    }
}
export function rememberLanguage(code: string) {
    try {
        localStorage.setItem(LANGUAGE_KEY, code);
    } catch {
        /* private mode */
    }
}

export const DEFAULT_EDIT_OPTIONS: EditOptions = {
    language: 'auto',
    ratio: 'auto',
    mode: 'full',
    targetSeconds: 60,
    focus: '',
    captions: true,
    hook: true,
    zooms: true,
    callouts: true,
    colorMatch: true,
    removeSilence: true,
    removeFillers: true,
    removeRetakes: true,
    broll: true,
    sfx: true,
    transitions: true,
    layout: 'style',
};

interface PlanText {
    content: string;
    start: number;
    end: number;
    role: 'hook' | 'callout';
    fontSize: number;
    fontFamily: string;
    color: string;
    backgroundColor: string;
    strokeColor: string;
    strokeWidth: number;
    y: number;
    animation: TextAnimation;
}

export interface EditPlan {
    ratio: AspectRatio;
    sourceDuration: number;
    duration: number;
    pieces: {
        srcStart: number;
        srcEnd: number;
        outStart: number;
        label: string;
        transform: { scale: number; x: number; y: number; animation: 'none' | 'zoom-in' | 'zoom-out'; animationAmount: number };
        transitionIn?: { type: TransitionType; duration: number };
        /** split: `overlay` frames the second person in the masked lower half; fit: `overlay` is the whole shot over the blurred piece. */
        layout?: { mode: 'split' | 'fit'; overlay: { scale: number; x: number; y: number }; mask: FrameMask | null; blur?: number };
        /** Vlog: which clip (index into the footage list) this piece is cut from, and that clip's grade. */
        source?: number;
        grade?: ColorGrade | null;
    }[];
    /** Vlog: each clip's length, and the output times where clip 2, 3, … begin. */
    sources?: number[];
    clipStarts?: number[];
    captions: {
        style: Partial<TextElement> & { y: number };
        highlightColor: string | null;
        items: { text: string; start: number; end: number; highlight: boolean }[];
    };
    titles: PlanText[];
    grade: ColorGrade | null;
    highlight: { start: number; end: number; title: string } | null;
    /** Stock cutaways (output seconds), each with the clip or photo found for it. */
    broll?: { start: number; end: number; query: string; asset?: BrollAsset }[];
    sfx?: { volume: number; cues: { at: number; kind: SfxKind; why: string }[] };
    /** Repeated takes and false starts that were cut (source seconds). */
    retakes?: { start: number; end: number; reason: string; text: string }[];
    notes?: string[];
    summary: {
        cuts: number;
        removedSec: number;
        punchIns: number;
        captions: number;
        callouts: number;
        hookTitle: string | null;
        coldOpenSec: number;
        speakers: number;
        graded: boolean;
        retakes?: number;
        retakeSec?: number;
        broll?: number;
        sfx?: number;
        transitions?: number;
        split?: number;
        fit?: number;
        clips?: number;
    };
}

export interface BrollAsset {
    kind: 'video' | 'image';
    source: string;
    id: string;
    fileUrl: string;
    thumb?: string | null;
    width?: number | null;
    height?: number | null;
    duration?: number | null;
    license?: string | null;
    attribution?: string | null;
}

/** How a vlog edit is finished on the timeline: transitions between clips and a music bed. */
export interface VlogFinish {
    /** 'auto' varies a gentle set; 'none' is a straight cut. */
    transition: 'auto' | 'none' | TransitionType;
    musicId: string | null;
    /** 0..1 */
    musicVolume: number;
    /** Put a short title ("Morning", "Evening") where the scene changes between clips. */
    sceneTitles: boolean;
    /** Each clip's scene in vlog order (from sequenceClips); set when the edit is applied. */
    chapters?: (string | null)[];
}

export const DEFAULT_VLOG_FINISH: VlogFinish = { transition: 'auto', musicId: null, musicVolume: 0.2, sceneTitles: false };

/**
 * Scene titles for a sequenced vlog: where the footage moves to a clip from a new part of the day,
 * a short title ("Morning", "Day 2 · Evening") near the top for 1.8 s, above the hook title.
 */
export function sceneTitleElements(plan: Pick<EditPlan, 'pieces' | 'ratio'>, finish: Pick<VlogFinish, 'sceneTitles' | 'chapters'>): TextElement[] {
    if (!finish.sceneTitles || !finish.chapters?.some(Boolean)) return [];
    const canvas = CANVAS_SIZES[plan.ratio];
    const out: TextElement[] = [];
    let previous: string | null | undefined;
    plan.pieces.forEach((p, i) => {
        const source = p.source ?? 0;
        if (i > 0 && source === (plan.pieces[i - 1].source ?? 0)) return;
        const scene = finish.chapters![source] ?? null;
        if (scene && scene !== previous) {
            out.push({
                ...DEFAULT_TEXT,
                id: generateId('scene'),
                name: `Scene: ${scene}`,
                content: scene.toUpperCase(),
                startTime: p.outStart,
                duration: 1.8,
                fontSize: Math.round(canvas.height * 0.03),
                fontFamily: 'Poppins',
                fontWeight: 'bold',
                color: '#ffffff',
                backgroundColor: 'rgba(15,15,18,0.72)',
                textAlign: 'center',
                x: 0,
                y: Math.round(canvas.height * -0.4),
                animation: 'pop',
            });
        }
        previous = scene;
    });
    return out;
}

/** Gentle transitions that suit vlogs; 'auto' cycles through them clip by clip. */
export const VLOG_TRANSITIONS: TransitionType[] = ['fade', 'slideleft', 'zoomin', 'wipeleft', 'dissolve', 'smoothleft'];
const VLOG_TRANSITION_S = 0.5;
export const MUSIC_TRACK_NAME = 'Vlog music';

export interface AiEditJob {
    id: string;
    type: 'style' | 'edit';
    status: 'processing' | 'completed' | 'failed';
    stage: string;
    progress: number;
    error?: string;
    errorCode?: string;
    styleId?: string;
    plan?: EditPlan;
}

export const aiEditApi = {
    async presets(): Promise<StyleProfile[]> {
        return (await apiClient('/ai-edit/presets')).presets;
    },
    async styles(): Promise<StyleProfile[]> {
        return (await apiClient('/ai-edit/styles')).styles;
    },
    async analyzeLink(url: string, target: LearnTarget = {}): Promise<string> {
        return (await apiClient('/ai-edit/styles/analyze', { method: 'POST', body: { url, ...target } })).jobId;
    },
    async analyzeFile(file: File, target: LearnTarget = {}): Promise<string> {
        const form = new FormData();
        // Fields before the file, so they are parsed with it.
        if (target.name) form.append('name', target.name);
        if (target.templateId) form.append('templateId', target.templateId);
        form.append('video', file, file.name);
        return (await apiClient('/ai-edit/styles/analyze', { method: 'POST', body: form })).jobId;
    },
    async newVersion(id: string, name?: string): Promise<StyleProfile> {
        return (await apiClient(`/ai-edit/styles/${encodeURIComponent(id)}/versions`, { method: 'POST', body: name ? { name } : {} })).style;
    },
    async removeReference(id: string, refId: string): Promise<StyleProfile> {
        return (await apiClient(`/ai-edit/styles/${encodeURIComponent(id)}/references/${encodeURIComponent(refId)}`, { method: 'DELETE' })).style;
    },
    async updateStyle(id: string, patch: Partial<StyleProfile>): Promise<StyleProfile> {
        return (await apiClient(`/ai-edit/styles/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch })).style;
    },
    async deleteStyle(id: string): Promise<void> {
        await apiClient(`/ai-edit/styles/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },
    async startEdit(body: { sourceUploadId?: string; sourceUploadIds?: string[]; styleId?: string; presetId?: string; options: EditOptions }): Promise<string> {
        return (await apiClient('/ai-edit/edits', { method: 'POST', body })).jobId;
    },
    async job(id: string): Promise<AiEditJob> {
        return (await apiClient(`/ai-edit/jobs/${encodeURIComponent(id)}`)).job;
    },
    /** Your finished edits from the last day (newest first), to recover one after a crash. */
    async recentEdits(): Promise<{ id: string; styleName: string; createdAt: string; clips: number }[]> {
        return (await apiClient('/ai-edit/jobs')).jobs || [];
    },
};

/** Polls a job until it completes or fails. */
export async function waitForJob(id: string, onUpdate: (job: AiEditJob) => void, signal: AbortSignal): Promise<AiEditJob> {
    for (;;) {
        if (signal.aborted) throw new Error('Cancelled');
        const job = await aiEditApi.job(id);
        onUpdate(job);
        if (job.status === 'failed') throw Object.assign(new Error(job.error || 'AI Edit failed.'), { code: job.errorCode });
        if (job.status === 'completed') return job;
        await new Promise((r) => setTimeout(r, 2500));
    }
}

/**
 * Puts the edit on the timeline: footage pieces on the main track (cuts, punch-ins, framing,
 * grade), captions on a Captions track and the hook and callouts on an "AI titles" track.
 * B-roll goes on an "AI B-roll" track above the footage and sound effects on an "AI sound effects"
 * track. One undo step; everything stays editable in the manual editor.
 * Returns notes about anything that could not be added (for example a stock clip that failed).
 */
/**
 * Puts an edit plan on the timeline in one undo step and returns notes for the user (B-roll or
 * sound effects that could not be added).
 * @param mediaIds the footage: one clip, or a vlog's clips in the order they were sent
 * @param finish   vlog only: transitions where a clip starts, and a music bed
 */
export async function applyEditPlan(plan: EditPlan, mediaIds: string | string[], finish: VlogFinish = DEFAULT_VLOG_FINISH): Promise<string[]> {
    const ids = Array.isArray(mediaIds) ? mediaIds : [mediaIds];
    const missing = () => ids.some((id) => !useMediaStore.getState().getItem(id));
    if (missing()) throw new Error('Some of the footage is no longer in this project. Add it again.');
    const projectKey = useProjectStore.getState().projectKey;
    const notes: string[] = [];
    const broll = projectKey ? await brollElements(plan, projectKey, notes) : [];
    const sfx = projectKey ? await sfxElements(plan, projectKey, notes) : [];
    // The downloads above take a moment: check the footage is still here before touching the timeline.
    if (missing()) throw new Error('Some of the footage is no longer in this project. Add it again.');
    const items = ids.map((id) => useMediaStore.getState().getItem(id));
    useProjectStore.getState().setRatio(plan.ratio);

    const clipStarts = new Set(plan.clipStarts || []);
    let joins = 0;
    const main: MediaElement[] = plan.pieces.map((p, i) => {
        const source = Math.min(ids.length - 1, Math.max(0, p.source ?? 0));
        const duration = items[source]!.duration || plan.sources?.[source] || plan.sourceDuration;
        const grade = p.grade !== undefined ? p.grade : plan.grade;
        // Where the next clip of a vlog starts: the vlog's transition. Inside a clip: the planner's
        // own transition for that cut (from the template), if any.
        const startsClip = i > 0 && source !== (plan.pieces[i - 1].source ?? 0) && clipStarts.has(p.outStart);
        let transitionIn: MediaElement['transitionIn'] = p.transitionIn ? { type: p.transitionIn.type, duration: p.transitionIn.duration } : null;
        if (startsClip) {
            transitionIn = null;
            if (finish.transition !== 'none') {
                // Auto picks by what the join means: a dip to black when the scene changes (morning to
                // afternoon, a new day), a soft dissolve between clips of the same scene. Slides and
                // wipes are only used when chosen by hand.
                const before = finish.chapters?.[plan.pieces[i - 1].source ?? 0] ?? null;
                const now = finish.chapters?.[source] ?? null;
                const newScene = !!now && !!before && now !== before;
                const type: TransitionType = finish.transition === 'auto' ? (newScene ? 'fadeblack' : joins % 2 ? 'dissolve' : 'fade') : finish.transition;
                transitionIn = { type, duration: newScene && finish.transition === 'auto' ? 0.8 : VLOG_TRANSITION_S };
            }
            joins += 1;
        }
        return {
            id: generateId('clip'),
            type: 'media',
            mediaId: ids[source],
            name: p.label,
            duration,
            startTime: p.outStart,
            trimStart: Math.max(0, p.srcStart),
            trimEnd: Math.max(0, duration - p.srcEnd),
            muted: false,
            volume: 1,
            speed: 1,
            filter: 'none',
            // The quick grade becomes Lumetri settings: exact GPU preview, editable in Colour.
            color: grade ? colorFromLegacy(grade) : null,
            transform: { scale: p.transform.scale, x: p.transform.x, y: p.transform.y, rotation: 0, flipH: false, flipV: false, animation: p.transform.animation, animationAmount: p.transform.animationAmount },
            transitionIn,
            // Fit layout: this piece is the blurred backdrop behind the whole shot.
            ...(p.layout?.mode === 'fit' ? { effects: [{ type: 'blur' as const, amount: p.layout.blur ?? 0.7, enabled: true }] } : {}),
        };
    });

    // Split screens and fit layouts: a second copy of the piece on an overlay track, muted (the
    // main track carries the sound); split copies show only in the lower half.
    const layout: MediaElement[] = plan.pieces
        .map((p, i) => ({ p, base: main[i] }))
        .filter(({ p }) => p.layout)
        .map(({ p, base }) => ({
            ...base,
            id: generateId('lay'),
            name: p.layout!.mode === 'split' ? `${p.label} · second speaker` : `${p.label} · full shot`,
            muted: true,
            volume: 0,
            effects: undefined,
            transitionIn: undefined,
            transform: { scale: p.layout!.overlay.scale, x: p.layout!.overlay.x, y: p.layout!.overlay.y, rotation: 0, flipH: false, flipV: false, animation: 'none', animationAmount: 0.2 },
            mask: p.layout!.mask,
        }));

    const { y: captionY, ...captionStyle } = plan.captions.style;
    const captions: TextElement[] = plan.captions.items.map((c) => ({
        ...DEFAULT_TEXT,
        ...captionStyle,
        id: generateId('cap'),
        name: c.text.slice(0, 24),
        content: c.text,
        startTime: c.start,
        duration: Math.max(0.2, c.end - c.start),
        x: 0,
        y: captionY,
        color: c.highlight && plan.captions.highlightColor ? plan.captions.highlightColor : (captionStyle.color as string) || '#ffffff',
        isCaption: true,
    }));

    const titles: TextElement[] = plan.titles.map((t) => ({
        ...DEFAULT_TEXT,
        id: generateId('ttl'),
        name: t.role === 'hook' ? 'Hook title' : `Callout: ${t.content.slice(0, 16)}`,
        content: t.content,
        startTime: t.start,
        duration: Math.max(0.3, t.end - t.start),
        fontSize: t.fontSize,
        fontFamily: t.fontFamily,
        fontWeight: 'bold',
        color: t.color,
        backgroundColor: t.backgroundColor,
        strokeColor: t.strokeColor,
        strokeWidth: t.strokeWidth,
        textAlign: 'center',
        x: 0,
        y: t.y,
        animation: t.animation,
    }));

    titles.push(...sceneTitleElements(plan, finish));

    useTimelineStore.getState().applyGeneratedEdit(
        main,
        [
            { name: 'AI titles', elements: titles },
            { name: 'Captions', elements: captions },
        ],
        [
            { name: 'AI B-roll', type: 'media', elements: broll },
            { name: 'AI layout', type: 'media', elements: layout },
            { name: 'AI sound effects', type: 'audio', elements: sfx },
            { name: MUSIC_TRACK_NAME, type: 'audio', elements: musicBed(finish, plan.duration) },
        ]
    );
    return notes;
}

const blankTransform = { scale: 1, x: 0, y: 0, rotation: 0, flipH: false, flipV: false, animation: 'none' as const, animationAmount: 0 };

/** Downloads each B-roll clip or photo into the project and places it full-frame and muted at its moment. */
async function brollElements(plan: EditPlan, projectKey: string, notes: string[]): Promise<MediaElement[]> {
    const cues = (plan.broll || []).filter((c) => c.asset?.fileUrl);
    if (!cues.length) return [];
    const canvas = CANVAS_SIZES[plan.ratio] || CANVAS_SIZES['9:16'];
    const downloaded = new Map<string, string | null>();
    const out: MediaElement[] = [];
    let failed = 0;
    for (const cue of cues) {
        const asset = cue.asset!;
        if (!downloaded.has(asset.fileUrl)) {
            try {
                const blob = await editorApi.downloadAsset(asset.fileUrl);
                const ext = asset.kind === 'video' ? 'mp4' : blob.type.includes('png') ? 'png' : 'jpg';
                const type = blob.type && blob.type !== 'application/octet-stream' ? blob.type : asset.kind === 'video' ? 'video/mp4' : 'image/jpeg';
                const file = new File([blob], `broll-${cue.query.replace(/[^a-z0-9]+/gi, '-').slice(0, 30)}-${asset.id}.${ext}`, { type });
                const [added] = await useMediaStore.getState().addFiles([file], projectKey);
                downloaded.set(asset.fileUrl, added?.id || null);
            } catch {
                downloaded.set(asset.fileUrl, null);
            }
        }
        const id = downloaded.get(asset.fileUrl);
        const media = id ? useMediaStore.getState().getItem(id) : undefined;
        if (!media) {
            failed += 1;
            continue;
        }
        const want = Math.max(0.5, cue.end - cue.start);
        const isVideo = media.type === 'video';
        const sourceLength = isVideo ? media.duration || want : want;
        const length = Math.min(want, sourceLength);
        // Start a little into a stock clip: the first frames are often a slow fade-in.
        const offset = isVideo ? Math.min(Math.max(0, sourceLength - length), sourceLength * 0.15) : 0;
        const cover = layoutTransform('full', 'medium', { width: media.width || asset.width || undefined, height: media.height || asset.height || undefined }, canvas);
        out.push({
            id: generateId('clip'),
            type: 'media',
            mediaId: media.id,
            name: `B-roll: ${cue.query}`,
            duration: isVideo ? sourceLength : length,
            startTime: cue.start,
            trimStart: offset,
            trimEnd: isVideo ? Math.max(0, sourceLength - offset - length) : 0,
            muted: true,
            volume: 0,
            speed: 1,
            filter: 'none',
            transform: { ...blankTransform, scale: cover.scale, x: cover.x, y: cover.y, animation: isVideo ? 'none' : 'zoom-in', animationAmount: isVideo ? 0 : 0.08 },
        });
    }
    if (failed) notes.push(`${failed} B-roll clip${failed === 1 ? '' : 's'} could not be downloaded and ${failed === 1 ? 'was' : 'were'} left out.`);
    return out;
}

/**
 * One file per kind: Earshot's render from the video service when it's on, otherwise the
 * built-in synth (same timing: both put the peak where the planner expects it).
 */
async function sfxSource(kind: SfxKind): Promise<File> {
    try {
        const blob = await editorApi.soundEffect(kind);
        if (blob.size > 44) return new File([blob], `sfx-${kind}.wav`, { type: 'audio/wav' });
    } catch {
        // Engine off or unreachable: fall through to the synth.
    }
    return sfxFile(kind);
}

/** Generates each kind of sound effect once and places it at its cues. */
/** Relative loudness per kind: the hook hit leads, cut whooshes and callout pops sit under the voice. */
const SFX_GAIN: Record<SfxKind, number> = { impact: 1, riser: 0.8, whoosh: 0.7, pop: 0.6 };

async function sfxElements(plan: EditPlan, projectKey: string, notes: string[]): Promise<MediaElement[]> {
    const cues = plan.sfx?.cues || [];
    if (!cues.length) return [];
    const ids = new Map<SfxKind, string | null>();
    for (const kind of new Set(cues.map((c) => c.kind))) {
        try {
            const [added] = await useMediaStore.getState().addFiles([await sfxSource(kind)], projectKey);
            ids.set(kind, added?.id || null);
        } catch {
            ids.set(kind, null);
        }
    }
    const volume = Math.max(0.05, Math.min(1, plan.sfx?.volume ?? 0.5));
    const out: MediaElement[] = [];
    for (const cue of cues) {
        const id = ids.get(cue.kind);
        const media = id ? useMediaStore.getState().getItem(id) : undefined;
        if (!media) continue;
        out.push({
            id: generateId('sfx'),
            type: 'media',
            mediaId: media.id,
            name: `SFX: ${cue.kind}`,
            duration: media.duration || 0.5,
            startTime: Math.max(0, cue.at),
            trimStart: 0,
            trimEnd: 0,
            muted: false,
            volume: Math.round(volume * (SFX_GAIN[cue.kind] ?? 0.7) * 100) / 100,
            speed: 1,
            filter: 'none',
        });
    }
    if (out.length < cues.length) notes.push('Some sound effects could not be added.');
    return out;
}

/** The music under the whole vlog: cut to its length, or repeated back to back until it is covered. */
function musicBed(finish: VlogFinish, length: number): MediaElement[] {
    const item = finish.musicId ? useMediaStore.getState().getItem(finish.musicId) : null;
    if (!item || !item.duration || length <= 0) return [];
    const volume = Math.min(1, Math.max(0, finish.musicVolume));
    const out: MediaElement[] = [];
    for (let start = 0; start < length - 0.05 && out.length < 50; start += item.duration) {
        const used = Math.min(item.duration, length - start);
        out.push({
            id: generateId('clip'),
            type: 'media',
            mediaId: item.id,
            name: item.name,
            duration: item.duration,
            startTime: Math.round(start * 1000) / 1000,
            trimStart: 0,
            trimEnd: Math.max(0, item.duration - used),
            muted: false,
            volume,
            speed: 1,
            filter: 'none',
        });
    }
    return out;
}

export const formatDuration = (s: number) => {
    const total = Math.max(0, Math.round(s));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const sec = total % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
};
