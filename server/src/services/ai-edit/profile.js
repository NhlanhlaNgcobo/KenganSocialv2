import { generateJson } from '../gemini-json.js';

/**
 * Editing-style profiles for AI Edit.
 *
 * A profile describes how videos are edited: format, pacing (how long pauses may run before a jump
 * cut), punch-in zooms, colour grade, caption look, hook and keyword callouts. It comes from a
 * built-in preset or is measured from a reference video (python-service style_analysis.py), then
 * named and described by the AI when available.
 */

export const RATIOS = ['9:16', '16:9', '1:1'];
export const CAPTION_FONTS = ['Anton', 'Bebas Neue', 'Poppins', 'Inter', 'Arial', 'Impact', 'Georgia'];

/** Built-in styles, usable without a reference. */
export const PRESETS = [
    {
        id: 'preset-podcast',
        name: 'Podcast, long-form YouTube',
        summary: 'Tight but natural cuts that keep the conversation flowing, punch-ins on whoever is speaking every 20 seconds or so, a cold open with the strongest quote, clean sentence-case captions on a dark bar and a natural grade.',
        source: { type: 'preset' },
        format: { ratio: '16:9' },
        pacing: { label: 'medium', maxPauseSec: 0.55, avgShotSec: 9 },
        zooms: { punchIns: true, perMinute: 3, amount: 0.18, slowZoom: false },
        color: { look: 'natural', target: { saturation: 1.05, contrast: 1.06, brightness: 0.01, temperature: 0.05 } },
        captions: { enabled: true, y: 0.86, wordsPerCaption: 6, uppercase: false, font: 'Poppins', size: 0.045, color: '#ffffff', highlight: '#facc15', background: true, outline: false, animation: 'fade' },
        hook: { title: true, coldOpen: true },
        callouts: { enabled: true, perMinute: 0.6 },
        broll: { enabled: true, perMinute: 1.5, clipSec: 3.5 },
        sfx: { enabled: true, perMinute: 2, volume: 0.4 },
        transitions: { enabled: false, perMinute: 0, durationSec: 0.4, mix: { fade: 1 } },
        layout: { mode: 'auto', switchSec: 1.2 },
        category: 'podcast',
    },
    // Podcast & interview templates. All of them follow whoever is talking (face track + mouth
    // activity); `layout.switchSec` is how long a new speaker must talk before the frame moves to them.
    {
        id: 'preset-podcast-shorts',
        name: 'Podcast clip: follow the speaker',
        summary: 'Vertical podcast clip that cuts to whoever is talking, full frame, with snappy jump cuts, a light punch-in now and then, three-word captions with a yellow active word and a hook title.',
        source: { type: 'preset' },
        format: { ratio: '9:16' },
        pacing: { label: 'medium', maxPauseSec: 0.3, avgShotSec: 4 },
        zooms: { punchIns: true, perMinute: 6, amount: 0.12, slowZoom: false },
        color: { look: 'natural', target: { saturation: 1.08, contrast: 1.08, brightness: 0.02, temperature: 0.05 } },
        captions: { enabled: true, y: 0.7, wordsPerCaption: 3, uppercase: true, font: 'Poppins', size: 0.046, color: '#ffffff', highlight: '#facc15', background: false, outline: true, animation: 'pop' },
        hook: { title: true, coldOpen: false },
        callouts: { enabled: true, perMinute: 1.5 },
        broll: { enabled: true, perMinute: 1, clipSec: 2.5 },
        sfx: { enabled: true, perMinute: 2, volume: 0.4 },
        transitions: { enabled: false, perMinute: 0, durationSec: 0.3, mix: { fade: 1 } },
        layout: { mode: 'track', switchSec: 0.9 },
        category: 'podcast',
    },
    {
        id: 'preset-podcast-split',
        name: 'Two-host split screen',
        summary: 'Both hosts on screen at once, stacked top and bottom in a vertical frame, each framed on their own face, with captions on the line between them. Falls back to following the speaker when only one person is in shot.',
        source: { type: 'preset' },
        format: { ratio: '9:16' },
        pacing: { label: 'medium', maxPauseSec: 0.35, avgShotSec: 5 },
        zooms: { punchIns: false, perMinute: 0, amount: 0.1, slowZoom: false },
        color: { look: 'natural', target: { saturation: 1.06, contrast: 1.07, brightness: 0.02, temperature: 0.05 } },
        captions: { enabled: true, y: 0.5, wordsPerCaption: 3, uppercase: true, font: 'Poppins', size: 0.044, color: '#ffffff', highlight: '#facc15', background: true, outline: false, animation: 'pop' },
        hook: { title: true, coldOpen: false },
        callouts: { enabled: false, perMinute: 0 },
        broll: { enabled: false, perMinute: 0, clipSec: 3 },
        sfx: { enabled: true, perMinute: 1, volume: 0.35 },
        transitions: { enabled: false, perMinute: 0, durationSec: 0.3, mix: { fade: 1 } },
        layout: { mode: 'split', switchSec: 1 },
        category: 'podcast',
    },
    {
        id: 'preset-outdoor-interview',
        name: 'Outdoor / street interview',
        summary: 'Quick back-and-forth between interviewer and guest: the frame jumps to whoever answers, dead air is cut hard, bold two-word captions, a whip now and then, warm punchy colour for daylight footage and a question hook on screen.',
        source: { type: 'preset' },
        format: { ratio: '9:16' },
        pacing: { label: 'fast', maxPauseSec: 0.22, avgShotSec: 2.8 },
        zooms: { punchIns: true, perMinute: 8, amount: 0.1, slowZoom: false },
        color: { look: 'warm', target: { saturation: 1.18, contrast: 1.1, brightness: 0.02, temperature: 0.18 } },
        captions: { enabled: true, y: 0.66, wordsPerCaption: 2, uppercase: true, font: 'Anton', size: 0.052, color: '#ffffff', highlight: '#facc15', background: false, outline: true, animation: 'pop' },
        hook: { title: true, coldOpen: false },
        callouts: { enabled: true, perMinute: 2 },
        broll: { enabled: false, perMinute: 0, clipSec: 2.5 },
        sfx: { enabled: true, perMinute: 4, volume: 0.45 },
        transitions: { enabled: true, perMinute: 1, durationSec: 0.25, mix: { 'ks-whip-carry': 1 } },
        layout: { mode: 'track', switchSec: 0.7 },
        category: 'podcast',
    },
    {
        id: 'preset-sitdown-interview',
        name: 'Sit-down interview (documentary)',
        summary: 'Calm documentary pacing: natural pauses kept, the camera settles on each speaker before moving, a gentle push-in on key answers, a cold open with the strongest quote, sentence-case captions on a dark bar and a soft filmic grade.',
        source: { type: 'preset' },
        format: { ratio: '16:9' },
        pacing: { label: 'slow', maxPauseSec: 0.65, avgShotSec: 9 },
        zooms: { punchIns: true, perMinute: 2, amount: 0.12, slowZoom: true },
        color: { look: 'contrasty', target: { saturation: 0.98, contrast: 1.12, brightness: -0.01, temperature: 0.06 } },
        captions: { enabled: true, y: 0.86, wordsPerCaption: 7, uppercase: false, font: 'Poppins', size: 0.04, color: '#ffffff', highlight: null, background: true, outline: false, animation: 'fade' },
        hook: { title: false, coldOpen: true },
        callouts: { enabled: false, perMinute: 0 },
        broll: { enabled: true, perMinute: 1.5, clipSec: 4 },
        sfx: { enabled: false, perMinute: 0, volume: 0.3 },
        transitions: { enabled: true, perMinute: 0.5, durationSec: 0.5, mix: { fade: 1 } },
        layout: { mode: 'track', switchSec: 1.6 },
        category: 'podcast',
    },
    {
        id: 'preset-panel',
        name: 'Panel or roundtable (3+ people)',
        summary: 'Vertical cut of a group conversation: the frame finds whoever is talking among three or more people and holds on them, light jump cuts, three-word captions and a hook title.',
        source: { type: 'preset' },
        format: { ratio: '9:16' },
        pacing: { label: 'medium', maxPauseSec: 0.35, avgShotSec: 4.5 },
        zooms: { punchIns: true, perMinute: 3, amount: 0.1, slowZoom: false },
        color: { look: 'natural', target: { saturation: 1.06, contrast: 1.07, brightness: 0.02, temperature: 0.04 } },
        captions: { enabled: true, y: 0.7, wordsPerCaption: 3, uppercase: true, font: 'Poppins', size: 0.044, color: '#ffffff', highlight: '#facc15', background: false, outline: true, animation: 'pop' },
        hook: { title: true, coldOpen: false },
        callouts: { enabled: false, perMinute: 0 },
        broll: { enabled: false, perMinute: 0, clipSec: 3 },
        sfx: { enabled: true, perMinute: 1, volume: 0.35 },
        transitions: { enabled: false, perMinute: 0, durationSec: 0.3, mix: { fade: 1 } },
        layout: { mode: 'track', switchSec: 1 },
        category: 'podcast',
    },
    {
        id: 'preset-viral-talking',
        name: 'Viral talking head (TikTok, Reels, Shorts)',
        summary: 'Fast jump cuts with no dead air, a punch-in every few seconds, big two-word uppercase captions with a yellow active word, a bold hook title and punchy colour.',
        source: { type: 'preset' },
        format: { ratio: '9:16' },
        pacing: { label: 'fast', maxPauseSec: 0.18, avgShotSec: 2.5 },
        zooms: { punchIns: true, perMinute: 12, amount: 0.14, slowZoom: false },
        color: { look: 'punchy', target: { saturation: 1.25, contrast: 1.12, brightness: 0.02, temperature: 0.05 } },
        captions: { enabled: true, y: 0.64, wordsPerCaption: 2, uppercase: true, font: 'Anton', size: 0.05, color: '#ffffff', highlight: '#facc15', background: false, outline: true, animation: 'pop' },
        hook: { title: true, coldOpen: false },
        callouts: { enabled: true, perMinute: 4 },
        broll: { enabled: true, perMinute: 4, clipSec: 2.5 },
        sfx: { enabled: true, perMinute: 10, volume: 0.55 },
        transitions: { enabled: true, perMinute: 2, durationSec: 0.3, mix: { 'ks-whip-carry': 0.6, flash: 0.4 } },
        layout: { mode: 'track' },
    },
    {
        id: 'preset-clean-vlog',
        name: 'Clean vlog',
        summary: 'Relaxed pacing that trims only long pauses, gentle slow zooms, short sentence-case captions near the bottom and a warm, bright grade.',
        source: { type: 'preset' },
        format: { ratio: '9:16' },
        pacing: { label: 'slow', maxPauseSec: 0.7, avgShotSec: 6 },
        zooms: { punchIns: false, perMinute: 0, amount: 0.08, slowZoom: true },
        color: { look: 'warm', target: { saturation: 1.1, contrast: 1.03, brightness: 0.03, temperature: 0.3 } },
        captions: { enabled: true, y: 0.78, wordsPerCaption: 4, uppercase: false, font: 'Poppins', size: 0.038, color: '#ffffff', highlight: null, background: false, outline: true, animation: 'fade' },
        hook: { title: true, coldOpen: false },
        callouts: { enabled: false, perMinute: 0 },
        broll: { enabled: true, perMinute: 2, clipSec: 3 },
        sfx: { enabled: false, perMinute: 0, volume: 0.4 },
        transitions: { enabled: true, perMinute: 1, durationSec: 0.4, mix: { fade: 0.6, 'ks-whip-carry': 0.4 } },
        layout: { mode: 'track' },
    },
    {
        id: 'preset-cinematic',
        name: 'Cinematic',
        summary: 'Unhurried cuts, slow push-in zooms, a cool high-contrast grade and minimal captions.',
        source: { type: 'preset' },
        format: { ratio: '16:9' },
        pacing: { label: 'slow', maxPauseSec: 0.9, avgShotSec: 8 },
        zooms: { punchIns: false, perMinute: 0, amount: 0.06, slowZoom: true },
        color: { look: 'cool', target: { saturation: 0.92, contrast: 1.22, brightness: -0.03, temperature: -0.3 } },
        captions: { enabled: false, y: 0.88, wordsPerCaption: 5, uppercase: false, font: 'Inter', size: 0.034, color: '#ffffff', highlight: null, background: false, outline: false, animation: 'fade' },
        hook: { title: false, coldOpen: false },
        callouts: { enabled: false, perMinute: 0 },
        broll: { enabled: false, perMinute: 0, clipSec: 4 },
        sfx: { enabled: false, perMinute: 0, volume: 0.35 },
        transitions: { enabled: true, perMinute: 1.5, durationSec: 0.8, mix: { fade: 0.6, fadeblack: 0.4 } },
        layout: { mode: 'fit' },
    },
];

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v, d = 2) => Math.round(v * 10 ** d) / 10 ** d;

