import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ImageOff, Loader2, PencilLine, Play, Scissors, Trash2, Undo2 } from 'lucide-react';
import { CAPTION_TEMPLATES, LAYOUTS } from './shorts-options';
import { clipsApi, formatTime } from '../../lib/clips-api';

/**
 * Edit plan review: the moments a clip project proposes to cut, before anything is rendered.
 * The user keeps or drops each clip, trims it (nudge buttons or by clicking words in the
 * transcript), rewrites its opening text, title and caption, picks its framing, and sets the
 * project's caption style. Nothing is cut until "Make clips" is pressed.
 *
 * Server: POST /api/clips/:id/approve (services/clips/edit-plan.js checks every decision).
 */

const MIN_S = 3;
const SIDE_WORDS = 14;
const round = (n) => Math.round(n * 10) / 10;

function precise(seconds) {
    const s = Math.max(0, seconds || 0);
    const m = Math.floor(s / 60);
    return `${m}:${(s % 60).toFixed(1).padStart(4, '0')}`;
}

/**
 * @param localFile  the source file if it is still in this browser (plays instantly); otherwise the
 *                   preview streams the server copy through a short-lived signed link
 * @param onOpenInEditor  ({ segments }) => Promise: opens the source in the editor, cut to the kept clips
 */
export default function EditPlanReview({ project, onApprove, onDiscard, localFile = null, onOpenInEditor }) {
    const plan = project.editPlan;
    const [settings, setSettings] = useState(plan.settings);
    const [items, setItems] = useState(() =>
        plan.items.map((item) => ({ id: item.id, keep: true, start: item.start, end: item.end, title: item.title, hook: item.hook, caption: item.caption, layout: item.layout }))
    );
    const [busy, setBusy] = useState(false);
    const [opening, setOpening] = useState(false);
    const [error, setError] = useState('');
    const [previewId, setPreviewId] = useState(null);
    const [source, setSource] = useState({ url: null, loading: false, error: '' });

    // The local file's object URL is released when the review closes.
    const localUrl = useMemo(() => (localFile ? URL.createObjectURL(localFile) : null), [localFile]);
    useEffect(() => () => localUrl && URL.revokeObjectURL(localUrl), [localUrl]);

    const play = async (id) => {
        setPreviewId(id);
        if (localUrl || source.url || source.loading) return;
        setSource({ url: null, loading: true, error: '' });
        try {
            const { url } = await clipsApi.sourceLink(project.id);
            setSource({ url, loading: false, error: '' });
        } catch (err) {
            setSource({ url: null, loading: false, error: err.message || 'The video could not be loaded.' });
        }
    };
    const openInEditor = async () => {
        setOpening(true);
        setError('');
        try {
            await onOpenInEditor({ segments: kept.map((d) => ({ start: d.start, end: d.end, label: d.title || undefined })), sourceUrl: localUrl || source.url });
        } catch (err) {
            setError(err.message || 'Could not open the editor.');
            setOpening(false);
        }
    };

    const update = (id, patch) => setItems((list) => list.map((d) => (d.id === id ? { ...d, ...patch } : d)));
    const kept = items.filter((d) => d.keep);
    const invalid = kept.some((d) => d.end - d.start < MIN_S || d.end - d.start > plan.maxLength);

    const approve = async () => {
        setBusy(true);
        setError('');
        try {
            await onApprove({ clips: items, settings });
        } catch (err) {
            setError(err.message || 'Could not start the clips. Try again.');
            setBusy(false);
        }
    };

    return (
        <section className="edit-plan">
            <div className="surface edit-plan__intro">
                <div>
                    <h2>
                        <Scissors size={18} /> Edit plan
                    </h2>
                    <p className="muted">
                        Here’s what will be cut. Nothing is rendered until you approve: drop clips you don’t want, trim them, and rewrite the opening text, titles
                        and captions.
                    </p>
                    {project.planExpiresAt ? (
                        <p className="muted">
                            <strong>Approve by {new Date(project.planExpiresAt).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}.</strong> After that
                            the original video is cleared from the server and this plan can’t be cut.
                        </p>
                    ) : null}
                </div>
                <div className="edit-plan__settings">
                    <label className="field">
                        <span>Captions</span>
                        <select className="input" value={settings.captionStyle} onChange={(e) => setSettings((s) => ({ ...s, captionStyle: e.target.value }))} disabled={busy}>
                            {CAPTION_TEMPLATES.map((t) => (
                                <option key={t.id} value={t.id}>
                                    {t.label}
                                </option>
                            ))}
                        </select>
                    </label>
                    <label className="edit-plan__toggle">
                        <input type="checkbox" checked={settings.hookTitle} onChange={(e) => setSettings((s) => ({ ...s, hookTitle: e.target.checked }))} disabled={busy} />
                        Opening text on screen
                    </label>
                    <label className="edit-plan__toggle">
                        <input type="checkbox" checked={settings.progressBar} onChange={(e) => setSettings((s) => ({ ...s, progressBar: e.target.checked }))} disabled={busy} />
                        Progress bar
                    </label>
                    <label className="edit-plan__toggle">
                        <input type="checkbox" checked={settings.brand} onChange={(e) => setSettings((s) => ({ ...s, brand: e.target.checked }))} disabled={busy} />
                        Brand logo and colours
                    </label>
                </div>
            </div>

            <ol className="edit-plan__list">
                {plan.items.map((item) => (
                    <PlanItem
                        key={item.id}
                        item={item}
                        draft={items.find((d) => d.id === item.id)}
                        onChange={(patch) => update(item.id, patch)}
                        duration={plan.duration}
                        maxLength={plan.maxLength}
                        hookTitle={settings.hookTitle}
                        disabled={busy}
                        previewing={previewId === item.id}
                        onPlay={() => play(item.id)}
                        source={localUrl ? { url: localUrl, loading: false, error: '' } : source}
                    />
                ))}
            </ol>

            {error ? <div className="error-banner">{error}</div> : null}
            <div className="surface edit-plan__footer">
                <span>
                    {kept.length} of {items.length} clip{items.length === 1 ? '' : 's'} will be cut
                    {invalid ? <em className="edit-plan__bad"> · fix the highlighted lengths first</em> : null}
                </span>
                <div>
                    <button className="btn btn-ghost btn-sm" onClick={onDiscard} disabled={busy || opening}>
                        <Trash2 size={14} /> Discard plan
                    </button>
                    {onOpenInEditor ? (
                        <button className="btn btn-secondary" onClick={openInEditor} disabled={busy || opening || !kept.length || invalid} title="Open the video in the editor, already cut to the kept clips">
                            {opening ? <Loader2 size={16} className="spin" /> : <PencilLine size={16} />} Open in editor
                        </button>
                    ) : null}
                    <button className="btn btn-primary" onClick={approve} disabled={busy || !kept.length || invalid}>
                        {busy ? <Loader2 size={16} className="spin" /> : <Check size={16} />} Approve and make {kept.length} clip{kept.length === 1 ? '' : 's'}
                    </button>
                </div>
            </div>
        </section>
    );
}

