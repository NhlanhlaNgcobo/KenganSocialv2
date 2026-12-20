import { useEffect, useRef, useState } from 'react';
import { Film, Link2, Loader2, Plus, Sparkles, Trash2, Upload, X } from 'lucide-react';
import { previewFont } from '../../constants';
import type { StyleProfile } from '../../lib/ai-edit';
import { useAiEditStore, type PendingReference } from '../../stores/ai-edit-store';
import { confirmDialog } from '../../../lib/dialogs';

const LOOK_SWATCH: Record<string, string> = {
    natural: 'linear-gradient(135deg,#c9a27e,#6b8fa8)',
    warm: 'linear-gradient(135deg,#f0a35e,#b0624a)',
    cool: 'linear-gradient(135deg,#5e8ef0,#2f4f7a)',
    punchy: 'linear-gradient(135deg,#ff5d73,#ffc533,#28c76f)',
    muted: 'linear-gradient(135deg,#a7a29a,#6f7680)',
    mono: 'linear-gradient(135deg,#f2f2f2,#1d1d1d)',
    contrasty: 'linear-gradient(135deg,#111,#e9e2d0)',
};

/** A sample caption drawn in the style's font, colours and treatment. */
export function CaptionSample({ style }: { style: StyleProfile }) {
    const c = style.captions;
    if (!c.enabled) return <span className="ke-muted">No captions</span>;
    const words = ['this', 'is', 'how', 'it', 'looks', 'on', 'screen'].slice(0, Math.max(1, c.wordsPerCaption));
    const text = c.uppercase ? words.join(' ').toUpperCase() : words.join(' ').replace(/^./, (x) => x.toUpperCase());
    const last = text.split(' ').pop();
    const head = text.slice(0, text.length - (last?.length || 0));
    return (
        <span
            className="aie-caption-sample"
            style={{
                fontFamily: previewFont(c.font),
                color: c.color,
                background: c.background ? 'rgba(0,0,0,0.62)' : 'transparent',
                WebkitTextStroke: c.outline ? '3px #000' : undefined,
                paintOrder: 'stroke fill',
            }}
        >
            {head}
            <span style={{ color: c.highlight || c.color }}>{last}</span>
        </span>
    );
}

const TRANSITION_NAMES: Record<string, string> = { fade: 'dissolve', fadeblack: 'dip to black', fadewhite: 'dip to white', flash: 'flash', 'ks-whip-carry': 'whip' };
const LAYOUT_NAMES: Record<string, string> = { auto: 'split for two people, else follow face', track: 'follow face', split: 'split speakers', fit: 'full frame over blur' };
const transitionNames = (mix: Record<string, number | undefined>) =>
    Object.entries(mix)
        .sort((a, b) => (b[1] || 0) - (a[1] || 0))
        .map(([k]) => TRANSITION_NAMES[k] || k)
        .slice(0, 2)
        .join(' + ');

export function StyleFacts({ style }: { style: StyleProfile }) {
    const c = style.captions;
    return (
        <div className="aie-facts">
            <div>
                <span>Format</span>
                <strong>{style.format.ratio}</strong>
            </div>
            <div>
                <span>Pacing</span>
                <strong>
                    {style.pacing.label} · cuts pauses over {style.pacing.maxPauseSec.toFixed(2)}s
                </strong>
            </div>
            <div>
                <span>Zooms</span>
                <strong>{style.zooms.punchIns ? `punch-in ~${Math.round(style.zooms.perMinute)}×/min` : style.zooms.slowZoom ? 'slow push-ins' : 'none'}</strong>
            </div>
            <div>
                <span>Colour</span>
                <strong className="aie-look">
                    <i style={{ background: LOOK_SWATCH[style.color.look] || LOOK_SWATCH.natural }} /> {style.color.look}
                    {style.color.stats ? ' · matched to reference' : ''}
                </strong>
            </div>
            <div>
                <span>Captions</span>
                <strong>{c.enabled ? `${c.wordsPerCaption} words · ${c.y < 0.4 ? 'top' : c.y < 0.75 ? 'middle' : 'bottom'} · ${c.font}` : 'off'}</strong>
            </div>
            <div>
                <span>Hook</span>
                <strong>{[style.hook.title && 'title', style.hook.coldOpen && 'cold open', style.callouts.enabled && 'keyword callouts'].filter(Boolean).join(' · ') || 'none'}</strong>
            </div>
            {style.broll ? (
                <div>
                    <span>B-roll</span>
                    <strong>{style.broll.enabled ? `cutaways ~${style.broll.perMinute}×/min · ${style.broll.clipSec}s each` : 'none'}</strong>
                </div>
            ) : null}
            {style.sfx ? (
                <div>
                    <span>Sound effects</span>
                    <strong>{style.sfx.enabled ? `~${style.sfx.perMinute}×/min${style.sfx.estimated ? ' (estimated)' : ''}` : 'none'}</strong>
                </div>
            ) : null}
            {style.transitions ? (
                <div>
                    <span>Transitions</span>
                    <strong>{style.transitions.enabled ? `${transitionNames(style.transitions.mix)} ~${style.transitions.perMinute}×/min · ${style.transitions.durationSec}s` : 'hard cuts'}</strong>
                </div>
            ) : null}
            {style.layout ? (
                <div>
                    <span>Layout</span>
                    <strong>{LAYOUT_NAMES[style.layout.mode] || 'follow face'}</strong>
                </div>
            ) : null}
        </div>
    );
}

