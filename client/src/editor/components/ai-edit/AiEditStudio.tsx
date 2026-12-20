import { useEffect, useState } from 'react';
import { CheckCircle2, CopyPlus, Download, Film, History, Loader2, PencilLine, Play, Plus, Sparkles, Wand2, X } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { aiEditApi, formatDuration, rememberLanguage, SPOKEN_LANGUAGES, type EditOptions, type LayoutMode, type StyleProfile } from '../../lib/ai-edit';
import { useAiEditStore } from '../../stores/ai-edit-store';
import { useMediaStore } from '../../stores/media-store';
import { useUiStore } from '../../stores/ui-store';
import { CaptionSample, StyleFacts, StylePanel } from './StylePanel';
import { VlogClips } from './VlogClips';
import './ai-edit.css';

type ToggleKey = { [K in keyof EditOptions]: EditOptions[K] extends boolean ? K : never }[keyof EditOptions];

/** Edit options in groups, so the list reads as what happens to the footage. */
const TOGGLE_GROUPS: { title: string; items: { key: ToggleKey; label: string; hint: string }[] }[] = [
    {
        title: 'Cutting',
        items: [
            { key: 'removeSilence', label: 'Cut pauses', hint: 'Jump cuts at the style’s pace' },
            { key: 'removeFillers', label: 'Remove filler words', hint: 'um, uh, erm' },
            { key: 'removeRetakes', label: 'Remove retakes', hint: 'Keeps the last take of repeated lines' },
        ],
    },
    {
        title: 'Look and motion',
        items: [
            { key: 'zooms', label: 'Zooms', hint: 'Punch-ins on whoever is speaking' },
            { key: 'transitions', label: 'Transitions', hint: 'The style’s dissolves, dips and whips at jumps' },
            { key: 'colorMatch', label: 'Colour match', hint: 'Grade towards the reference' },
        ],
    },
    {
        title: 'Text',
        items: [
            { key: 'captions', label: 'Captions', hint: 'In the style’s font, colours and position' },
            { key: 'hook', label: 'Hook', hint: 'Opening title and cold open' },
            { key: 'callouts', label: 'Keyword callouts', hint: 'Pop-up text on key moments' },
        ],
    },
    {
        title: 'Extras',
        items: [
            { key: 'broll', label: 'B-roll', hint: 'Stock cutaways for things you mention' },
            { key: 'sfx', label: 'Sound effects', hint: 'Whooshes, pops and hits' },
        ],
    },
];

const LAYOUT_LABELS: Record<LayoutMode, string> = { auto: 'Auto', track: 'Follow face', split: 'Split speakers', fit: 'Full frame' };
const LAYOUT_HINTS: Record<LayoutMode, string> = {
    auto: 'Split screen when two people are on screen, otherwise follow the face',
    track: 'One crop that follows whoever is talking',
    split: 'Two people stacked top and bottom (vertical edits of wide footage)',
    fit: 'The whole shot over a blurred copy of itself',
};

function Toggle({ on, onChange, label, hint }: { on: boolean; onChange: (v: boolean) => void; label: string; hint: string }) {
    return (
        <label className={`aie-toggle ${on ? 'is-on' : ''}`}>
            <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} />
            <span className="aie-toggle__switch" aria-hidden="true" />
            <span className="aie-toggle__text">
                <strong>{label}</strong>
                <small>{hint}</small>
            </span>
        </label>
    );
}

