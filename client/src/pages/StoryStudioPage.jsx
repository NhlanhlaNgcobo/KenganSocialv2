import { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient } from '../lib/api';

/**
 * Story Studio: 1-minute vertical short dramas and video ads.
 * Write (AI draft + editor review) → edit scene cards (lock, regenerate one scene) → make the video.
 */
const WPS = 2.6; // spoken words per second (matches the server's estimate)
const MAX_CLIP = 15; // seconds of one clip a scene can use (matches the server)
const clipSeconds = (asset, library) => {
    const a = asset && library?.find((x) => x.id === asset.id);
    if (!a || a.kind !== 'video') return 0;
    const end = asset.end ?? a.duration;
    return Math.max(0, Math.min(MAX_CLIP, Math.min(end, a.duration) - (asset.start || 0)));
};
const sceneSeconds = (s, library) => {
    const words = s.lines.reduce((n, l) => n + (l.text.match(/\S+/g) || []).length, 0);
    const reading = s.onScreen ? (s.onScreen.match(/\S+/g) || []).length / 3 : 0;
    return Math.max(2, words / WPS + Math.max(0, s.lines.length - 1) * 0.3 + 0.6, reading, clipSeconds(s.asset, library));
};
const total = (board, library) => (board ? board.scenes.reduce((n, s) => n + sceneSeconds(s, library), 0) : 0);
const fmtSec = (x) => `${Math.round(x * 10) / 10} s`;

const EMPTY_DRAMA = { premise: '', genre: 'revenge', episode: 1, previously: '', seconds: 60, characters: [{ name: '', look: '', voice: 'af_heart' }, { name: '', look: '', voice: 'am_adam' }] };
const EMPTY_AD = { product: '', whatItDoes: '', audience: '', offer: '', cta: 'Shop now', framework: 'pas', seconds: 30, tone: '' };

function Field({ label, children, wide }) {
    return (
        <label style={{ display: 'grid', gap: 4, gridColumn: wide ? '1 / -1' : undefined }}>
            <span className="text-muted" style={{ fontSize: 13 }}>{label}</span>
            {children}
        </label>
    );
}

/** The workspace's own images and clips: upload, describe, delete. */
function MediaLibrary({ library, reload, setError }) {
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState('');
    const inputRef = useRef(null);
    const upload = async (files) => {
        setBusy(true);
        setError('');
        try {
            for (const file of files) {
                const form = new FormData();
                form.append('file', file);
                form.append('name', file.name.replace(/\.[^.]+$/, ''));
                form.append('note', note);
                await apiClient('/story/assets', { method: 'POST', body: form });
            }
            setNote('');
            await reload();
        } catch (err) {
            setError(err?.message || 'Upload failed.');
        } finally {
            setBusy(false);
            if (inputRef.current) inputRef.current.value = '';
        }
    };
    const act = async (fn) => {
        setError('');
        try {
            await fn();
            await reload();
        } catch (err) {
            setError(err?.message || 'That did not work.');
        }
    };
    return (
        <section className="card" aria-labelledby="story-media-title" style={{ display: 'grid', gap: 10 }}>
            <div>
                <strong id="story-media-title">Your media</strong>
                <p className="text-muted" style={{ margin: '4px 0 0', fontSize: 13 }}>Product photos, your place, your people, your clips. Scenes can use them instead of AI pictures, and clips are trimmed and stitched into the video. Add a short note so the AI knows what each one shows.</p>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <input className="input" style={{ flex: '1 1 240px' }} maxLength={160} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note for the next upload, e.g. product front, white background" aria-label="Note for the upload" />
                <input ref={inputRef} type="file" accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm" multiple hidden onChange={(e) => e.target.files?.length && upload([...e.target.files])} />
                <button type="button" className="btn btn-primary" disabled={busy} onClick={() => inputRef.current?.click()}>{busy ? 'Uploading…' : 'Upload images or clips'}</button>
                <span className="text-muted" style={{ fontSize: 12 }}>Images up to 15 MB · clips up to 3 min / 300 MB</span>
            </div>
            {library.length ? (
                <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))' }}>
                    {library.map((a) => (
                        <li key={a.id} className="card" style={{ padding: 8, display: 'grid', gap: 6 }}>
                            <div style={{ position: 'relative', aspectRatio: '9 / 16', background: '#111', borderRadius: 8, overflow: 'hidden' }}>
                                {a.posterUrl ? <img src={a.posterUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : null}
                                <span className="badge" style={{ position: 'absolute', left: 6, top: 6 }}>{a.kind === 'video' ? `▶ ${fmtSec(a.duration)}` : 'Photo'}</span>
                            </div>
                            <input className="input" maxLength={80} defaultValue={a.name} aria-label="Name" onBlur={(e) => e.target.value !== a.name && act(() => apiClient(`/story/assets/${a.id}`, { method: 'PATCH', body: JSON.stringify({ name: e.target.value }) }))} />
                            <input className="input" maxLength={160} defaultValue={a.note} placeholder="What it shows" aria-label="Note" onBlur={(e) => e.target.value !== a.note && act(() => apiClient(`/story/assets/${a.id}`, { method: 'PATCH', body: JSON.stringify({ note: e.target.value }) }))} />
                            <button type="button" className="btn btn-sm" onClick={() => window.confirm(`Delete ${a.name}? Scenes using it will get a generated picture instead.`) && act(() => apiClient(`/story/assets/${a.id}`, { method: 'DELETE' }))}>Delete</button>
                        </li>
                    ))}
                </ul>
            ) : null}
        </section>
    );
}