function ratioOf(width, height) {
    if (!width || !height) return '9:16';
    const r = height / width;
    return r > 1.3 ? '9:16' : r < 0.8 ? '16:9' : '1:1';
}

function lookOf(c) {
    if (!c || c.saturation == null) return 'natural';
    if (c.saturation < 0.06) return 'mono';
    if (c.saturation > 0.42) return 'punchy';
    if (c.saturation < 0.18) return 'muted';
    if (c.warmth > 0.06) return 'warm';
    if (c.warmth < -0.04) return 'cool';
    if (c.contrast > 0.28) return 'contrasty';
    return 'natural';
}

/** Words spoken per second over the parts with speech, from a transcript in seconds. */
function speechRate(words) {
    if (!words?.length) return null;
    const spoken = words.reduce((sum, w) => sum + Math.max(0, w.end - w.start), 0);
    const span = words[words.length - 1].end - words[0].start;
    return span > 5 ? words.length / Math.max(spoken + words.length * 0.08, span * 0.5) : null;
}

/** Pauses the reference keeps (90th percentile of gaps between words), in seconds. */
function keptPause(words) {
    if (!words || words.length < 30) return null;
    const gaps = [];
    for (let i = 1; i < words.length; i += 1) gaps.push(Math.max(0, words[i].start - words[i - 1].end));
    gaps.sort((a, b) => a - b);
    return gaps[Math.floor(gaps.length * 0.9)];
}

