import { describe, sanitizeProfile } from './profile.js';

/**
 * Edit templates: a named editing style learned from several reference videos (uploads and links),
 * e.g. "Podcast v2", then used to edit raw footage (AI Edit).
 *
 * A template keeps one measured profile per reference and combines them: numbers by median (so one
 * odd video does not skew the style), choices by majority. The user's own adjustments are kept
 * apart in `overrides` and applied on top, so adding or removing a reference never undoes them.
 * The combined profile is also stored flat on the template, so everything that reads a style
 * (the edit job, the client) works unchanged.
 */

export const MAX_REFERENCES = 10;
export const MAX_TEMPLATES = 50;
const PROFILE_KEYS = ['format', 'pacing', 'zooms', 'color', 'captions', 'hook', 'callouts', 'broll', 'sfx', 'transitions', 'layout'];

const median = (values) => {
    const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
    if (!v.length) return undefined;
    const mid = Math.floor(v.length / 2);
    return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
};

/** Most common value; ties go to the most recent reference. */
const majority = (values) => {
    const counts = new Map();
    values.forEach((v, i) => {
        if (v === undefined) return;
        const key = JSON.stringify(v);
        const c = counts.get(key) || { v, n: 0, last: 0 };
        counts.set(key, { v, n: c.n + 1, last: i });
    });
    let best = null;
    for (const c of counts.values()) if (!best || c.n > best.n || (c.n === best.n && c.last > best.last)) best = c;
    return best?.v;
};

const round = (v, d = 3) => (Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : v);

/** One reference as stored on a template: where it came from and what was measured. */
export function referenceFrom(profile, { id, source = {}, thumbnail = null, addedAt = new Date().toISOString() }) {
    const measuredProfile = {};
    for (const key of [...PROFILE_KEYS, 'speech', 'measured']) if (profile[key] !== undefined) measuredProfile[key] = profile[key];
    return {
        id,
        source: { type: source.type || 'upload', title: source.title || null, url: source.url || null, platform: source.platform || null },
        thumbnail,
        addedAt,
        profile: measuredProfile,
    };
}

/** Average of several transition mixes ({type: share}), renormalised. */
function mergeMix(mixes) {
    const sum = {};
    const present = mixes.filter((m) => m && typeof m === 'object');
    for (const m of present) for (const [k, v] of Object.entries(m)) sum[k] = (sum[k] || 0) + (Number(v) || 0);
    const total = Object.values(sum).reduce((a, b) => a + b, 0);
    return total ? Object.fromEntries(Object.entries(sum).map(([k, v]) => [k, round(v / total, 2)])) : { fade: 1 };
}