function NewProject({ options, library, onCreated, setError }) {
    const [useMedia, setUseMedia] = useState([]);
    const [kind, setKind] = useState('drama');
    const [drama, setDrama] = useState(EMPTY_DRAMA);
    const [ad, setAd] = useState(EMPTY_AD);
    const [busy, setBusy] = useState(false);
    const submit = async (e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
            const base = kind === 'drama' ? { kind, ...drama, characters: drama.characters.filter((c) => c.name.trim()) } : { kind, ...ad };
            const body = { ...base, assetIds: useMedia };
            const res = await apiClient('/story', { method: 'POST', body: JSON.stringify(body) });
            onCreated(res.id);
        } catch (err) {
            setError(err?.message || 'Could not start writing.');
        } finally {
            setBusy(false);
        }
    };
    const setChar = (i, patch) => setDrama({ ...drama, characters: drama.characters.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
    const framework = options?.frameworks?.find((f) => f.id === ad.framework);
    return (
        <section className="card">
            <div role="tablist" style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
                {[['drama', 'Short drama'], ['ad', 'Video ad']].map(([id, label]) => (
                    <button key={id} role="tab" aria-selected={kind === id} className={`btn ${kind === id ? 'btn-primary' : ''}`} onClick={() => setKind(id)} type="button">{label}</button>
                ))}
            </div>
            <form onSubmit={submit} style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
                {kind === 'drama' ? (
                    <>
                        <Field label="Story premise" wide>
                            <textarea className="input" rows={3} required minLength={10} maxLength={600} value={drama.premise} onChange={(e) => setDrama({ ...drama, premise: e.target.value })} placeholder="A maid discovers the billionaire she works for is the man who ruined her family…" />
                        </Field>
                        <Field label="Genre">
                            <select className="input" value={drama.genre} onChange={(e) => setDrama({ ...drama, genre: e.target.value })}>
                                {(options?.genres || []).map((g) => <option key={g} value={g}>{g}</option>)}
                            </select>
                        </Field>
                        <Field label="Episode">
                            <input className="input" type="number" min={1} max={99} value={drama.episode} onChange={(e) => setDrama({ ...drama, episode: e.target.value })} />
                        </Field>
                        <Field label={`Length: ${drama.seconds} s`}>
                            <input type="range" min={30} max={60} step={5} value={drama.seconds} onChange={(e) => setDrama({ ...drama, seconds: Number(e.target.value) })} />
                        </Field>
                        <Field label="Previously (optional, for episode 2+)" wide>
                            <input className="input" maxLength={400} value={drama.previously} onChange={(e) => setDrama({ ...drama, previously: e.target.value })} />
                        </Field>
                        <div style={{ gridColumn: '1 / -1', display: 'grid', gap: 8 }}>
                            <span className="text-muted" style={{ fontSize: 13 }}>Cast (optional — leave empty and the AI creates them)</span>
                            {drama.characters.map((c, i) => (
                                <div key={i} style={{ display: 'grid', gap: 8, gridTemplateColumns: 'minmax(100px,1fr) minmax(160px,2fr) minmax(140px,1fr)' }}>
                                    <input className="input" placeholder="Name" maxLength={40} value={c.name} onChange={(e) => setChar(i, { name: e.target.value })} aria-label={`Character ${i + 1} name`} />
                                    <input className="input" placeholder="Look: age, hair, clothes" maxLength={200} value={c.look} onChange={(e) => setChar(i, { look: e.target.value })} aria-label={`Character ${i + 1} look`} />
                                    <select className="input" value={c.voice} onChange={(e) => setChar(i, { voice: e.target.value })} aria-label={`Character ${i + 1} voice`}>
                                        {(options?.voices || []).map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
                                    </select>
                                </div>
                            ))}
                            {drama.characters.length < 4 ? <div><button type="button" className="btn btn-sm" onClick={() => setDrama({ ...drama, characters: [...drama.characters, { name: '', look: '', voice: 'af_bella' }] })}>Add character</button></div> : null}
                        </div>
                    </>
                ) : (
                    <>
                        <Field label="Product">
                            <input className="input" required maxLength={80} value={ad.product} onChange={(e) => setAd({ ...ad, product: e.target.value })} />
                        </Field>
                        <Field label="Who it's for">
                            <input className="input" maxLength={200} value={ad.audience} onChange={(e) => setAd({ ...ad, audience: e.target.value })} placeholder="busy mums, gym beginners…" />
                        </Field>
                        <Field label="What it does (facts only — the ad won't invent claims)" wide>
                            <textarea className="input" rows={3} required minLength={10} maxLength={500} value={ad.whatItDoes} onChange={(e) => setAd({ ...ad, whatItDoes: e.target.value })} />
                        </Field>
                        <Field label="Ad style">
                            <select className="input" value={ad.framework} onChange={(e) => setAd({ ...ad, framework: e.target.value })}>
                                {(options?.frameworks || []).map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
                            </select>
                        </Field>
                        <Field label="Length">
                            <select className="input" value={ad.seconds} onChange={(e) => setAd({ ...ad, seconds: Number(e.target.value) })}>
                                {(options?.lengths || [15, 30, 45, 60]).map((s) => <option key={s} value={s}>{s} seconds</option>)}
                            </select>
                        </Field>
                        <Field label="Offer (optional)">
                            <input className="input" maxLength={120} value={ad.offer} onChange={(e) => setAd({ ...ad, offer: e.target.value })} />
                        </Field>
                        <Field label="Call to action">
                            <input className="input" maxLength={80} value={ad.cta} onChange={(e) => setAd({ ...ad, cta: e.target.value })} />
                        </Field>
                        {framework ? <p className="text-muted" style={{ gridColumn: '1 / -1', margin: 0 }}>{framework.guide}</p> : null}
                    </>
                )}
                {library.length ? (
                    <div style={{ gridColumn: '1 / -1', display: 'grid', gap: 6 }}>
                        <span className="text-muted" style={{ fontSize: 13 }}>Use your media (the AI places each where it fits)</span>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            {library.map((a) => {
                                const on = useMedia.includes(a.id);
                                return (
                                    <button key={a.id} type="button" className={`btn btn-sm ${on ? 'btn-primary' : ''}`} aria-pressed={on} onClick={() => setUseMedia(on ? useMedia.filter((x) => x !== a.id) : [...useMedia, a.id])}>
                                        {a.kind === 'video' ? '▶' : '🖼'} {a.name}
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                ) : null}
                <div style={{ gridColumn: '1 / -1' }}>
                    <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? 'Starting…' : kind === 'drama' ? 'Write the episode' : 'Write the ad'}</button>
                    <span className="text-muted" style={{ marginLeft: 12, fontSize: 13 }}>Uses 2 AI credits (draft + editor review)</span>
                </div>
            </form>
        </section>
    );
}

function SceneCard({ scene, index, board, library, onChange, onRegenerate, onRemove }) {
    const [instruction, setInstruction] = useState('');
    const speakers = [{ id: 'narrator', name: 'Narrator' }, ...board.characters];
    const setLine = (j, patch) => onChange({ ...scene, lines: scene.lines.map((l, k) => (k === j ? { ...l, ...patch } : l)) });
    return (
        <article className="card" style={{ display: 'grid', gap: 8, borderLeft: scene.locked ? '4px solid var(--accent-primary, #7c5cff)' : undefined }}>
            <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <strong>Scene {index + 1} <span className="text-muted" style={{ fontWeight: 400 }}>· ~{sceneSeconds(scene, library).toFixed(1)} s</span></strong>
                <div style={{ display: 'flex', gap: 6 }}>
                    <button type="button" className="btn btn-sm" aria-pressed={scene.locked} onClick={() => onChange({ ...scene, locked: !scene.locked })}>{scene.locked ? '🔒 Locked' : 'Lock'}</button>
                    <button type="button" className="btn btn-sm" onClick={onRemove} disabled={scene.locked} aria-label={`Remove scene ${index + 1}`}>Remove</button>
                </div>
            </header>
            {library.length ? (() => {
                const chosen = scene.asset && library.find((a) => a.id === scene.asset.id);
                const setAsset = (patch) => onChange({ ...scene, asset: patch === null ? null : { start: 0, end: null, audio: false, ...(scene.asset || {}), ...patch } });
                return (
                    <div style={{ display: 'grid', gap: 6, gridTemplateColumns: chosen?.kind === 'video' ? '64px 2fr 1fr 1fr auto' : '64px 1fr', alignItems: 'end' }}>
                        <div style={{ width: 64, aspectRatio: '9 / 16', background: '#111', borderRadius: 6, overflow: 'hidden' }}>
                            {chosen?.posterUrl ? <img src={chosen.posterUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : null}
                        </div>
                        <Field label="Picture">
                            <select className="input" disabled={scene.locked} value={chosen ? chosen.id : ''} onChange={(e) => setAsset(e.target.value ? { id: e.target.value, start: 0, end: null } : null)}>
                                <option value="">AI picture from the description</option>
                                {library.map((a) => <option key={a.id} value={a.id}>{a.kind === 'video' ? `▶ ${a.name} (${fmtSec(a.duration)})` : `🖼 ${a.name}`}</option>)}
                            </select>
                        </Field>
                        {chosen?.kind === 'video' ? (
                            <>
                                <Field label="From (s)"><input className="input" type="number" min={0} step={0.1} max={chosen.duration} disabled={scene.locked} value={scene.asset.start ?? 0} onChange={(e) => setAsset({ start: Math.max(0, Number(e.target.value) || 0) })} /></Field>
                                <Field label="To (s)"><input className="input" type="number" min={0} step={0.1} max={chosen.duration} disabled={scene.locked} value={scene.asset.end ?? ''} placeholder={String(Math.min(chosen.duration, (scene.asset.start || 0) + MAX_CLIP))} onChange={(e) => setAsset({ end: e.target.value === '' ? null : Number(e.target.value) })} /></Field>
                                <label style={{ display: 'flex', gap: 4, alignItems: 'center', fontSize: 13, paddingBottom: 8 }}>
                                    <input type="checkbox" disabled={scene.locked} checked={!!scene.asset.audio} onChange={(e) => setAsset({ audio: e.target.checked })} /> Clip sound
                                </label>
                            </>
                        ) : null}
                    </div>
                );
            })() : null}
            <Field label={scene.asset ? 'What we see (used if the media is missing)' : 'What we see'}>
                <textarea className="input" rows={2} maxLength={400} value={scene.visual} disabled={scene.locked} onChange={(e) => onChange({ ...scene, visual: e.target.value })} />
            </Field>
            <div style={{ display: 'grid', gap: 8, gridTemplateColumns: '1fr 1fr' }}>
                <Field label="Shot"><input className="input" maxLength={40} value={scene.shot} disabled={scene.locked} onChange={(e) => onChange({ ...scene, shot: e.target.value })} /></Field>
                <Field label="On-screen text"><input className="input" maxLength={80} value={scene.onScreen} disabled={scene.locked} onChange={(e) => onChange({ ...scene, onScreen: e.target.value })} /></Field>
            </div>
            {scene.lines.map((line, j) => (
                <div key={j} style={{ display: 'grid', gap: 6, gridTemplateColumns: 'minmax(110px, 1fr) 3fr auto' }}>
                    <select className="input" value={line.speaker} disabled={scene.locked} onChange={(e) => setLine(j, { speaker: e.target.value })} aria-label="Speaker">
                        {speakers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                    <input className="input" maxLength={220} value={line.text} disabled={scene.locked} onChange={(e) => setLine(j, { text: e.target.value })} aria-label="Line" />
                    <button type="button" className="btn btn-sm" disabled={scene.locked} onClick={() => onChange({ ...scene, lines: scene.lines.filter((_, k) => k !== j) })} aria-label="Remove line">✕</button>
                </div>
            ))}
            {!scene.locked ? (
                <>
                    {scene.lines.length < 6 ? <div><button type="button" className="btn btn-sm" onClick={() => onChange({ ...scene, lines: [...scene.lines, { speaker: speakers[1]?.id || 'narrator', text: '' }] })}>Add line</button></div> : null}
                    <div style={{ display: 'flex', gap: 6 }}>
                        <input className="input" style={{ flex: 1 }} maxLength={300} value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder="Rewrite this scene… e.g. more suspense, end on a slap" aria-label="Rewrite instruction" />
                        <button type="button" className="btn btn-sm" onClick={() => onRegenerate(instruction).then(() => setInstruction(''))}>Rewrite (1 credit)</button>
                    </div>
                </>
            ) : null}
        </article>
    );
}

function Editor({ project, options, library, reload, setError, setNotice }) {
    const [board, setBoard] = useState(project.board);
    const [dirty, setDirty] = useState(false);
    const update = (next) => {
        setBoard(next);
        setDirty(true);
    };
    const save = async () => {
        const res = await apiClient(`/story/${project.id}/board`, { method: 'PUT', body: JSON.stringify({ board }) });
        setBoard(res.board);
        setDirty(false);
        return res.board;
    };
    const act = async (fn, ok) => {
        setError('');
        setNotice('');
        try {
            await fn();
            if (ok) setNotice(ok);
            await reload();
        } catch (err) {
            setError(err?.message || 'That did not work.');
        }
    };
    const seconds = total(board, library);
    const render = project.render;
    const working = render?.status === 'queued' || render?.status === 'rendering';
    return (
        <section style={{ display: 'grid', gap: 12 }}>
            <div className="card" style={{ display: 'grid', gap: 8 }}>
                <input className="input" style={{ fontSize: 20, fontWeight: 600 }} maxLength={80} value={board.title} onChange={(e) => update({ ...board, title: e.target.value })} aria-label="Title" />
                {board.logline ? <p className="text-muted" style={{ margin: 0 }}>{board.logline}</p> : null}
                <p style={{ margin: 0 }}>
                    <strong style={{ color: seconds > 60 ? 'var(--danger, #e5484d)' : undefined }}>{seconds.toFixed(0)} s</strong> of 60 · {board.scenes.length} scenes
                    {board.review ? <> · editor score <strong>{board.review.score}/100</strong>{board.review.rewritten ? ' (weak scenes rewritten)' : ''}</> : null}
                </p>
                {board.review?.notes?.length ? <ul className="text-muted" style={{ margin: 0 }}>{board.review.notes.map((n, i) => <li key={i}>{n}</li>)}</ul> : null}
                {board.hooks?.length ? (
                    <div>
                        <span className="text-muted" style={{ fontSize: 13 }}>Alternative hooks — use one as the opening line:</span>
                        <ul style={{ margin: '4px 0 0' }}>
                            {board.hooks.map((h, i) => (
                                <li key={i}>
                                    {h}{' '}
                                    <button type="button" className="btn btn-sm" disabled={!board.scenes[0] || board.scenes[0].locked} onClick={() => {
                                        const first = board.scenes[0];
                                        const lines = first.lines.length ? [{ ...first.lines[0], text: h }, ...first.lines.slice(1)] : [{ speaker: 'narrator', text: h }];
                                        update({ ...board, scenes: [{ ...first, lines }, ...board.scenes.slice(1)] });
                                    }}>Use</button>
                                </li>
                            ))}
                        </ul>
                    </div>
                ) : null}
                {board.kind === 'drama' && board.cliffhanger ? <p style={{ margin: 0 }}><span className="text-muted">Cliffhanger:</span> {board.cliffhanger}</p> : null}
            </div>

            {board.characters.length ? (
                <div className="card" style={{ display: 'grid', gap: 8 }}>
                    <strong>Cast</strong>
                    {board.characters.map((c, i) => (
                        <div key={c.id} style={{ display: 'grid', gap: 6, gridTemplateColumns: 'minmax(90px,1fr) 3fr minmax(140px,1fr)' }}>
                            <strong style={{ alignSelf: 'center' }}>{c.name}</strong>
                            <input className="input" maxLength={240} value={c.look} onChange={(e) => update({ ...board, characters: board.characters.map((x, j) => (j === i ? { ...x, look: e.target.value } : x)) })} aria-label={`${c.name} look`} />
                            <select className="input" value={c.voice} onChange={(e) => update({ ...board, characters: board.characters.map((x, j) => (j === i ? { ...x, voice: e.target.value } : x)) })} aria-label={`${c.name} voice`}>
                                {(options?.voices || []).map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
                            </select>
                        </div>
                    ))}
                </div>
            ) : null}

            {board.scenes.map((scene, i) => (
                <SceneCard
                    key={scene.id}
                    library={library}
                    scene={scene}
                    index={i}
                    board={board}
                    onChange={(next) => update({ ...board, scenes: board.scenes.map((s) => (s.id === scene.id ? next : s)) })}
                    onRemove={() => update({ ...board, scenes: board.scenes.filter((s) => s.id !== scene.id) })}
                    onRegenerate={(instruction) => act(async () => {
                        if (dirty) await save();
                        await apiClient(`/story/${project.id}/scenes/${scene.id}/regenerate`, { method: 'POST', body: JSON.stringify({ instruction }) });
                    }, 'Scene rewritten.')}
                />
            ))}

            <div className="card" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', position: 'sticky', bottom: 8 }}>
                <button type="button" className="btn" disabled={!dirty} onClick={() => act(save, 'Saved.')}>Save changes</button>
                <button type="button" className="btn" onClick={() => act(async () => { if (dirty) await save(); await apiClient(`/story/${project.id}/review`, { method: 'POST' }); }, 'Reviewed.')}>Ask the editor again (1 credit)</button>
                <button type="button" className="btn btn-primary" disabled={working || seconds > 60} onClick={() => act(async () => { if (dirty) await save(); await apiClient(`/story/${project.id}/render`, { method: 'POST' }); }, 'Making the video — pictures, voices and captions. This takes a few minutes.')}>
                    {working ? `Making video… ${render.progress || 0}%` : render?.status === 'done' ? 'Make the video again' : 'Make the video'}
                </button>
                {working && render.stage ? <span className="text-muted">{render.stage}</span> : null}
                {render?.status === 'failed' ? <span role="alert" className="auth-error">{render.error}</span> : null}
            </div>
            {render?.status === 'done' && render.mediaUrl ? (
                <div className="card" style={{ display: 'grid', gap: 8, justifyItems: 'start' }}>
                    <video src={render.mediaUrl} controls style={{ width: 'min(100%, 340px)', aspectRatio: '9 / 16', background: '#000', borderRadius: 10 }} />
                    <a className="btn" href={render.mediaUrl} download={`${board.title || 'story'}.mp4`}>Download MP4 ({render.duration} s)</a>
                    {render.warnings?.length ? <ul className="text-muted" style={{ margin: 0 }}>{render.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul> : null}
                </div>
            ) : null}
        </section>
    );
}

export default function StoryStudioPage() {
    const [options, setOptions] = useState(null);
    const [library, setLibrary] = useState([]);
    const loadLibrary = useCallback(() => apiClient('/story/assets').then((r) => setLibrary(r.assets || [])), []);
    const [list, setList] = useState([]);
    const [current, setCurrent] = useState(null);
    const [currentId, setCurrentId] = useState(null);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const timer = useRef(null);

    const loadList = useCallback(() => apiClient('/story').then((r) => setList(r.projects || [])).catch(() => {}), []);
    const loadCurrent = useCallback(async (id) => {
        if (!id) return;
        const r = await apiClient(`/story/${id}`);
        setCurrent(r.project);
        return r.project;
    }, []);

    useEffect(() => {
        let live = true;
        Promise.all([apiClient('/story/options'), apiClient('/story'), apiClient('/story/assets')])
            .then(([o, l, m]) => {
                if (!live) return;
                setOptions(o);
                setList(l.projects || []);
                setLibrary(m.assets || []);
            })
            .catch((err) => live && setError(err?.message || 'Could not load Story Studio.'));
        return () => { live = false; };
    }, []);

    // Poll while the AI is writing or the video is being made.
    useEffect(() => {
        clearInterval(timer.current);
        const busy = current && (current.status === 'writing' || current.render?.status === 'queued' || current.render?.status === 'rendering');
        if (busy) {
            timer.current = setInterval(() => loadCurrent(current.id).then((p) => { if (p && p.status !== 'writing' && !['queued', 'rendering'].includes(p.render?.status)) loadList(); }).catch(() => {}), 3000);
        }
        return () => clearInterval(timer.current);
    }, [current, loadCurrent, loadList]);

    const open = (id) => {
        setCurrentId(id);
        setError('');
        setNotice('');
        loadCurrent(id).catch((err) => setError(err?.message || 'Could not open it.'));
    };
    const p = options?.providers;
    return (
        <div className="page story-studio" style={{ display: 'grid', gap: '1.25rem' }}>
            <header>
                <h1>Story Studio</h1>
                <p className="text-muted">Write 1-minute vertical short dramas and video ads, polish them scene by scene, and turn them into a video with pictures, voices and captions.</p>
                {p && (!p.images || !p.voice) ? (
                    <p className="text-muted" role="status" style={{ fontSize: 13 }}>
                        {!p.images ? 'Pictures: not set up on the server (scenes use a plain background). ' : ''}
                        {!p.voice ? 'Voices: not set up on the server (videos are captions-only). ' : ''}
                    </p>
                ) : null}
                {error ? <p role="alert" className="auth-error">{error}</p> : null}
                {notice ? <p role="status">{notice}</p> : null}
            </header>

            <div style={{ display: 'grid', gap: '1.25rem', gridTemplateColumns: 'minmax(0, 1fr)' }}>
                <MediaLibrary library={library} reload={loadLibrary} setError={setError} />

                {list.length ? (
                    <section className="card">
                        <strong>Your projects</strong>
                        <ul style={{ listStyle: 'none', padding: 0, margin: '8px 0 0', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                            <li><button type="button" className={`btn btn-sm ${!currentId ? 'btn-primary' : ''}`} onClick={() => { setCurrentId(null); setCurrent(null); }}>+ New</button></li>
                            {list.map((x) => (
                                <li key={x.id}>
                                    <button type="button" className={`btn btn-sm ${currentId === x.id ? 'btn-primary' : ''}`} onClick={() => open(x.id)}>
                                        {x.kind === 'drama' ? '🎭' : '📣'} {x.title}{x.render?.status === 'done' ? ' ✓' : ''}
                                    </button>
                                </li>
                            ))}
                        </ul>
                    </section>
                ) : null}

                {!currentId ? (
                    <NewProject options={options} library={library} setError={setError} onCreated={(id) => { loadList(); open(id); }} />
                ) : !current ? (
                    <p>Loading…</p>
                ) : current.status === 'writing' ? (
                    <section className="card" role="status"><p>Writing the script and having the editor review it… (with a local AI this can take a minute or two)</p></section>
                ) : current.status === 'failed' ? (
                    <section className="card" role="alert">
                        <p>{current.error || 'Writing failed.'}</p>
                        <button type="button" className="btn" onClick={() => { setCurrentId(null); setCurrent(null); }}>Start again</button>
                    </section>
                ) : (
                    <Editor key={`${current.id}:${current.updatedAt}`} project={current} options={options} library={library} reload={() => loadCurrent(current.id)} setError={setError} setNotice={setNotice} />
                )}
            </div>
        </div>
    );
}