/**
 * Profile from measured reference metrics (python /process/analyze-style) and its transcript.
 * @param {object} m metrics
 * @param {Array<{text,start,end}>} words transcript in seconds (may be empty)
 */
export function profileFromMetrics(m, words = []) {
    const pacing = m.pacing || {};
    const cap = m.captions || {};
    const faces = m.faces || {};
    const avgShot = pacing.avgShotSec || 6;
    const label = avgShot < 2.8 || pacing.cutsPerMinute >= 20 ? 'fast' : avgShot < 6.5 ? 'medium' : 'slow';
    const measuredPause = keptPause(words);
    const maxPauseSec = round(clamp(measuredPause ?? { fast: 0.2, medium: 0.45, slow: 0.75 }[label], 0.12, 1.0));

    // Talking-head edits usually cut between takes of the same shot; most of those cuts are punch-ins.
    const talkingHead = (faces.share || 0) >= 0.6;
    const punchRate = Math.max(pacing.punchInsPerMinute || 0, talkingHead ? (pacing.cutsPerMinute || 0) * 0.45 : 0);
    const zooms = {
        punchIns: punchRate >= 1,
        perMinute: round(clamp(punchRate, 0, 20), 1),
        amount: label === 'fast' ? 0.14 : 0.18,
        slowZoom: (pacing.zoomMotionShare || 0) >= 0.15,
    };

    const rate = speechRate(words);
    let wordsPerCaption = cap.estimatedWordsPerCaption || 3;
    if (cap.present && rate && cap.changesPerSecond > 0.2) wordsPerCaption = Math.round(clamp(rate / cap.changesPerSecond, 1, 7));
    const ratio = ratioOf(m.width, m.height);
    const big = (cap.textHeight || 0) >= 0.032;
    const captions = {
        enabled: !!cap.present,
        y: round(clamp(cap.y ?? (ratio === '16:9' ? 0.86 : 0.7), 0.1, 0.92), 3),
        wordsPerCaption,
        // Pixels cannot tell letter case; short, big captions are almost always uppercase.
        uppercase: !!cap.present && wordsPerCaption <= 3 && big,
        font: cap.background ? 'Poppins' : big ? 'Anton' : 'Poppins',
        size: round(clamp((cap.textHeight || 0.035) * 1.15, 0.025, 0.075), 4),
        color: cap.color || '#ffffff',
        highlight: cap.highlight || null,
        background: !!cap.background,
        outline: cap.outline !== false && !cap.background,
        animation: (cap.changesPerSecond || 0) >= 1.2 ? 'pop' : 'fade',
    };

    // B-roll: in a video led by a person on camera, the shots without a face are mostly cutaways.
    const faceShare = Number.isFinite(faces.share) ? faces.share : null;
    const brollShare = faceShare != null && faceShare >= 0.3 ? clamp(1 - faceShare, 0, 0.7) : 0;
    const brollClip = round(clamp((pacing.medianShotSec || avgShot) * 1.5, 2, 5), 1);
    const broll = { enabled: brollShare >= 0.12, perMinute: brollShare >= 0.12 ? round(clamp((brollShare * 60) / brollClip, 0.5, 12), 1) : 0, clipSec: brollClip, share: round(brollShare) };
    // Sound effects can't be told apart from the soundtrack yet: estimated from the cutting pace.
    const cpm = pacing.cutsPerMinute || 0;
    const sfx = { enabled: cpm >= 6, perMinute: cpm >= 15 ? round(clamp(cpm * 0.4, 0, 12), 1) : cpm >= 6 ? round(cpm * 0.25, 1) : 0, volume: 0.45, estimated: true };

    return {
        format: { ratio },
        pacing: { label, maxPauseSec, avgShotSec: avgShot, cutsPerMinute: pacing.cutsPerMinute || 0 },
        broll,
        sfx,
        transitions: transitionsFrom(m.transitions, cpm, label),
        layout: layoutFrom(m.layout),
        zooms,
        color: { look: lookOf(m.color), stats: m.color || null },
        captions,
        hook: { title: !!m.hook?.textOverlay, coldOpen: false },
        callouts: { enabled: label === 'fast', perMinute: label === 'fast' ? 3 : 0.8 },
        speech: { wordsPerSecond: rate ? round(rate) : null },
        measured: {
            durationSec: m.durationSec,
            width: m.width,
            height: m.height,
            cutsPerMinute: pacing.cutsPerMinute,
            avgShotSec: pacing.avgShotSec,
            punchInsPerMinute: pacing.punchInsPerMinute,
            captionShare: cap.share,
            faceShare: faces.share,
        },
    };
}

