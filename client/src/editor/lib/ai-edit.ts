/**
 * AI Edit: learn an editing style from a reference video, then edit footage in that style.
 * Server calls plus applying the returned edit plan to the timeline.
 */
import { apiClient } from '../../lib/api';
import { DEFAULT_TEXT } from '../constants';
import { useMediaStore } from '../stores/media-store';
import { useProjectStore } from '../stores/project-store';
import { useTimelineStore } from '../stores/timeline-store';
import type { AspectRatio, ColorGrade, MediaElement, TextAnimation, TextElement, TransitionType } from '../types';
import { generateId } from './time';
import { colorFromLegacy } from './grade';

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

export interface EditOptions {
    ratio: 'auto' | AspectRatio;
    mode: 'full' | 'highlights';
    targetSeconds: 30 | 60 | 90;
    focus: string;
    captions: boolean;
    hook: boolean;
    zooms: boolean;
    callouts: boolean;
    colorMatch: boolean;
    removeSilence: boolean;
    removeFillers: boolean;
}

export const DEFAULT_EDIT_OPTIONS: EditOptions = {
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
        clips?: number;
    };
}

/** How a vlog edit is finished on the timeline: transitions between clips and a music bed. */
export interface VlogFinish {
    /** 'auto' varies a gentle set; 'none' is a straight cut. */
    transition: 'auto' | 'none' | TransitionType;
    musicId: string | null;
    /** 0..1 */
    musicVolume: number;
}

export const DEFAULT_VLOG_FINISH: VlogFinish = { transition: 'auto', musicId: null, musicVolume: 0.2 };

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
 * One undo step; everything stays editable in the manual editor.
 */
/**
 * @param mediaIds the footage: one clip, or a vlog's clips in the order they were sent
 * @param finish   vlog only: transitions where a clip starts, and a music bed
 */
export function applyEditPlan(plan: EditPlan, mediaIds: string | string[], finish: VlogFinish = DEFAULT_VLOG_FINISH) {
    const ids = Array.isArray(mediaIds) ? mediaIds : [mediaIds];
    const media = useMediaStore.getState();
    const items = ids.map((id) => media.getItem(id));
    if (items.some((i) => !i)) throw new Error('Some of the footage is no longer in this project. Add it again.');
    useProjectStore.getState().setRatio(plan.ratio);

    const clipStarts = new Set(plan.clipStarts || []);
    let joins = 0;
    const main: MediaElement[] = plan.pieces.map((p, i) => {
        const source = Math.min(ids.length - 1, Math.max(0, p.source ?? 0));
        const duration = items[source]!.duration || plan.sources?.[source] || plan.sourceDuration;
        const grade = p.grade !== undefined ? p.grade : plan.grade;
        // A transition where the next clip of the vlog starts (not on cuts inside a clip).
        const startsClip = i > 0 && source !== (plan.pieces[i - 1].source ?? 0) && clipStarts.has(p.outStart);
        let transitionIn: MediaElement['transitionIn'] = null;
        if (startsClip && finish.transition !== 'none') {
            const type = finish.transition === 'auto' ? VLOG_TRANSITIONS[joins % VLOG_TRANSITIONS.length] : finish.transition;
            transitionIn = { type, duration: VLOG_TRANSITION_S };
        }
        if (startsClip) joins += 1;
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
        };
    });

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

    useTimelineStore.getState().applyGeneratedEdit(
        main,
        [
            { name: 'AI titles', elements: titles },
            { name: 'Captions', elements: captions },
        ],
        { name: MUSIC_TRACK_NAME, elements: musicBed(finish, plan.duration) }
    );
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
