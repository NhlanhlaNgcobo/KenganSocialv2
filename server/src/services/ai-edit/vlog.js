/**
 * Vlog auto-edit: several clips in, one edit out. Each clip is planned on its own (cuts, framing,
 * captions) by planEdit, then the plans are joined end to end here. Every piece remembers which clip
 * it came from (`source`), so the editor can put the right footage on the timeline and a transition
 * where one clip hands over to the next (`clipStarts`).
 */

// No limit on the number of clips: the plan's footage minutes (all clips together) are the limit.

const shift = (t, by) => Math.round((t + by) * 1000) / 1000;

/**
 * Per-clip edit options. Only the first clip opens the vlog (hook title, cold open); in highlights
 * mode the target length is shared across the clips by their length, so the whole vlog fits it.
 */
export function clipOptions(options, index, durations) {
    const total = durations.reduce((a, b) => a + b, 0) || 1;
    const out = { ...options, hook: index === 0 ? options.hook : false };
    // Each clip gets at least 8 s, shrinking toward 3 s when there are many clips, so a long vlog
    // still lands near the target length.
    const floor = Math.max(3, Math.min(8, Math.floor(options.targetSeconds / Math.max(1, durations.length))));
    if (options.mode === 'highlights') out.targetSeconds = Math.max(floor, Math.round((options.targetSeconds * (durations[index] || 0)) / total));
    return out;
}

/**
 * @param {object[]} plans one planEdit result per clip, in vlog order
 * @returns {object} one plan in the same shape, with `source` on every piece, per-piece `grade`,
 *   `sources` (each clip's length) and `clipStarts` (output times where clip 2, 3, … begin)
 */
export function combinePlans(plans) {
    if (!plans.length) throw new Error('No clips to join.');
    if (plans.length === 1) return { ...plans[0], pieces: plans[0].pieces.map((p) => ({ ...p, source: 0, grade: plans[0].grade || null })), sources: [plans[0].sourceDuration], clipStarts: [] };

    const pieces = [];
    const captions = [];
    const titles = [];
    const broll = [];
    const sfxCues = [];
    const retakes = [];
    const clipStarts = [];
    let offset = 0;
    plans.forEach((plan, source) => {
        if (source > 0 && plan.pieces.length) clipStarts.push(Math.round(offset * 1000) / 1000);
        for (const p of plan.pieces) pieces.push({ ...p, outStart: shift(p.outStart, offset), source, grade: plan.grade || null });
        for (const c of plan.captions?.items || []) captions.push({ ...c, start: shift(c.start, offset), end: shift(c.end, offset) });
        // The hook title opens the vlog only; callouts stay with their clip.
        for (const t of plan.titles || []) if (source === 0 || t.role !== 'hook') titles.push({ ...t, start: shift(t.start, offset), end: shift(t.end, offset) });
        // B-roll and sound effects are on each clip's output timeline; retakes stay in source time.
        for (const b of plan.broll || []) broll.push({ ...b, start: shift(b.start, offset), end: shift(b.end, offset) });
        for (const c of plan.sfx?.cues || []) sfxCues.push({ ...c, at: shift(c.at, offset) });
        for (const r of plan.retakes || []) retakes.push({ ...r, source });
        offset += plan.duration;
    });

    const first = plans[0];
    const sum = (key) => plans.reduce((n, p) => n + (Number(p.summary?.[key]) || 0), 0);
    return {
        ...first,
        duration: Math.round(offset * 1000) / 1000,
        sourceDuration: plans.reduce((n, p) => n + (p.sourceDuration || 0), 0),
        pieces,
        captions: { ...first.captions, items: captions },
        titles,
        // Each piece carries its own clip's grade; the top-level one is the opening clip's.
        grade: first.grade || null,
        highlight: first.highlight || null,
        broll,
        sfx: { volume: first.sfx?.volume ?? 0.5, cues: sfxCues },
        retakes,
        sources: plans.map((p) => p.sourceDuration),
        clipStarts,
        summary: {
            ...first.summary,
            cuts: sum('cuts') + clipStarts.length,
            removedSec: Math.round(sum('removedSec') * 10) / 10,
            punchIns: sum('punchIns'),
            captions: captions.length,
            callouts: titles.filter((t) => t.role !== 'hook').length,
            speakers: Math.max(...plans.map((p) => Number(p.summary?.speakers) || 0)),
            graded: plans.some((p) => p.summary?.graded),
            clips: plans.length,
            retakes: sum('retakes'),
            retakeSec: Math.round(sum('retakeSec') * 100) / 100,
            broll: broll.length,
            sfx: sfxCues.length,
            transitions: sum('transitions'),
            split: sum('split'),
            fit: sum('fit'),
        },
    };
}