export function describe(profile) {
    const p = profile;
    const parts = [
        `${p.pacing.label} pacing (about ${p.pacing.avgShotSec}s per shot, pauses over ${p.pacing.maxPauseSec}s cut)`,
        p.zooms.punchIns ? `punch-in zooms about ${p.zooms.perMinute} times a minute` : p.zooms.slowZoom ? 'slow push-in zooms' : 'no zooms',
        `${p.color.look} colour`,
        p.captions.enabled
            ? `${p.captions.uppercase ? 'uppercase ' : ''}${p.captions.wordsPerCaption}-word captions ${p.captions.y < 0.4 ? 'near the top' : p.captions.y < 0.75 ? 'mid-screen' : 'near the bottom'}${p.captions.highlight ? ' with a coloured active word' : ''}`
            : 'no burned-in captions',
        p.broll?.enabled ? `B-roll cutaways about ${p.broll.perMinute} times a minute` : null,
        p.sfx?.enabled ? `sound effects about ${p.sfx.perMinute} times a minute` : null,
        p.transitions?.enabled ? `${transitionWords(p.transitions.mix)} about ${p.transitions.perMinute} times a minute` : null,
        p.layout?.mode === 'split' ? 'two speakers stacked in a split screen' : p.layout?.mode === 'fit' ? 'the full shot over a blurred background' : null,
    ].filter(Boolean);
    return `${parts.join(', ')}.`.replace(/^./, (c) => c.toUpperCase());
}