function StyleItem({ style, selected, onSelect, onDelete }: { style: StyleProfile; selected: boolean; onSelect: () => void; onDelete?: () => void }) {
    const refs = style.references?.length || 0;
    const origin =
        style.source?.type === 'preset'
            ? 'Built-in'
            : refs
              ? `v${style.version || 1} · ${refs} reference${refs === 1 ? '' : 's'}`
              : style.source?.title || (style.source?.type === 'link' ? 'From a link' : 'From an upload');
    return (
        <div className={`aie-style ${selected ? 'is-selected' : ''}`} role="button" tabIndex={0} onClick={onSelect} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && onSelect()}>
            <div className="aie-style__thumb">{style.thumbnail ? <img src={style.thumbnail} alt="" /> : style.source?.type === 'preset' ? <Sparkles size={18} /> : <Film size={18} />}</div>
            <div className="aie-style__body">
                <strong>{style.name}</strong>
                <span>
                    {origin} · {style.format.ratio}
                </span>
            </div>
            {onDelete ? (
                <button
                    className="ke-icon-btn aie-style__delete"
                    title="Delete this template"
                    onClick={(e) => {
                        e.stopPropagation();
                        void confirmDialog(`Delete the template “${style.name}”? Edits already made with it stay as they are.`, { confirmLabel: 'Delete', danger: true }).then((ok) => ok && onDelete());
                    }}
                >
                    <Trash2 size={14} />
                </button>
            ) : null}
        </div>
    );
}

const MAX_REFERENCES = 10;
const isLink = (v: string) => /^https?:\/\/\S+\.\S+/i.test(v.trim());

/**
 * Template builder: a name and any mix of uploaded edited videos and links. Each reference is
 * measured (cuts, pauses, zooms, colour, captions, hook) and the template combines them.
 * With `builderTarget` set it adds references to that saved template instead.
 */
