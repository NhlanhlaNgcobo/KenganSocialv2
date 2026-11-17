import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiClient } from '../lib/api';

/**
 * Autopilot: approved YouTube sources → best moments → Shorts copy → approval inbox → YouTube.
 * Only channels and playlists you approve (with rights confirmed) are ever downloaded and clipped.
 */
const fetchAll = () => Promise.all([apiClient('/autopilot'), apiClient('/autopilot/items')]);
const STATUS = { awaiting_approval: 'Waiting for you', scheduled: 'Scheduled', rejected: 'Skipped' };
const when = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');

function Setup({ server }) {
    const missing = [
        !server.autopilot && 'AUTOPILOT=on',
        !server.youtubeApiKey && 'YOUTUBE_API_KEY=<your key>',
        !server.youtubeLinkImport && 'YOUTUBE_LINK_IMPORT=on',
    ].filter(Boolean);
    if (!missing.length) return null;
    return (
        <section className="card" role="status">
            <h3>Finish setting up the server</h3>
            <p>Add these to <code>server/.env</code> and restart the API:</p>
            <pre style={{ whiteSpace: 'pre-wrap' }}>{missing.join('\n')}</pre>
            <p className="text-muted">The API key comes from Google Cloud → APIs &amp; Services → YouTube Data API v3 → Credentials.</p>
        </section>
    );
}