/**
 * Names the style and fills in what pixels cannot measure (caption case, hook type), using the AI
 * when available. Keyframes go along for vision-capable models; the free fallback reads text only.
 */
export async function enrichProfile(profile, { keyframes = [], transcript = '', title = '' } = {}) {
    const fallbackName = `${profile.pacing.label === 'fast' ? 'Fast' : profile.pacing.label === 'slow' ? 'Relaxed' : 'Steady'} ${profile.format.ratio === '16:9' ? 'long-form' : 'short-form'} style`;
    const base = { ...profile, name: title ? `${title.slice(0, 40)} style` : fallbackName, summary: describe(profile) };
    const parts = [
        {
            text: `You are a senior video editor. Below are measurements of a reference video's editing style${title ? ` ("${title}")` : ''}.
MEASUREMENTS: ${JSON.stringify({ format: profile.format, pacing: profile.pacing, zooms: profile.zooms, color: { look: profile.color.look, stats: profile.color.stats }, captions: profile.captions, hook: profile.hook, measured: profile.measured })}
OPENING LINES SPOKEN: ${JSON.stringify(transcript.slice(0, 500))}
${keyframes.length ? 'Frames from the video are attached.' : ''}
Return ONLY JSON:
{"name":"2–5 word name for this editing style","summary":"two plain sentences describing how it is edited, for a creator choosing a style","uppercaseCaptions":true|false|null,"hookStyle":"question|bold-claim|cold-open|none","calloutsUseful":true|false}`,
        },
        ...keyframes.slice(0, 3).map((k) => ({ inlineData: { mimeType: 'image/jpeg', data: String(k).split(',')[1] || '' } })),
    ];
    try {
        const ai = await generateJson(parts, { temperature: 0.4 });
        const name = String(ai?.name || '').replace(/\s+/g, ' ').trim().slice(0, 48);
        const summary = String(ai?.summary || '').replace(/\s+/g, ' ').trim().slice(0, 400);
        const next = { ...base, name: name || base.name, summary: summary ? `${summary} ${describe(profile)}` : base.summary };
        if (typeof ai?.uppercaseCaptions === 'boolean' && profile.captions.enabled) next.captions = { ...profile.captions, uppercase: ai.uppercaseCaptions };
        if (ai?.hookStyle === 'cold-open') next.hook = { ...profile.hook, coldOpen: true };
        if (ai?.hookStyle === 'question' || ai?.hookStyle === 'bold-claim') next.hook = { ...profile.hook, title: true };
        if (typeof ai?.calloutsUseful === 'boolean') next.callouts = { ...profile.callouts, enabled: ai.calloutsUseful };
        return next;
    } catch (error) {
        console.warn('[AI Edit] Style naming fell back:', error.message);
        return base;
    }
}

