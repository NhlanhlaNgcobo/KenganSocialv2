/**
 * AI Edit enhancements on top of the basic cut (planner.js):
 *
 *  findRetakes()  rough cut: repeated takes, restarts and false starts are removed, keeping the
 *                 last attempt (the method of matt-j-penny/rough-cut, reimplemented: that repo has
 *                 no licence, so none of its text or code is used).
 *  brollCues()    where stock B-roll cutaways go, and what to search for.
 *  sfxCues()      where sound effects go: a hit on the hook, whooshes on punch-ins and B-roll,
 *                 pops on callouts, at the template's density.
 *
 * Everything is in seconds and deterministic; the AI only suggests B-roll search words.
 */

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const r2 = (v) => Math.round(v * 100) / 100;

const tokens = (text) =>
    String(text || '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}' ]+/gu, ' ')
        .split(/\s+/)
        .filter(Boolean);

function lcs(a, b) {
    const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
    for (let i = 1; i <= a.length; i += 1) for (let j = 1; j <= b.length; j += 1) dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
    return dp[a.length][b.length];
}

const commonPrefix = (a, b) => {
    let n = 0;
    while (n < a.length && n < b.length && a[n] === b[n]) n += 1;
    return n;
};

/**
 * Sentences that are abandoned or redone. A sentence goes when the next one (within a few seconds)
 * restarts it (same opening words, mostly the same words) or repeats it, or when it is a short
 * fragment the next sentence starts over. The last attempt always stays.
 * @param {Array<{text,start,end}>} sentences  buildSentences() output (source seconds)
 * @returns {Array<{start,end,reason,text}>} source ranges to remove
 */
