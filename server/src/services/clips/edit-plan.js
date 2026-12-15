import { CLIP_LENGTHS } from './find-clips.js';
import { textBetween } from './transcript.js';

/**
 * Edit plan: the clips a project proposes to cut, shown to the user before anything is rendered.
 *
 * buildEditPlan()  found moments → a plan the user can review (cut, opening text, title, caption,
 *                  framing, transcript around each cut so trims can be judged).
 * applyApproval()  the user's decisions → the clips to render and the render settings. Everything
 *                  is checked against the stored plan: only planned clips, cuts inside the video,
 *                  bounded lengths and text, known layouts and caption styles.
 */

// Transcript kept either side of each proposed cut, so a trim can be judged without the whole transcript.
export const CONTEXT_PAD_S = 20;
export const MIN_CLIP_S = 3;
export const MAX_CLIP_S = 180;

const round = (n) => Math.round(n * 100) / 100;
const clean = (v, max) =>
    typeof v === 'string'
        ? v
              .replace(/[\u0000-\u001f\u007f]+/g, ' ')
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, max)
        : '';

export class PlanError extends Error {
    constructor(message) {
        super(message);
        this.code = 'BAD_PLAN';
    }
}

/** Longest cut the user may approve for this project's length preset. */
export function maxApprovedLength(lengthId) {
    const preset = CLIP_LENGTHS[lengthId] || CLIP_LENGTHS.short;
    return Math.min(MAX_CLIP_S, Math.round(preset.max * 1.5));
}

/**
 * @param {Array} found      clips from findClips (id, rank, start, end, title, hook, caption, why, scores…)
 * @param {Array} words      normalizeWords output (seconds)
 * @param {object} request   normalizeClipRequest output
 * @param {number} duration  source length in seconds
 * @param {Map<string,string>} [frames]  clip id → still of the opening frame (data URL)
 */
export function buildEditPlan(found, words, request, duration, frames = new Map()) {
    return {
        version: 1,
        duration: round(duration),
        maxLength: maxApprovedLength(request.length),
        settings: {
            layout: request.layout,
            captionStyle: request.captionStyle,
            hookTitle: request.hookTitle,
            progressBar: request.progressBar,
            brand: request.brand,
        },
        items: found.map((clip) => ({
            id: clip.id,
            rank: clip.rank,
            start: clip.start,
            end: clip.end,
            title: clip.title || '',
            hook: clip.hook || '',
            caption: clip.caption || '',
            why: clip.why || '',
            score: Number.isFinite(clip.score) ? clip.score : null,
            scores: clip.scores || null,
            scoreKind: clip.scoreKind || null,
            source: clip.source || null,
            layout: request.layout,
            frame: frames.get(clip.id) || null,
            // Words around the cut, compact: [text, start, end].
            context: words
                .filter((w) => w.end >= clip.start - CONTEXT_PAD_S && w.start <= clip.end + CONTEXT_PAD_S)
                .map((w) => [w.text, round(w.start), round(w.end)]),
        })),
    };
}

/**
 * @param {object} plan     the stored edit plan
 * @param {object} body     { clips: [{ id, keep, start, end, title, hook, caption, layout }], settings: {…} }
 * @param {object} options  { words, layouts, captionStyles } (layouts/captionStyles: objects keyed by id)
 * @returns {{ clips: Array, settings: object }} the clips to render, in plan order, renumbered
 */
export function applyApproval(plan, body, { words = [], layouts = {}, captionStyles = {} } = {}) {
    if (!plan || !Array.isArray(plan.items)) throw new PlanError('This project has no plan to approve.');
    const decisions = Array.isArray(body?.clips) ? body.clips : [];
    const byId = new Map();
    for (const d of decisions) {
        if (!d || typeof d.id !== 'string') continue;
        if (!plan.items.some((item) => item.id === d.id)) throw new PlanError('A clip in the approval is not in this plan.');
        byId.set(d.id, d);
    }

    const s = body?.settings || {};
    const settings = {
        layout: layouts[s.layout] ? s.layout : plan.settings.layout,
        captionStyle: captionStyles[s.captionStyle] ? s.captionStyle : plan.settings.captionStyle,
        hookTitle: typeof s.hookTitle === 'boolean' ? s.hookTitle : plan.settings.hookTitle,
        progressBar: typeof s.progressBar === 'boolean' ? s.progressBar : plan.settings.progressBar,
        brand: typeof s.brand === 'boolean' ? s.brand : plan.settings.brand,
    };

    const duration = plan.duration;
    const maxLength = plan.maxLength || MAX_CLIP_S;
    const clips = [];
    for (const item of plan.items) {
        const d = byId.get(item.id);
        // Clips not mentioned keep their planned cut; only an explicit keep: false drops one.
        if (d && d.keep === false) continue;
        // Only a real number changes a cut: null, '' or ' ' would otherwise become 0 and cut from the start.
        const given = (v) => typeof v === 'number' && Number.isFinite(v);
        const start = given(d?.start) ? Math.max(0, Math.min(duration, d.start)) : item.start;
        const end = given(d?.end) ? Math.max(0, Math.min(duration, d.end)) : item.end;
        const label = item.title || `clip ${item.rank}`;
        if (end - start < MIN_CLIP_S) throw new PlanError(`“${label}” must be at least ${MIN_CLIP_S} seconds long.`);
        if (end - start > maxLength + 0.01) throw new PlanError(`“${label}” can be at most ${maxLength} seconds long.`);
        const title = d && typeof d.title === 'string' ? clean(d.title, 70) : item.title;
        clips.push({
            id: item.id,
            plannedRank: item.rank,
            start: round(start),
            end: round(end),
            title: title || label,
            hook: d && typeof d.hook === 'string' ? clean(d.hook, 90) : item.hook,
            caption: d && typeof d.caption === 'string' ? clean(d.caption, 400) : item.caption,
            why: item.why,
            score: item.score,
            scores: item.scores,
            scoreKind: item.scoreKind,
            source: item.source,
            layout: layouts[d?.layout] ? d.layout : settings.layout,
            edited: Boolean(d && (round(start) !== item.start || round(end) !== item.end)),
            transcript: clean(textBetween(words, start, end), 2000),
        });
    }
    if (!clips.length) throw new PlanError('Keep at least one clip, or delete the project.');
    clips.sort((a, b) => a.plannedRank - b.plannedRank);
    return { clips: clips.map(({ plannedRank, ...clip }, i) => ({ ...clip, rank: i + 1 })), settings };
}