/** Accepts a profile edited by the user (from the client) and keeps every field in range. */
export function sanitizeProfile(raw = {}) {
    const preset = PRESETS[0];
    const c = raw.captions || {};
    const hex = (v, fallback) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : fallback);
    return {
        name: String(raw.name || 'My style').slice(0, 48),
        summary: String(raw.summary || '').slice(0, 600),
        format: { ratio: RATIOS.includes(raw.format?.ratio) ? raw.format.ratio : preset.format.ratio },
        pacing: {
            label: ['fast', 'medium', 'slow'].includes(raw.pacing?.label) ? raw.pacing.label : 'medium',
            maxPauseSec: clamp(Number(raw.pacing?.maxPauseSec) || 0.45, 0.1, 1.5),
            avgShotSec: clamp(Number(raw.pacing?.avgShotSec) || 5, 0.5, 60),
            cutsPerMinute: clamp(Number(raw.pacing?.cutsPerMinute) || 0, 0, 120),
        },
        zooms: {
            punchIns: !!raw.zooms?.punchIns,
            perMinute: clamp(Number(raw.zooms?.perMinute) || 0, 0, 30),
            amount: clamp(Number(raw.zooms?.amount) || 0.15, 0.04, 0.4),
            slowZoom: !!raw.zooms?.slowZoom,
        },
        color: {
            look: String(raw.color?.look || 'natural').slice(0, 20),
            stats: raw.color?.stats && typeof raw.color.stats === 'object' ? Object.fromEntries(Object.entries(raw.color.stats).filter(([, v]) => Number.isFinite(v)).slice(0, 10)) : null,
            target: raw.color?.target && typeof raw.color.target === 'object' ? sanitizeGrade(raw.color.target) : null,
        },
        captions: {
            enabled: c.enabled !== false,
            y: clamp(Number(c.y) || 0.75, 0.05, 0.95),
            wordsPerCaption: Math.round(clamp(Number(c.wordsPerCaption) || 3, 1, 10)),
            uppercase: !!c.uppercase,
            font: CAPTION_FONTS.includes(c.font) ? c.font : 'Poppins',
            size: clamp(Number(c.size) || 0.04, 0.02, 0.09),
            color: hex(c.color, '#ffffff'),
            highlight: c.highlight ? hex(c.highlight, null) : null,
            background: !!c.background,
            outline: !!c.outline,
            animation: ['pop', 'fade', 'none'].includes(c.animation) ? c.animation : 'fade',
        },
        hook: { title: raw.hook?.title !== false, coldOpen: !!raw.hook?.coldOpen },
        callouts: { enabled: !!raw.callouts?.enabled, perMinute: clamp(Number(raw.callouts?.perMinute) || 0, 0, 10) },
        broll: sanitizeBroll(raw.broll, raw.pacing?.label),
        sfx: sanitizeSfx(raw.sfx, raw.pacing?.label),
        transitions: sanitizeTransitions(raw.transitions, raw.pacing?.label),
        // switchSec: how long a new speaker talks before the frame moves to them (null = default).
        layout: { mode: LAYOUT_MODES.includes(raw.layout?.mode) ? raw.layout.mode : 'track', switchSec: Number(raw.layout?.switchSec) > 0 ? round(clamp(Number(raw.layout.switchSec), 0.5, 3), 2) : null },
        speech: { wordsPerSecond: Number(raw.speech?.wordsPerSecond) || null },
        measured: raw.measured && typeof raw.measured === 'object' ? raw.measured : null,
        source: raw.source && typeof raw.source === 'object' ? { type: String(raw.source.type || 'upload').slice(0, 20), url: raw.source.url ? String(raw.source.url).slice(0, 500) : null, title: raw.source.title ? String(raw.source.title).slice(0, 150) : null } : { type: 'upload' },
    };
}