function TemplateBuilder() {
    const { styles, analysis, learn, cancelAnalysis, builderTarget, setBuilderTarget } = useAiEditStore();
    const target = styles.find((s) => s.id === builderTarget) || null;
    const room = MAX_REFERENCES - (target?.references?.length || (target ? 1 : 0));
    const [name, setName] = useState('');
    const [link, setLink] = useState('');
    const [pending, setPending] = useState<PendingReference[]>([]);
    const fileInput = useRef<HTMLInputElement>(null);

    useEffect(() => setPending([]), [builderTarget]);

    const add = (refs: PendingReference[]) => setPending((list) => [...list, ...refs].slice(0, room));
    const addLink = () => {
        if (!isLink(link)) return;
        add([{ url: link.trim() }]);
        setLink('');
    };
    const submit = async () => {
        const references = link.trim() && isLink(link) ? [...pending, { url: link.trim() }] : pending;
        if (!references.length) return;
        setLink('');
        const { failed } = await learn({ name: target ? undefined : name.trim() || undefined, templateId: target?.id, references });
        if (!failed.length) {
            setPending([]);
            setName('');
        } else {
            // Keep only the ones that failed, to retry or remove.
            const bad = new Set(failed.map((f) => f.label));
            setPending(references.filter((r) => bad.has(r.file ? r.file.name : r.url || '')));
        }
    };
    const count = pending.length + (link.trim() && isLink(link) ? 1 : 0);

    return (
        <div className="aie-learn">
            {target ? (
                <div className="aie-learn__target">
                    <span>
                        Adding references to <strong>{target.name}</strong>
                    </span>
                    <button className="ke-btn ke-btn--ghost ke-btn--sm" onClick={() => setBuilderTarget(null)} disabled={analysis.running}>
                        New template instead
                    </button>
                </div>
            ) : (
                <label className="aie-field">
                    <span>Template name</span>
                    <input className="ke-input" value={name} maxLength={48} onChange={(e) => setName(e.target.value)} placeholder="e.g. Podcast v2" disabled={analysis.running} />
                </label>
            )}

            <div className="aie-learn__row">
                <input
                    className="ke-input"
                    value={link}
                    onChange={(e) => setLink(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && addLink()}
                    placeholder="Paste a link: YouTube, TikTok, Instagram, Facebook"
                    disabled={analysis.running || pending.length >= room}
                />
                <button className="ke-btn" onClick={addLink} disabled={analysis.running || !isLink(link) || pending.length >= room} title="Add this link">
                    <Plus size={14} />
                </button>
            </div>
            <input
                ref={fileInput}
                type="file"
                accept="video/*"
                multiple
                hidden
                onChange={(e) => {
                    add(Array.from(e.target.files || []).map((file) => ({ file })));
                    e.target.value = '';
                }}
            />
            <button className="ke-btn ke-btn--block" onClick={() => fileInput.current?.click()} disabled={analysis.running || pending.length >= room}>
                <Upload size={14} /> Upload edited videos
            </button>

            {pending.length ? (
                <ul className="aie-pending">
                    {pending.map((r, i) => (
                        <li key={`${r.url || r.file?.name}-${i}`}>
                            {r.file ? <Film size={13} /> : <Link2 size={13} />}
                            <span title={r.url || r.file?.name}>{r.file ? r.file.name : r.url}</span>
                            <button className="ke-icon-btn" onClick={() => setPending((list) => list.filter((_, j) => j !== i))} disabled={analysis.running} title="Remove">
                                <X size={12} />
                            </button>
                        </li>
                    ))}
                </ul>
            ) : null}

            {analysis.running ? (
                <div className="ke-progress-card">
                    <div className="ke-progress-card__row">
                        <Loader2 size={14} className="ke-spin" />
                        <span>{analysis.stage || 'Working'}…</span>
                        <button className="ke-btn ke-btn--ghost ke-btn--sm" onClick={cancelAnalysis} title="Stop after this reference">
                            <X size={13} />
                        </button>
                    </div>
                    <div className="ke-bar">
                        <div style={{ width: `${analysis.progress}%` }} />
                    </div>
                </div>
            ) : (
                <button className="ke-btn ke-btn--primary ke-btn--block" onClick={submit} disabled={!count}>
                    <Sparkles size={14} />{' '}
                    {target
                        ? `Add ${count || ''} reference${count === 1 ? '' : 's'} to ${target.name}`
                        : count > 1
                          ? `Learn template from ${count} references`
                          : 'Learn template'}
                </button>
            )}
            {analysis.error ? <div className="ke-alert ke-alert--error">{analysis.error}</div> : null}
            <p className="ke-note">
                Add a few videos edited the way you like (up to {MAX_REFERENCES}); the template takes what they have in common. If a link can’t be downloaded,
                save the video and upload it. References are only measured, then deleted.
            </p>
        </div>
    );
}

/** Step 1: learn a template from references, or pick a saved or built-in one. */
export function StylePanel() {
    const { presets, styles, selectedId, select, removeStyle, loadError, loaded } = useAiEditStore();

    return (
        <section className="aie-col aie-col--styles">
            <div className="aie-step">
                <span className="aie-step__n">1</span>
                <div>
                    <h4>Choose a template</h4>
                    <p>Show us videos edited the way you like. We measure their cuts, pauses, zooms, colour, captions and hook, and save it as a template.</p>
                </div>
            </div>

            <TemplateBuilder />

            {loadError ? <div className="ke-alert ke-alert--error">{loadError}</div> : null}
            {!loaded && !loadError ? (
                <p className="ke-muted">
                    <Loader2 size={13} className="ke-spin" /> Loading templates…
                </p>
            ) : null}

            {styles.length ? (
                <div className="aie-list">
                    <h5>Your templates</h5>
                    {styles.map((s) => (
                        <StyleItem key={s.id} style={s} selected={selectedId === s.id} onSelect={() => select(s.id)} onDelete={() => removeStyle(s.id)} />
                    ))}
                </div>
            ) : null}
            {presets.some((s) => s.category === 'podcast') ? (
                <div className="aie-list">
                    <h5>Podcasts & interviews</h5>
                    {presets
                        .filter((s) => s.category === 'podcast')
                        .map((s) => (
                            <StyleItem key={s.id} style={s} selected={selectedId === s.id} onSelect={() => select(s.id)} />
                        ))}
                </div>
            ) : null}
            <div className="aie-list">
                <h5>Built-in styles</h5>
                {presets
                    .filter((s) => s.category !== 'podcast')
                    .map((s) => (
                        <StyleItem key={s.id} style={s} selected={selectedId === s.id} onSelect={() => select(s.id)} />
                    ))}
            </div>
        </section>
    );
}