/** Combines the references' measured profiles into one style. */
export function mergeReferences(references) {
    const profiles = references.map((r) => r.profile || {});
    if (!profiles.length) throw new Error('A template needs at least one reference.');
    if (profiles.length === 1) return JSON.parse(JSON.stringify(profiles[0]));
    const pick = (path) => profiles.map((p) => path.reduce((o, k) => (o == null ? undefined : o[k]), p));
    const num = (path, d) => round(median(pick(path)), d);
    const vote = (path) => majority(pick(path));

    // Colour statistics: median of each measured channel.
    const statKeys = [...new Set(profiles.flatMap((p) => Object.keys(p.color?.stats || {})))];
    const stats = statKeys.length ? Object.fromEntries(statKeys.map((k) => [k, round(median(pick(['color', 'stats', k])), 4)]).filter(([, v]) => Number.isFinite(v))) : null;
    const targets = profiles.map((p) => p.color?.target).filter(Boolean);

    const merged = {
        format: { ratio: vote(['format', 'ratio']) },
        pacing: {
            label: vote(['pacing', 'label']),
            maxPauseSec: num(['pacing', 'maxPauseSec'], 2),
            avgShotSec: num(['pacing', 'avgShotSec'], 2),
            cutsPerMinute: num(['pacing', 'cutsPerMinute'], 1),
        },
        zooms: {
            punchIns: vote(['zooms', 'punchIns']),
            perMinute: num(['zooms', 'perMinute'], 1),
            amount: num(['zooms', 'amount'], 3),
            slowZoom: vote(['zooms', 'slowZoom']),
        },
        color: {
            look: vote(['color', 'look']),
            stats,
            target: targets.length
                ? Object.fromEntries(['brightness', 'contrast', 'saturation', 'temperature'].map((k) => [k, round(median(targets.map((t) => t[k])), 3)]))
                : null,
        },
        captions: {
            enabled: vote(['captions', 'enabled']),
            y: num(['captions', 'y'], 3),
            wordsPerCaption: Math.round(median(pick(['captions', 'wordsPerCaption'])) || 3),
            uppercase: vote(['captions', 'uppercase']),
            font: vote(['captions', 'font']),
            size: num(['captions', 'size'], 4),
            color: vote(['captions', 'color']),
            highlight: vote(['captions', 'highlight']),
            background: vote(['captions', 'background']),
            outline: vote(['captions', 'outline']),
            animation: vote(['captions', 'animation']),
        },
        hook: { title: vote(['hook', 'title']), coldOpen: vote(['hook', 'coldOpen']) },
        callouts: { enabled: vote(['callouts', 'enabled']), perMinute: num(['callouts', 'perMinute'], 1) },
        broll: { enabled: vote(['broll', 'enabled']), perMinute: num(['broll', 'perMinute'], 1), clipSec: num(['broll', 'clipSec'], 1), share: num(['broll', 'share'], 2) },
        sfx: { enabled: vote(['sfx', 'enabled']), perMinute: num(['sfx', 'perMinute'], 1), volume: num(['sfx', 'volume'], 2), estimated: vote(['sfx', 'estimated']) },
        transitions: {
            enabled: vote(['transitions', 'enabled']),
            perMinute: num(['transitions', 'perMinute'], 1),
            durationSec: num(['transitions', 'durationSec'], 2),
            mix: mergeMix(profiles.map((p) => p.transitions?.mix)),
        },
        layout: { mode: vote(['layout', 'mode']) },
        speech: { wordsPerSecond: num(['speech', 'wordsPerSecond'], 2) ?? null },
        measured: { references: profiles.length, avgShotSec: num(['pacing', 'avgShotSec'], 2), cutsPerMinute: num(['pacing', 'cutsPerMinute'], 1) },
    };
    // Sections no reference measured (added after those references were learned) are left out,
    // so the defaults for the style's pacing apply instead of an empty, switched-off section.
    for (const key of ['broll', 'sfx', 'transitions', 'layout']) if (!profiles.some((p) => p[key])) delete merged[key];
    return merged;
}

function deepMerge(base, patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch === undefined ? base : patch;
    const out = { ...(base && typeof base === 'object' ? base : {}) };
    for (const [k, v] of Object.entries(patch)) out[k] = deepMerge(out[k], v);
    return out;
}

/** The user's adjustments from a PATCH body: only style fields, sanitised by applying them to a full profile. */
export function overridesFrom(body = {}) {
    const out = {};
    for (const key of PROFILE_KEYS) if (body[key] && typeof body[key] === 'object' && !Array.isArray(body[key])) out[key] = body[key];
    return out;
}

/**
 * The style a template edits with: its references combined, then the user's overrides.
 * Returns the fields stored flat on the template document.
 */
export function templateProfile(template) {
    const merged = mergeReferences(template.references || []);
    const withOverrides = deepMerge(merged, template.overrides || {});
    const count = (template.references || []).length;
    const profile = sanitizeProfile({ ...withOverrides, name: template.name, source: { type: 'template' } });
    return {
        ...profile,
        summary: template.customSummary || `${describe(profile)} Learned from ${count} reference${count === 1 ? '' : 's'}.`,
        source: { type: 'template', title: `${count} reference${count === 1 ? '' : 's'}` },
    };
}

/** A style saved before templates existed (one reference, profile stored flat) as a template. */
export function asTemplate(style) {
    if (Array.isArray(style.references) && style.references.length) return style;
    const reference = referenceFrom(style, { id: style.id, source: style.source || {}, thumbnail: style.thumbnail || null, addedAt: style.createdAt });
    return { ...style, kind: 'template', version: style.version || 1, parentId: style.parentId || null, references: [reference], overrides: {} };
}