function PlanItem({ item, draft, onChange, duration, maxLength, hookTitle, disabled, previewing, onPlay, source }) {
    const length = draft.end - draft.start;
    const badLength = length < MIN_S || length > maxLength;
    const changed = draft.start !== item.start || draft.end !== item.end;
    const off = disabled || !draft.keep;

    const setStart = (v) => onChange({ start: round(Math.min(Math.max(0, v), draft.end - 0.5)) });
    const setEnd = (v) => onChange({ end: round(Math.max(Math.min(duration, v), draft.start + 0.5)) });

    // Words just before, inside and just after the current cut. Clicking a word moves the nearest edge to it.
    const words = useMemo(() => {
        const all = (item.context || []).map(([text, start, end]) => ({ text, start, end }));
        const inside = all.filter((w) => w.start >= draft.start - 0.05 && w.end <= draft.end + 0.05);
        const before = all.filter((w) => w.end < draft.start + 0.05 && !inside.includes(w)).slice(-SIDE_WORDS);
        const after = all.filter((w) => w.start > draft.end - 0.05 && !inside.includes(w)).slice(0, SIDE_WORDS);
        return { before, inside, after };
    }, [item.context, draft.start, draft.end]);

    const pick = (w) => {
        if (off) return;
        const mid = (draft.start + draft.end) / 2;
        if (w.start < mid) setStart(Math.max(0, w.start - 0.15));
        else setEnd(Math.min(duration, w.end + 0.35));
    };
    const word = (w, cls) => (
        <button type="button" key={`${w.start}-${w.text}`} className={cls} onClick={() => pick(w)} disabled={off} title={precise(w.start)}>
            {w.text}
        </button>
    );

    return (
        <li className={`surface edit-plan__item ${draft.keep ? '' : 'is-dropped'}`}>
            <div className="edit-plan__frame">
                {previewing ? (
                    <ClipPreview source={source} start={draft.start} end={draft.end} />
                ) : (
                    <button type="button" className="edit-plan__play" onClick={onPlay} aria-label={`Play clip ${item.rank}, ${formatTime(draft.start)} to ${formatTime(draft.end)}`}>
                        {item.frame ? <img src={item.frame} alt="" /> : <ImageOff size={20} />}
                        <span className="edit-plan__play-icon" aria-hidden="true">
                            <Play size={18} fill="currentColor" />
                        </span>
                    </button>
                )}
                <span className="edit-plan__rank">#{item.rank}</span>
                {Number.isFinite(item.score) ? (
                    <span className="edit-plan__score" title="Editorial estimate, not a prediction of views">
                        {item.score}
                    </span>
                ) : null}
            </div>

            <div className="edit-plan__body">
                <div className="edit-plan__head">
                    <label className="edit-plan__keep">
                        <input type="checkbox" checked={draft.keep} onChange={(e) => onChange({ keep: e.target.checked })} disabled={disabled} />
                        {draft.keep ? 'Cut this clip' : 'Dropped'}
                    </label>
                    {item.why ? <p className="muted">{item.why}</p> : null}
                </div>

                <div className="edit-plan__cut">
                    <TimeControl label="Start" value={draft.start} onChange={setStart} disabled={off} />
                    <TimeControl label="End" value={draft.end} onChange={setEnd} disabled={off} />
                    <span className={`edit-plan__length ${badLength ? 'edit-plan__bad' : ''}`}>
                        {length.toFixed(1)} s{badLength ? ` (${MIN_S}–${maxLength} s)` : ''}
                    </span>
                    {changed ? (
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => onChange({ start: item.start, end: item.end })} disabled={off}>
                            <Undo2 size={13} /> Planned cut
                        </button>
                    ) : null}
                </div>

                {words.inside.length || words.before.length || words.after.length ? (
                    <p className="edit-plan__transcript" aria-label="Transcript of this cut">
                        {words.before.length ? <span className="edit-plan__ellipsis">…</span> : null}
                        {words.before.map((w) => word(w, 'is-out'))}
                        <span className="edit-plan__mark" aria-hidden>
                            [
                        </span>
                        {words.inside.map((w) => word(w, 'is-in'))}
                        <span className="edit-plan__mark" aria-hidden>
                            ]
                        </span>
                        {words.after.map((w) => word(w, 'is-out'))}
                        {words.after.length ? <span className="edit-plan__ellipsis">…</span> : null}
                    </p>
                ) : (
                    <p className="muted">No speech in this part ({formatTime(draft.start)}–{formatTime(draft.end)}).</p>
                )}
                {words.inside.length ? <small className="muted">Click a word to move the nearest edge of the cut to it.</small> : null}

                <div className="edit-plan__fields">
                    <label className="field">
                        <span>Opening text {hookTitle ? '' : <em>(off for this project)</em>}</span>
                        <input className="input" maxLength={90} value={draft.hook} onChange={(e) => onChange({ hook: e.target.value })} disabled={off} />
                    </label>
                    <label className="field">
                        <span>Title</span>
                        <input className="input" maxLength={70} value={draft.title} onChange={(e) => onChange({ title: e.target.value })} disabled={off} />
                    </label>
                    <label className="field">
                        <span>Framing</span>
                        <select className="input" value={draft.layout} onChange={(e) => onChange({ layout: e.target.value })} disabled={off}>
                            {LAYOUTS.map((l) => (
                                <option key={l.id} value={l.id} title={l.description}>
                                    {l.label}
                                </option>
                            ))}
                        </select>
                    </label>
                    <label className="field edit-plan__caption">
                        <span>Post caption</span>
                        <textarea className="input" rows={2} maxLength={400} value={draft.caption} onChange={(e) => onChange({ caption: e.target.value })} disabled={off} />
                    </label>
                </div>
            </div>
        </li>
    );
}