/** A saved template's references and versions: add references, remove one, save a copy as the next version. */
function TemplateReferences({ style }: { style: StyleProfile }) {
    const { setBuilderTarget, newVersion, removeReference, analysis } = useAiEditStore();
    const notify = useUiStore((s) => s.notify);
    const [versionName, setVersionName] = useState<string | null>(null);
    const refs = style.references || [];
    const suggested = /\sv(\d+)$/i.test(style.name) ? style.name.replace(/v(\d+)$/i, (_m, n) => `v${Number(n) + 1}`) : `${style.name} v2`;

    const saveVersion = async () => {
        try {
            await newVersion(style.id, (versionName || '').trim() || suggested);
            setVersionName(null);
            notify('Saved as a new version. The original template is unchanged.', 'success');
        } catch (e) {
            notify((e as Error).message, 'error');
        }
    };

    return (
        <div className="aie-refs">
            <div className="aie-refs__head">
                <h5>
                    {refs.length ? `Learned from ${refs.length} reference${refs.length === 1 ? '' : 's'}` : 'Learned from 1 reference'}
                    {style.version ? <span className="aie-refs__version">v{style.version}</span> : null}
                </h5>
                <div className="aie-refs__actions">
                    <button className="ke-btn ke-btn--sm" onClick={() => setBuilderTarget(style.id)} disabled={analysis.running} title="Add more edited videos or links to this template">
                        <Plus size={13} /> Add references
                    </button>
                    <button className="ke-btn ke-btn--sm" onClick={() => setVersionName(versionName === null ? suggested : null)} title="Copy this template to change it without losing the original">
                        <CopyPlus size={13} /> Save as new version
                    </button>
                </div>
            </div>
            {versionName !== null ? (
                <div className="aie-refs__version-form">
                    <input className="ke-input" autoFocus value={versionName} maxLength={48} onChange={(e) => setVersionName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && saveVersion()} />
                    <button className="ke-btn ke-btn--primary ke-btn--sm" onClick={saveVersion}>
                        Save
                    </button>
                </div>
            ) : null}
            {refs.length ? (
                <ul>
                    {refs.map((r) => (
                        <li key={r.id}>
                            <span className="aie-refs__thumb">{r.thumbnail ? <img src={r.thumbnail} alt="" /> : <Film size={14} />}</span>
                            <span className="aie-refs__label" title={r.source.url || r.source.title || ''}>
                                {r.source.title || (r.source.type === 'link' ? r.source.platform || 'Link' : 'Uploaded video')}
                            </span>
                            <button
                                className="ke-icon-btn"
                                title={refs.length === 1 ? 'A template needs at least one reference' : 'Remove this reference (the template is recalculated)'}
                                disabled={refs.length === 1}
                                onClick={() => removeReference(style.id, r.id).catch((e) => notify((e as Error).message, 'error'))}
                            >
                                <X size={13} />
                            </button>
                        </li>
                    ))}
                </ul>
            ) : null}
        </div>
    );
}

/**
 * Finished edits from the last day. If the tab crashed or was closed while an edit ran, the result
 * is still on the server: choose the same footage and load it here instead of editing again.
 */
function RecentEdits() {
    const recover = useAiEditStore((s) => s.recover);
    const notify = useUiStore((s) => s.notify);
    const [open, setOpen] = useState(false);
    const [items, setItems] = useState<Awaited<ReturnType<typeof aiEditApi.recentEdits>> | null>(null);
    const [busy, setBusy] = useState<string | null>(null);

    useEffect(() => {
        if (!open || items) return;
        aiEditApi
            .recentEdits()
            .then(setItems)
            .catch(() => setItems([]));
    }, [open, items]);

    const load = async (id: string) => {
        setBusy(id);
        try {
            await recover(id);
        } catch (error) {
            notify((error as Error).message, 'error');
        } finally {
            setBusy(null);
        }
    };

    return (
        <details className="aie-recent" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
            <summary>
                <History size={13} /> Load a recent edit
            </summary>
            {!items ? (
                <p className="ke-muted">
                    <Loader2 size={12} className="ke-spin" /> Loading…
                </p>
            ) : items.length ? (
                <ul>
                    {items.map((j) => (
                        <li key={j.id}>
                            <span>
                                <strong>{j.styleName}</strong>
                                <span className="ke-muted">
                                    {new Date(j.createdAt).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}
                                    {j.clips > 1 ? ` · ${j.clips} clips` : ''}
                                </span>
                            </span>
                            <button className="ke-btn ke-btn--sm" disabled={!!busy} onClick={() => load(j.id)}>
                                {busy === j.id ? <Loader2 size={13} className="ke-spin" /> : null} Load
                            </button>
                        </li>
                    ))}
                </ul>
            ) : (
                <p className="ke-muted">No finished edits in the last day.</p>
            )}
            <p className="ke-note">For an edit that finished after the tab closed or crashed. Choose the same footage above first; it loads without editing again.</p>
        </details>
    );
}