/** A new template document from its first reference. */
export function newTemplate({ id, name, reference, createdBy, now = new Date().toISOString() }) {
    const template = { id, kind: 'template', name: cleanName(name) || 'My template', version: 1, parentId: null, references: [reference], overrides: {}, createdBy, createdAt: now, updatedAt: now };
    return { ...template, ...templateProfile(template), thumbnail: reference.thumbnail || null };
}

/** The template with one more reference; refused once it has MAX_REFERENCES. */
export function withReference(current, reference, now = new Date().toISOString()) {
    const template = asTemplate(current);
    if ((template.references || []).length >= MAX_REFERENCES) throw Object.assign(new Error(`A template can learn from up to ${MAX_REFERENCES} references.`), { status: 409 });
    const next = { ...template, references: [...(template.references || []), reference], updatedAt: now };
    return { ...next, ...templateProfile(next), thumbnail: template.thumbnail || reference.thumbnail || null };
}

export function withoutReference(current, referenceId, now = new Date().toISOString()) {
    const template = asTemplate(current);
    const references = (template.references || []).filter((r) => r.id !== referenceId);
    if (references.length === (template.references || []).length) throw Object.assign(new Error('That reference is not in this template.'), { status: 404 });
    if (!references.length) throw Object.assign(new Error('A template needs at least one reference. Delete the template instead.'), { status: 409 });
    const next = { ...template, references, updatedAt: now };
    return { ...next, ...templateProfile(next), thumbnail: references[0].thumbnail || null };
}

/** Rename and/or adjust a template; adjustments are kept as overrides on top of the references. */
export function withChanges(current, body = {}, now = new Date().toISOString()) {
    const template = asTemplate(current);
    const next = { ...template, updatedAt: now };
    if (typeof body.name === 'string' && cleanName(body.name)) next.name = cleanName(body.name);
    if (typeof body.summary === 'string') next.customSummary = body.summary.replace(/\s+/g, ' ').trim().slice(0, 600) || null;
    const overrides = overridesFrom(body);
    if (Object.keys(overrides).length) next.overrides = cleanOverrides(template, deepMerge(template.overrides || {}, overrides));
    return { ...next, ...templateProfile(next) };
}

/**
 * Overrides as stored: only the fields sanitizeProfile keeps, with its cleaned values. The request is
 * applied to the full learned profile and sanitised, then each requested field is read back from the
 * result, so unknown keys are dropped and values are clamped and cut to size before they are saved.
 */
function cleanOverrides(template, requested) {
    const merged = mergeReferences(template.references || []);
    const clean = sanitizeProfile({ ...deepMerge(merged, requested), name: template.name, source: { type: 'template' } });
    const pick = (want, got) => {
        if (got === undefined) return undefined;
        if (!want || typeof want !== 'object' || Array.isArray(want) || !got || typeof got !== 'object' || Array.isArray(got)) return got;
        const out = {};
        for (const key of Object.keys(want)) {
            const value = pick(want[key], got[key]);
            if (value !== undefined) out[key] = value;
        }
        return Object.keys(out).length ? out : undefined;
    };
    const out = {};
    for (const key of PROFILE_KEYS) {
        const value = requested[key] === undefined ? undefined : pick(requested[key], clean[key]);
        if (value !== undefined) out[key] = value;
    }
    return out;
}

/** A copy saved as the next version ("Podcast" → "Podcast v2"), to change without losing the original. */
export function newVersion(current, { id, name, createdBy, now = new Date().toISOString() }) {
    const template = asTemplate(current);
    const copy = {
        ...template,
        id,
        name: cleanName(name) || nextVersionName(template.name),
        version: (template.version || 1) + 1,
        parentId: template.id,
        createdBy,
        createdAt: now,
        updatedAt: now,
    };
    return { ...copy, ...templateProfile(copy) };
}

export function nextVersionName(name = 'My template') {
    const m = /^(.*?)\s*v(\d+)$/i.exec(String(name).trim());
    return cleanName(m ? `${m[1]} v${Number(m[2]) + 1}` : `${name} v2`);
}

export function cleanName(name) {
    return typeof name === 'string' ? name.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 48) : '';
}