/** Measured transition kinds (python-service style_analysis.py) → editor transitions. */
const TRANSITION_FOR = { dissolve: 'fade', black: 'fadeblack', white: 'fadewhite', flash: 'flash', whip: 'ks-whip-carry' };
export const AI_TRANSITIONS = Object.values(TRANSITION_FOR);

/** How often the reference uses a transition instead of a hard cut, and which ones. */
export function transitionsFrom(t, cutsPerMinute, pace) {
    if (!t || !(t.checked >= 3)) return { ...(BY_PACE[pace] || BY_PACE.medium).transitions };
    const soft = Object.entries(t.counts || {}).filter(([k, n]) => k !== 'cut' && TRANSITION_FOR[k] && n > 0);
    const softCount = soft.reduce((sum, [, n]) => sum + n, 0);
    const share = softCount / t.checked;
    const enabled = softCount >= 2 && share >= 0.1;
    const mix = enabled ? Object.fromEntries(soft.map(([k, n]) => [TRANSITION_FOR[k], round(n / softCount, 2)])) : { fade: 1 };
    return {
        enabled,
        perMinute: enabled ? round(clamp((cutsPerMinute || 0) * share, 0.3, 12), 1) : 0,
        durationSec: round(clamp(Number(t.medianSec) || 0.4, 0.2, 1.2), 2),
        mix,
        share: round(share, 2),
    };
}