/** Plays the source from the clip's start and stops at its end; follows trims while open. */
function ClipPreview({ source, start, end }) {
    const ref = useRef(null);
    useEffect(() => {
        const v = ref.current;
        if (v && v.readyState >= 1 && (v.currentTime < start || v.currentTime > end)) v.currentTime = start;
    }, [start, end]);
    if (source.error) return <span className="edit-plan__preview-msg">{source.error}</span>;
    if (!source.url) return <Loader2 size={20} className="spin" aria-label="Loading video" />;
    return (
        <video
            ref={ref}
            src={source.url}
            controls
            autoPlay
            playsInline
            preload="metadata"
            onLoadedMetadata={(e) => {
                e.currentTarget.currentTime = start;
            }}
            onTimeUpdate={(e) => {
                if (e.currentTarget.currentTime >= end) {
                    e.currentTarget.pause();
                    e.currentTarget.currentTime = start;
                }
            }}
        />
    );
}

function TimeControl({ label, value, onChange, disabled }) {
    return (
        <div className="edit-plan__time">
            <span>{label}</span>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => onChange(value - 1)} disabled={disabled} aria-label={`${label} 1 second earlier`}>
                −1s
            </button>
            <input
                className="input"
                type="number"
                step="0.1"
                min="0"
                value={value}
                onChange={(e) => Number.isFinite(e.target.valueAsNumber) && onChange(e.target.valueAsNumber)}
                disabled={disabled}
                aria-label={`${label} in seconds`}
            />
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => onChange(value + 1)} disabled={disabled} aria-label={`${label} 1 second later`}>
                +1s
            </button>
            <small className="muted">{precise(value)}</small>
        </div>
    );
}