export function AiEditStudio() {
    const { plan: userPlan } = useAuth();
    const store = useAiEditStore();
    const { open, close, presets, styles, selectedId, footageId, extraFootageIds, finish, options, setOptions, edit, runEdit, cancelEdit, plan, apply, reset, updateStyle } = store;
    const items = useMediaStore((s) => s.items);
    const notify = useUiStore((s) => s.notify);
    const setExportOpen = useUiStore((s) => s.setExportOpen);
    const [renaming, setRenaming] = useState<string | null>(null);
    const [applying, setApplying] = useState(false);

    useEffect(() => {
        if (!open) return undefined;
        const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [open, close]);

    if (!open) return null;

    const style = [...styles, ...presets].find((s) => s.id === selectedId) || null;
    const isSaved = !!style && styles.some((s) => s.id === style.id);
    const videos = items.filter((i) => i.type === 'video');
    const footage = videos.find((v) => v.id === footageId) || null;
    const locked = userPlan === 'starter';
    const clipCount = footage ? 1 + extraFootageIds.filter((id) => id !== footageId).length : 0;

    const previewFirst = async () => {
        if (applying) return;
        setApplying(true);
        try {
            const notes = await store.startPreview();
            if (notes.length) notify(notes.join(' '), 'info');
        } catch (e) {
            notify((e as Error).message, 'error');
        } finally {
            setApplying(false);
        }
    };

    const openInEditor = async (thenExport = false) => {
        if (applying) return;
        setApplying(true);
        try {
            const notes = await apply();
            close();
            notify(['AI edit applied. Everything is on the timeline to fine-tune (undo with Ctrl+Z).', ...notes].join(' '), notes.length ? 'info' : 'success');
            if (thenExport) setExportOpen(true);
        } catch (e) {
            notify((e as Error).message, 'error');
        } finally {
            setApplying(false);
        }
    };

    return (
        <div className="ke-modal aie" role="dialog" aria-modal="true" aria-label="AI Edit">
            <div className="aie__card">
                <header className="aie__head">
                    <div>
                        <h3>
                            <Wand2 size={17} /> AI Edit
                        </h3>
                        <p>Edit your footage the way your favourite videos are edited. You can fine-tune everything in the editor afterwards.</p>
                    </div>
                    <button className="ke-icon-btn" onClick={close} title="Close (Esc)">
                        <X size={17} />
                    </button>
                </header>

                {locked ? (
                    <div className="ke-alert">AI Edit is part of the paid plans. Upgrade under Billing to have your footage edited in your style.</div>
                ) : null}

                <div className="aie__body">
                    <StylePanel />

                    <section className="aie-col aie-col--main">
                        {style ? (
                            <div className="aie-detail">
                                <div className="aie-detail__head">
                                    {renaming === style.id ? (
                                        <input
                                            className="ke-input"
                                            autoFocus
                                            defaultValue={style.name}
                                            onBlur={async (e) => {
                                                setRenaming(null);
                                                const name = e.target.value.trim();
                                                if (name && name !== style.name) await updateStyle(style.id, { name }).catch((err) => notify(err.message, 'error'));
                                            }}
                                            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                                        />
                                    ) : (
                                        <h4>
                                            {style.name}
                                            {isSaved ? (
                                                <button className="ke-icon-btn" title="Rename" onClick={() => setRenaming(style.id)}>
                                                    <PencilLine size={13} />
                                                </button>
                                            ) : null}
                                        </h4>
                                    )}
                                    <div className="aie-detail__sample">
                                        <CaptionSample style={style} />
                                    </div>
                                </div>
                                <p className="aie-detail__summary">{style.summary}</p>
                                <StyleFacts style={style} />
                                {isSaved ? <TemplateReferences style={style} /> : null}
                            </div>
                        ) : (
                            <p className="ke-muted">Pick or learn a style on the left.</p>
                        )}

                        <div className="aie-step">
                            <span className="aie-step__n">2</span>
                            <div>
                                <h4>Your footage</h4>
                                <p>One raw recording, or several vlog clips to cut and join into one video, with transitions and your music.</p>
                            </div>
                        </div>
                        <VlogClips />

                        <div className="aie-options">
                            <div className="aie-options__row">
                                <span>Format</span>
                                <div className="ke-seg ke-seg--text">
                                    {(['auto', '9:16', '16:9', '1:1'] as const).map((r) => (
                                        <button key={r} className={options.ratio === r ? 'is-active' : ''} onClick={() => setOptions({ ratio: r })}>
                                            {r === 'auto' ? `Style (${style?.format.ratio || '—'})` : r}
                                        </button>
                                    ))}
                                </div>
                            </div>
                            <div className="aie-options__row">
                                <span>Edit</span>
                                <div className="ke-seg ke-seg--text">
                                    <button className={options.mode === 'full' ? 'is-active' : ''} onClick={() => setOptions({ mode: 'full' })}>
                                        Full video
                                    </button>
                                    <button className={options.mode === 'highlights' ? 'is-active' : ''} onClick={() => setOptions({ mode: 'highlights' })}>
                                        Best moment
                                    </button>
                                </div>
                                {options.mode === 'highlights' ? (
                                    <div className="ke-seg ke-seg--text">
                                        {([30, 60, 90] as const).map((t) => (
                                            <button key={t} className={options.targetSeconds === t ? 'is-active' : ''} onClick={() => setOptions({ targetSeconds: t })}>
                                                {t}s
                                            </button>
                                        ))}
                                    </div>
                                ) : null}
                            </div>
                            {options.mode === 'highlights' ? (
                                <input className="ke-input" value={options.focus} onChange={(e) => setOptions({ focus: e.target.value })} placeholder="Optional: what the moment should be about" />
                            ) : null}
                            <div className="aie-options__row">
                                <span>Language</span>
                                <select
                                    className="ke-select aie-language"
                                    value={options.language}
                                    onChange={(e) => {
                                        setOptions({ language: e.target.value });
                                        rememberLanguage(e.target.value);
                                    }}
                                    aria-label="Spoken language"
                                    title="What language people speak in the footage. Choosing it makes transcription faster and stops wrong guesses."
                                >
                                    {SPOKEN_LANGUAGES.map((l) => (
                                        <option key={l.code} value={l.code}>
                                            {l.label}
                                        </option>
                                    ))}
                                </select>
                                {options.language === 'auto' ? <span className="ke-muted aie-language__hint">Pick the language for faster, more accurate captions.</span> : null}
                            </div>
                            <div className="aie-options__row">
                                <span>Layout</span>
                                <div className="ke-seg ke-seg--text">
                                    <button className={options.layout === 'style' ? 'is-active' : ''} onClick={() => setOptions({ layout: 'style' })} title="Use the layout the style was learned with">
                                        Style ({LAYOUT_LABELS[style?.layout?.mode || 'track']})
                                    </button>
                                    {(Object.keys(LAYOUT_LABELS) as LayoutMode[]).map((m) => (
                                        <button key={m} className={options.layout === m ? 'is-active' : ''} onClick={() => setOptions({ layout: m })} title={LAYOUT_HINTS[m]}>
                                            {LAYOUT_LABELS[m]}
                                        </button>
                                    ))}
                                </div>
                            </div>
                            <div className="aie-groups">
                                {TOGGLE_GROUPS.map((g) => (
                                    <fieldset key={g.title} className="aie-group">
                                        <legend>{g.title}</legend>
                                        {g.items.map((t) => (
                                            <Toggle key={t.key} on={!!options[t.key]} onChange={(v) => setOptions({ [t.key]: v } as Partial<EditOptions>)} label={t.label} hint={t.hint} />
                                        ))}
                                    </fieldset>
                                ))}
                            </div>
                        </div>

                        <div className="aie-step">
                            <span className="aie-step__n">3</span>
                            <div>
                                <h4>Edit</h4>
                                <p>Long footage takes a while: transcription and face tracking run on the server.</p>
                            </div>
                        </div>

                        {edit.running ? (
                            <div className="ke-progress-card">
                                <div className="ke-progress-card__row">
                                    <Loader2 size={14} className="ke-spin" />
                                    <span>{edit.stage || 'Working'}…</span>
                                    <span className="ke-mono">{edit.progress}%</span>
                                    <button className="ke-btn ke-btn--ghost ke-btn--sm" onClick={cancelEdit}>
                                        Cancel
                                    </button>
                                </div>
                                <div className="ke-bar">
                                    <div style={{ width: `${edit.progress}%` }} />
                                </div>
                            </div>
                        ) : plan ? (
                            <div className="aie-result">
                                <div className="aie-result__head">
                                    <CheckCircle2 size={18} className="ke-ok" />
                                    <strong>
                                        Edited: {formatDuration(plan.sourceDuration)} → {formatDuration(plan.duration)}
                                    </strong>
                                </div>
                                <ul>
                                    <li>{plan.summary.cuts} cuts, {formatDuration(plan.summary.removedSec)} of pauses and filler removed</li>
                                    {plan.summary.clips && plan.summary.clips > 1 ? (
                                        <li>
                                            {plan.summary.clips} clips joined{finish.transition !== 'none' ? ' with transitions' : ''}
                                            {finish.musicId ? ', with your music' : ''}
                                        </li>
                                    ) : finish.musicId ? (
                                        <li>With your music</li>
                                    ) : null}
                                    {plan.summary.punchIns ? <li>{plan.summary.punchIns} punch-in zooms{plan.summary.speakers > 1 ? `, following ${plan.summary.speakers} speakers` : ''}</li> : null}
                                    {plan.summary.captions ? <li>{plan.summary.captions} captions</li> : null}
                                    {plan.summary.hookTitle ? <li>Hook: “{plan.summary.hookTitle}”</li> : null}
                                    {plan.summary.coldOpenSec ? <li>{plan.summary.coldOpenSec.toFixed(0)}s cold open</li> : null}
                                    {plan.summary.callouts ? <li>{plan.summary.callouts} keyword callouts</li> : null}
                                    {plan.summary.graded ? <li>Colour matched to the style</li> : null}
                                    {plan.summary.retakes ? <li>{plan.summary.retakes} retake{plan.summary.retakes === 1 ? '' : 's'} and false start{plan.summary.retakes === 1 ? '' : 's'} removed ({formatDuration(plan.summary.retakeSec || 0)})</li> : null}
                                    {plan.broll?.length ? <li>{plan.broll.length} B-roll cutaway{plan.broll.length === 1 ? '' : 's'}: {[...new Set(plan.broll.map((b) => b.query))].slice(0, 4).join(', ')}</li> : null}
                                    {plan.sfx?.cues.length ? <li>{plan.sfx.cues.length} sound effects</li> : null}
                                    {plan.summary.transitions ? <li>{plan.summary.transitions} transition{plan.summary.transitions === 1 ? '' : 's'} at jumps</li> : null}
                                    {plan.summary.split ? <li>Split screen on {plan.summary.split} shot{plan.summary.split === 1 ? '' : 's'} with two people</li> : null}
                                    {plan.summary.fit ? <li>Full-frame layout over a blurred background</li> : null}
                                    {plan.notes?.map((n) => (
                                        <li key={n} className="aie-result__note">{n}</li>
                                    ))}
                                    {plan.highlight ? <li>Best moment: “{plan.highlight.title}”</li> : null}
                                </ul>
                                <div className="aie-result__actions">
                                    <button className="ke-btn ke-btn--primary" onClick={previewFirst} disabled={applying}>
                                        <Play size={14} /> {applying ? 'Adding B-roll and sounds…' : 'Preview the edit'}
                                    </button>
                                    <button className="ke-btn" onClick={() => openInEditor(false)} disabled={applying}>
                                        <PencilLine size={14} /> Apply now
                                    </button>
                                    <button className="ke-btn" onClick={() => openInEditor(true)} disabled={applying}>
                                        <Download size={14} /> Apply and export
                                    </button>
                                    <button className="ke-btn ke-btn--ghost" onClick={reset}>
                                        Start over
                                    </button>
                                </div>
                                <p className="ke-note">Preview plays the edit on your timeline first; keep it or put everything back. Applying replaces the main track, caption tracks and the AI B-roll, layout and sound-effect tracks; your other tracks stay. Undo with Ctrl+Z.</p>
                            </div>
                        ) : (
                            <>
                            <button
                                className="ke-btn ke-btn--primary ke-btn--block aie-run"
                                disabled={locked || !style || !footage}
                                onClick={() => runEdit().catch((e) => notify(e.message, 'error'))}
                            >
                                <Sparkles size={15} /> {!footage ? 'Choose footage to edit' : clipCount > 1 ? `Edit ${clipCount} clips into one vlog` : `Edit “${footage.name}” in this style`}
                            </button>
                            <RecentEdits />
                            </>
                        )}
                        {edit.error ? <div className="ke-alert ke-alert--error">{edit.error}</div> : null}
                    </section>
                </div>
            </div>
        </div>
    );
}