export default function AutopilotPage() {
    const [data, setData] = useState(null);
    const [items, setItems] = useState([]);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const [source, setSource] = useState({ type: 'channel', id: '', rights: false });
    const [paste, setPaste] = useState({ url: '', rights: false });
    const [niche, setNiche] = useState('');
    const [found, setFound] = useState(null);
    const [edits, setEdits] = useState({});

    const apply = useCallback(([cfg, list]) => {
        setData(cfg);
        setItems(list.items || []);
    }, []);
    const load = useCallback(() => fetchAll().then(apply).catch((e) => setError(e?.message || 'Could not load Autopilot.')), [apply]);
    useEffect(() => {
        let live = true;
        fetchAll().then((r) => live && apply(r)).catch((e) => live && setError(e?.message || 'Could not load Autopilot.'));
        return () => { live = false; };
    }, [apply]);

    const call = async (fn, ok) => {
        setError('');
        setNotice('');
        try {
            await fn();
            if (ok) setNotice(ok);
            await load();
        } catch (e) {
            setError(e?.message || 'That did not work.');
        }
    };
    const save = (patch) => call(() => apiClient('/autopilot', { method: 'PUT', body: JSON.stringify(patch) }));
    const addSource = (type, id, label) =>
        call(() => apiClient('/autopilot/sources', { method: 'POST', body: JSON.stringify({ type, id, label, rightsConfirmed: true }) }), 'Source approved.');

    if (!data) return <div className="page"><h1>Autopilot</h1>{error ? <p role="alert" className="auth-error">{error}</p> : <p>Loading…</p>}</div>;
    const { config, server } = data;
    const waiting = items.filter((i) => i.status === 'awaiting_approval');

    return (
        <div className="page autopilot" style={{ display: 'grid', gap: '1.25rem' }}>
            <header>
                <h1>Autopilot</h1>
                <p className="text-muted">Finds the fastest-growing new video from channels you approve, cuts its best moments into Shorts, writes the title and caption, and posts to your YouTube at your chosen times.</p>
                {error ? <p role="alert" className="auth-error">{error}</p> : null}
                {notice ? <p role="status">{notice}</p> : null}
            </header>

            <Setup server={server} />

            <section className="card" aria-labelledby="autopilot-paste-title">
                <h3 id="autopilot-paste-title">Clip a YouTube video</h3>
                <p className="text-muted">Paste a link to clip one video now. Its best moments become Shorts with titles and captions, and land in your clips below{config.approvalRequired ? ' for approval' : ', scheduled at your posting times'}.</p>
                <form
                    onSubmit={(e) => {
                        e.preventDefault();
                        call(
                            () => apiClient('/autopilot/video', { method: 'POST', body: JSON.stringify({ url: paste.url.trim(), rightsConfirmed: true }) }),
                            'Clipping started: downloading, transcribing and picking the best moments. This takes a few minutes; press Refresh to see the clips.'
                        ).then(() => setPaste({ url: '', rights: false }));
                    }}
                    style={{ display: 'grid', gap: 8 }}
                >
                    <input className="input" type="url" inputMode="url" value={paste.url} onChange={(e) => setPaste({ ...paste, url: e.target.value })} placeholder="https://www.youtube.com/watch?v=… or https://youtu.be/…" aria-label="YouTube video link" required />
                    <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <input type="checkbox" checked={paste.rights} onChange={(e) => setPaste({ ...paste, rights: e.target.checked })} />
                        I own this video or have the creator's permission to clip and repost it
                    </label>
                    <div>
                        <button className="btn btn-primary" type="submit" disabled={!paste.rights || !/(youtube\.com|youtu\.be)\//i.test(paste.url)}>Clip this video</button>
                    </div>
                </form>
            </section>

            <section className="card">
                <h3>Schedule</h3>
                <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <input type="checkbox" checked={config.enabled} onChange={(e) => save({ enabled: e.target.checked })} />
                    <strong>{config.enabled ? 'On' : 'Paused'}</strong> — runs every {config.runEveryHours} hours
                </label>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginTop: 12 }}>
                    <label>Clips per day<input className="input" type="number" min={1} max={6} defaultValue={config.clipsPerDay} onBlur={(e) => save({ clipsPerDay: e.target.value })} /></label>
                    <label>Minimum score (0–100)<input className="input" type="number" min={0} max={100} defaultValue={config.minScore} onBlur={(e) => save({ minScore: e.target.value })} /></label>
                    <label>Post times<input className="input" defaultValue={config.postTimes.join(', ')} onBlur={(e) => save({ postTimes: e.target.value.split(',').map((t) => t.trim()) })} placeholder="09:00, 13:00, 18:00" /></label>
                    <label>Timezone<input className="input" defaultValue={config.timeZone} onBlur={(e) => save({ timeZone: e.target.value.trim() })} /></label>
                    <label>Visibility
                        <select className="input" value={config.privacyStatus} onChange={(e) => save({ privacyStatus: e.target.value })}>
                            <option value="public">Public</option><option value="unlisted">Unlisted</option><option value="private">Private</option>
                        </select>
                    </label>
                    <label>Niche keywords<input className="input" defaultValue={config.keywords.join(', ')} onBlur={(e) => save({ keywords: e.target.value.split(',') })} placeholder="stoicism, discipline" /></label>
                </div>
                <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 12 }}>
                    <input type="checkbox" checked={config.approvalRequired} onChange={(e) => save({ approvalRequired: e.target.checked })} />
                    Ask me before posting (recommended)
                </label>
                <p className="text-muted">YouTube allows about 6 uploads a day on a new API project, and uploads stay private until Google verifies the app. Connect your channel in <Link to="/dashboard/connections">Connections</Link>.</p>
                <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                    <button className="btn btn-primary" onClick={() => call(() => apiClient('/autopilot/run', { method: 'POST' }), 'Running now — this takes a while (download, transcribe, render). Refresh in a few minutes.')}>Run now</button>
                    <button className="btn" onClick={load}>Refresh</button>
                    {config.lastRun ? <span className="text-muted">Last run {when(config.lastRun.at)}: {config.lastRun.message}</span> : null}
                </div>
            </section>

            <section className="card">
                <h3>Approved sources</h3>
                <p className="text-muted">Only these are ever clipped. Add your own channel, or channels whose creators allow clipping (for example a paid clipping campaign).</p>
                <ul>
                    {config.sources.map((s) => (
                        <li key={`${s.type}:${s.id}`} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                            <span>{s.label || s.id} <small className="text-muted">({s.type})</small></span>
                            <button className="btn btn-sm" onClick={() => call(() => apiClient(`/autopilot/sources/${s.type}/${encodeURIComponent(s.id)}`, { method: 'DELETE' }))}>Remove</button>
                        </li>
                    ))}
                    {!config.sources.length ? <li className="text-muted">No sources yet.</li> : null}
                </ul>
                <form
                    onSubmit={(e) => {
                        e.preventDefault();
                        addSource(source.type, source.id).then(() => setSource({ type: 'channel', id: '', rights: false }));
                    }}
                    style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}
                >
                    <select className="input" value={source.type} onChange={(e) => setSource({ ...source, type: e.target.value })}>
                        <option value="channel">Channel</option>
                        <option value="playlist">Playlist</option>
                    </select>
                    <input className="input" value={source.id} onChange={(e) => setSource({ ...source, id: e.target.value })} placeholder={source.type === 'channel' ? '@handle or channel link' : 'playlist link'} required />
                    <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <input type="checkbox" checked={source.rights} onChange={(e) => setSource({ ...source, rights: e.target.checked })} />
                        I own it or have the creator's permission to clip and repost
                    </label>
                    <button className="btn btn-primary" type="submit" disabled={!source.rights || !source.id.trim()}>Approve source</button>
                </form>
            </section>

            <section className="card">
                <h3>Find trending videos in a niche</h3>
                <p className="text-muted">Shows the most-watched videos of the last 7 days (uses 100 of your 10,000 daily YouTube API units). Approve a channel only if you're allowed to clip it.</p>
                <form onSubmit={(e) => { e.preventDefault(); setFound(null); call(async () => setFound(await apiClient(`/autopilot/discover?q=${encodeURIComponent(niche)}`))); }} style={{ display: 'flex', gap: 8 }}>
                    <input className="input" value={niche} onChange={(e) => setNiche(e.target.value)} placeholder="e.g. stoicism, sneaker reviews" />
                    <button className="btn" type="submit" disabled={niche.trim().length < 2}>Search</button>
                </form>
                {found ? (
                    <ul style={{ display: 'grid', gap: 8, padding: 0, listStyle: 'none', marginTop: 12 }}>
                        {found.videos.map((v) => (
                            <li key={v.videoId} style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                                {v.thumbnail ? <img src={v.thumbnail} alt="" width={120} height={68} style={{ objectFit: 'cover', borderRadius: 6 }} /> : null}
                                <div style={{ flex: 1, minWidth: 0 }}>
                                    <a href={v.url} target="_blank" rel="noreferrer">{v.title}</a>
                                    <div className="text-muted"><small>{v.channelTitle} · {v.views.toLocaleString()} views · {Math.round(v.momentum).toLocaleString()} views/hour</small></div>
                                </div>
                                <button
                                    className="btn btn-sm"
                                    onClick={() => window.confirm(`Approve ${v.channelTitle}? Only do this if you own it or the creator allows clipping.`) && addSource('channel', v.channelId, v.channelTitle)}
                                >Approve channel</button>
                            </li>
                        ))}
                    </ul>
                ) : null}
            </section>

            <section className="card">
                <h3>Clips {waiting.length ? `· ${waiting.length} waiting for you` : ''}</h3>
                {!items.length ? <p className="text-muted">No clips yet. Add a source and press Run now.</p> : null}
                <div style={{ display: 'grid', gap: 16, gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))' }}>
                    {items.map((item) => {
                        const edit = edits[item.id] || {};
                        const title = edit.title ?? item.copy.title;
                        const description = edit.description ?? item.copy.description;
                        const setEdit = (patch) => setEdits({ ...edits, [item.id]: { ...edit, ...patch } });
                        return (
                            <article key={item.id} className="card" style={{ display: 'grid', gap: 8 }}>
                                <video src={item.mediaUrl} controls preload="metadata" style={{ width: '100%', aspectRatio: '9 / 16', background: '#000', borderRadius: 8 }} />
                                <small className="text-muted">
                                    {STATUS[item.status] || item.status}{item.scheduledAt ? ` · ${when(item.scheduledAt)}` : ''} · score {item.clip.score ?? '—'} · from <a href={item.source.url} target="_blank" rel="noreferrer">{item.source.channelTitle}</a>
                                </small>
                                {item.scheduleError ? <small role="alert" className="auth-error">{item.scheduleError}</small> : null}
                                {item.status === 'awaiting_approval' ? (
                                    <>
                                        <input className="input" value={title} maxLength={100} onChange={(e) => setEdit({ title: e.target.value })} aria-label="Title" />
                                        <textarea className="input" rows={4} value={description} onChange={(e) => setEdit({ description: e.target.value })} aria-label="Description" />
                                        <div style={{ display: 'flex', gap: 8 }}>
                                            <button className="btn btn-primary" onClick={() => call(() => apiClient(`/autopilot/items/${item.id}/approve`, { method: 'POST', body: JSON.stringify({ title, description }) }), 'Scheduled for the next free posting time.')}>Approve &amp; schedule</button>
                                            <button className="btn" onClick={() => call(() => apiClient(`/autopilot/items/${item.id}/reject`, { method: 'POST' }))}>Skip</button>
                                        </div>
                                    </>
                                ) : (
                                    <strong>{item.copy.title}</strong>
                                )}
                            </article>
                        );
                    })}
                </div>
            </section>
        </div>
    );
}