export function findRetakes(sentences, { maxGap = 6 } = {}) {
    const removed = [];
    for (let i = 0; i < sentences.length - 1; i += 1) {
        const a = sentences[i];
        const b = sentences[i + 1];
        if (b.start - a.end > maxGap) continue;
        const ta = tokens(a.text);
        const tb = tokens(b.text);
        if (ta.length < 2 || tb.length < 2) continue;
        const prefix = commonPrefix(ta, tb);
        const overlap = lcs(ta, tb.slice(0, ta.length + 4)) / ta.length;
        const finished = /[.!?…]["')\]]?$/.test(a.text.trim());
        let reason = null;
        if (prefix >= Math.min(3, ta.length) && overlap >= 0.6) reason = 'retake';
        else if (ta.length >= 4 && overlap >= 0.85) reason = 'repeated';
        else if (ta.length <= 6 && !finished && prefix >= 2) reason = 'false start';
        if (!reason) continue;
        // The gap after the abandoned attempt goes with it; the next take starts clean.
        removed.push({ start: r2(Math.max(0, a.start - 0.05)), end: r2(Math.max(a.end, b.start - 0.08)), reason, text: a.text.slice(0, 160) });
    }
    return removed;
}

/** Segments with the given ranges taken out (both in source seconds). */
export function subtractRanges(segments, ranges, minLength = 0.3) {
    let out = segments.map((s) => ({ ...s }));
    for (const r of ranges) {
        const next = [];
        for (const s of out) {
            if (r.end <= s.start || r.start >= s.end) next.push(s);
            else {
                if (r.start - s.start >= minLength) next.push({ ...s, end: r.start });
                if (s.end - r.end >= minLength) next.push({ ...s, start: r.end });
            }
        }
        out = next;
    }
    return out;
}

const STOP = new Set(
    'about above after again against also always because been before being below between both but could does doing down during each even every from further have having here into itself just like more most much myself never only other ought ourselves over really same should some such than that their theirs them themselves then there these they thing things think this those through under until very want what when where which while whom with would your yours yourself going gonna kind actually basically literally people something someone everything anything know right okay yeah well'.split(
        ' '
    )
);

/** Without the AI: the two most specific words of a sentence (longest non-filler words). */
export function fallbackQuery(text) {
    const words = tokens(text).filter((w) => w.length >= 5 && !STOP.has(w) && !/^\d+$/.test(w));
    const ranked = [...new Set(words)].sort((a, b) => b.length - a.length).slice(0, 2);
    return ranked.join(' ');
}

/**
 * B-roll cutaways on the output timeline.
 * @param {object} input
 * @param {Array<{text,start,end}>} input.sentences   source sentences (kept ones)
 * @param {(t:number)=>number|null} input.toOut       source time → output time
 * @param {number} input.outDuration
 * @param {number} input.perMinute                    template density
 * @param {number} [input.clipSec]                    length of each cutaway
 * @param {Array<{time:number, query:string}>} [input.suggested]  AI suggestions (source time)
 * @param {Array<{start,end}>} [input.avoid]          output ranges to keep clear (hook, callouts)
 */
export function brollCues({ sentences, toOut, outDuration, perMinute, clipSec = 3, suggested = [], avoid = [] }) {
    if (!perMinute || outDuration < 12) return [];
    const want = Math.max(1, Math.min(20, Math.round((outDuration / 60) * perMinute)));
    const spacing = Math.max(clipSec + 2, (outDuration / want) * 0.6);
    const length = clamp(clipSec, 1.5, 6);
    const candidates = [];
    for (const s of suggested) {
        const at = toOut(Number(s.time));
        const query = String(s.query || '').replace(/\s+/g, ' ').trim().slice(0, 60);
        if (at != null && query) candidates.push({ at, query, ai: true });
    }
    for (const s of sentences) {
        const at = toOut(s.start);
        const query = fallbackQuery(s.text);
        if (at != null && query) candidates.push({ at, query, ai: false });
    }
    candidates.sort((a, b) => Number(b.ai) - Number(a.ai) || a.at - b.at);
    const cues = [];
    for (const c of candidates) {
        if (cues.length >= want) break;
        const start = r2(c.at + 0.15);
        const end = r2(Math.min(outDuration - 1.5, start + length));
        if (start < 3.5 || end - start < 1.5) continue;
        if (cues.some((q) => Math.abs(q.start - start) < spacing)) continue;
        if (avoid.some((r) => start < r.end && end > r.start)) continue;
        cues.push({ start, end, query: c.query });
    }
    return cues.sort((a, b) => a.start - b.start);
}

/** Sound-effect kinds the editor can generate (client/src/editor/lib/sfx-synth.ts). */
export const SFX_KINDS = ['impact', 'whoosh', 'pop', 'riser'];

/**
 * Sound effects on the output timeline, at most `perMinute` (plus the hook hit), never closer than
 * `minGap` seconds. Every sound sits on something you can see:
 *   - a hit under the hook title,
 *   - a whoosh centred on each whip pan / flash / slide (motion transitions), first so a moving cut is
 *     never left silent while a quieter one gets a sound,
 *   - a pop as a callout word appears,
 *   - a whoosh into B-roll.
 * Soft cuts (fades, dissolves, dips) and plain punch-in zooms stay silent: a whoosh over a slow
 * dissolve or an ordinary zoom is what made sounds feel random.
 * `punchIns` is kept for older callers: those times are treated as motion transitions.
 */
export function sfxCues({ outDuration, hook = false, callouts = [], broll = [], transitions = [], punchIns = [], perMinute = 6, minGap = 1.4 }) {
    if (!perMinute) return [];
    const budget = Math.max(1, Math.round((outDuration / 60) * perMinute));
    const moving = [...transitions.filter((t) => MOTION_TRANSITIONS.has(t.type)).map((t) => t.at), ...punchIns];
    const wanted = [
        ...(hook ? [{ at: 0.05, kind: 'impact', why: 'hook' }] : []),
        ...moving.map((at) => ({ at: Math.max(0, at - WHOOSH_PEAK), kind: 'whoosh', why: 'transition' })),
        ...callouts.map((at) => ({ at: Math.max(0, at - 0.05), kind: 'pop', why: 'callout' })),
        ...broll.map((b) => ({ at: Math.max(0, b.start - WHOOSH_PEAK), kind: 'whoosh', why: 'b-roll' })),
    ];
    const cues = [];
    for (const c of wanted) {
        if (cues.length >= budget + (hook ? 1 : 0)) break;
        if (c.at > outDuration - 0.3) continue;
        if (cues.some((q) => Math.abs(q.at - c.at) < minGap)) continue;
        cues.push({ at: r2(c.at), kind: c.kind, why: c.why });
    }
    return cues.sort((a, b) => a.at - b.at);
}

/** Seconds from the start of a whoosh to its loudest point, so the peak lands on the cut. */
const WHOOSH_PEAK = 0.27;

/** Transitions that read as a hard cut with motion, fine on a jump cut inside one talk. */
const FAST_TRANSITIONS = new Set(['ks-whip-carry', 'flash']);
/** Transitions with visible movement: these get a whoosh. */
export const MOTION_TRANSITIONS = new Set(['ks-whip-carry', 'flash', 'slideleft', 'slideright', 'slideup', 'slidedown', 'smoothleft', 'wipeleft', 'wiperight', 'ks-crash-reveal', 'ks-spin-catch', 'ks-elastic-pull', 'ks-tear-through', 'zoomin']);
/** Dips to black or white say "time has passed": only on big jumps. */
const DIP_TRANSITIONS = new Set(['fadeblack', 'fadewhite']);
/** Seconds of footage removed that count as a new moment (not just a trimmed pause). */
const BIG_JUMP = 8;

/**
 * Which cuts get a transition, of what type, at the template's density.
 * Only cuts where the footage jumps qualify: never between pieces of one continuous take (punch-ins,
 * re-framing), never into or out of a split-screen or fit layout (its overlay would cut hard while
 * the picture below dissolved), and never under B-roll.
 * The type fits the cut, from the template's own mix:
 *   - a short jump (under 1 s removed, same moment): only fast types (whip, flash) — a slow dissolve
 *     there looks like a mistake;
 *   - a big jump (8 s or more, or a different clip): the softest type in the mix; dips to black/white
 *     only here;
 *   - in between: whatever is furthest behind its share of the mix.
 * @param {Array<{srcStart,srcEnd,outStart,layout?,source?}>} pieces  the final main-track pieces
 * @returns {Array<{index:number,type:string,duration:number}>}  piece index that gets `transitionIn`
 */
export function planTransitions(pieces, { outDuration, perMinute, durationSec = 0.4, mix = { fade: 1 }, avoid = [] }) {
    if (!perMinute || pieces.length < 2) return [];
    const want = Math.max(1, Math.min(30, Math.round((outDuration / 60) * perMinute)));
    const spacing = Math.max(3, (outDuration / want) * 0.5);
    const length = (p) => p.srcEnd - p.srcStart;
    const candidates = [];
    for (let i = 1; i < pieces.length; i += 1) {
        const a = pieces[i - 1];
        const b = pieces[i];
        const otherClip = (a.source ?? 0) !== (b.source ?? 0);
        const gap = otherClip ? Infinity : b.srcStart - a.srcEnd;
        if (Math.abs(gap) < 0.25) continue; // the same take carries on
        if (a.layout || b.layout) continue;
        const at = b.outStart;
        if (at < 1 || at > outDuration - 1) continue;
        if (avoid.some((r) => at > r.start - 0.5 && at < r.end + 0.5)) continue;
        const room = Math.min(length(a), length(b)) * 0.4;
        if (room < 0.2) continue;
        candidates.push({ index: i, at, gap: Math.abs(gap), room });
    }
    const types = Object.entries(mix)
        .filter(([, v]) => v > 0)
        .sort((x, y) => y[1] - x[1]);
    if (!types.length) return [];
    const used = Object.fromEntries(types.map(([t]) => [t, 0]));
    const fits = (t, gap) => (gap < 1 ? FAST_TRANSITIONS.has(t) : DIP_TRANSITIONS.has(t) ? gap >= BIG_JUMP : true);
    const nextType = (gap) => {
        const allowed = types.filter(([t]) => fits(t, gap));
        if (!allowed.length) return null;
        if (gap >= BIG_JUMP) {
            // A new moment: the calmest type the template uses (dip, then dissolve-like, then anything).
            const calm = allowed.find(([t]) => DIP_TRANSITIONS.has(t)) || allowed.find(([t]) => !MOTION_TRANSITIONS.has(t));
            if (calm) return calm[0];
        }
        // Otherwise the type furthest behind its share.
        const total = Object.values(used).reduce((a, b) => a + b, 0) + 1;
        return [...allowed].sort((x, y) => used[x[0]] / total - x[1] - (used[y[0]] / total - y[1]))[0][0];
    };
    const picked = [];
    candidates.sort((x, y) => y.gap - x.gap || x.at - y.at);
    for (const c of candidates) {
        if (picked.length >= want) break;
        if (picked.some((p) => Math.abs(p.at - c.at) < spacing)) continue;
        const type = nextType(c.gap);
        if (!type) continue;
        used[type] += 1;
        const fast = FAST_TRANSITIONS.has(type);
        const duration = r2(clamp(Math.min(fast ? Math.min(durationSec, 0.35) : durationSec, c.room), 0.2, 1.2));
        picked.push({ index: c.index, at: c.at, type, duration });
    }
    return picked.sort((x, y) => x.index - y.index).map(({ index, type, duration }) => ({ index, type, duration }));
}