/** Split screen when the reference stacks two people, full frame over a blur when it letterboxes. */
export function layoutFrom(l) {
    if (!l) return { mode: 'track' };
    if (l.stackedShare >= 0.25) return { mode: 'split', stackedShare: l.stackedShare };
    if (l.fitShare >= 0.35) return { mode: 'fit', fitShare: l.fitShare };
    return { mode: 'track' };
}

/** Styles saved before B-roll and sound effects existed get them from their pacing. */
const BY_PACE = {
    fast: {
        broll: { enabled: true, perMinute: 4, clipSec: 2.5 },
        sfx: { enabled: true, perMinute: 8, volume: 0.5 },
        transitions: { enabled: true, perMinute: 1.5, durationSec: 0.3, mix: { 'ks-whip-carry': 0.6, flash: 0.4 } },
    },
    medium: {
        broll: { enabled: true, perMinute: 2, clipSec: 3 },
        sfx: { enabled: true, perMinute: 3, volume: 0.45 },
        transitions: { enabled: false, perMinute: 0, durationSec: 0.4, mix: { fade: 1 } },
    },
    slow: {
        broll: { enabled: false, perMinute: 0, clipSec: 4 },
        sfx: { enabled: false, perMinute: 0, volume: 0.4 },
        transitions: { enabled: true, perMinute: 1, durationSec: 0.7, mix: { fade: 1 } },
    },
};

function sanitizeBroll(b, pace) {
    if (!b || typeof b !== 'object') return { ...(BY_PACE[pace] || BY_PACE.medium).broll };
    const out = { enabled: !!b.enabled, perMinute: clamp(Number(b.perMinute) || 0, 0, 12), clipSec: clamp(Number(b.clipSec) || 3, 1.5, 6) };
    if (Number.isFinite(Number(b.share))) out.share = clamp(Number(b.share), 0, 1);
    return out;
}

function sanitizeSfx(x, pace) {
    if (!x || typeof x !== 'object') return { ...(BY_PACE[pace] || BY_PACE.medium).sfx };
    const out = { enabled: !!x.enabled, perMinute: clamp(Number(x.perMinute) || 0, 0, 15), volume: clamp(Number.isFinite(Number(x.volume)) ? Number(x.volume) : 0.45, 0.05, 1) };
    if (x.estimated) out.estimated = true;
    return out;
}

export const LAYOUT_MODES = ['auto', 'track', 'split', 'fit'];

function sanitizeTransitions(t, pace) {
    if (!t || typeof t !== 'object') return JSON.parse(JSON.stringify((BY_PACE[pace] || BY_PACE.medium).transitions));
    const entries = Object.entries(t.mix && typeof t.mix === 'object' ? t.mix : {}).filter(([k, v]) => AI_TRANSITIONS.includes(k) && Number(v) > 0);
    const total = entries.reduce((sum, [, v]) => sum + Number(v), 0);
    const out = {
        enabled: !!t.enabled,
        perMinute: clamp(Number(t.perMinute) || 0, 0, 12),
        durationSec: clamp(Number(t.durationSec) || 0.4, 0.2, 1.2),
        mix: total ? Object.fromEntries(entries.map(([k, v]) => [k, Math.round((Number(v) / total) * 100) / 100])) : { fade: 1 },
    };
    if (Number.isFinite(Number(t.share))) out.share = clamp(Number(t.share), 0, 1);
    return out;
}

const TRANSITION_WORDS = { fade: 'dissolves', fadeblack: 'dips to black', fadewhite: 'dips to white', flash: 'flash cuts', 'ks-whip-carry': 'whip pans' };
const transitionWords = (mix = {}) =>
    Object.entries(mix)
        .sort((a, b) => b[1] - a[1])
        .map(([k]) => TRANSITION_WORDS[k])
        .filter(Boolean)
        .slice(0, 2)
        .join(' and ') || 'transitions';

export function sanitizeGrade(g = {}) {
    return {
        brightness: clamp(Number(g.brightness) || 0, -0.3, 0.3),
        contrast: clamp(Number(g.contrast) || 1, 0.5, 1.8),
        saturation: clamp(Number.isFinite(Number(g.saturation)) ? Number(g.saturation) : 1, 0, 2),
        temperature: clamp(Number(g.temperature) || 0, -1, 1),
    };
}
