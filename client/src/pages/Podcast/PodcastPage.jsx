import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, Loader2, Mic, Upload, Users, Video } from 'lucide-react';
import { apiClient } from '../../lib/api';
import { useEditorStore } from '../../stores/editorStore';
import './Podcast.css';

/**
 * Podcasts & interviews: templates that follow whoever is talking. Pick one, choose the recording,
 * and the editor opens with AI Edit ready on that template. The editing itself (speaker tracking
 * from face and mouth movement, cuts, captions) is AI Edit's; this page is the way in.
 */

const LAYOUT_LABEL = { track: 'Follows the speaker', split: 'Split screen', auto: 'Speaker or split', fit: 'Full shot' };
const RATIO_LABEL = { '9:16': 'Vertical 9:16', '16:9': 'Wide 16:9', '1:1': 'Square 1:1' };

function switchLabel(seconds) {
    if (!seconds) return null;
    if (seconds <= 0.8) return 'Quick switching';
    if (seconds >= 1.5) return 'Calm switching';
    return 'Steady switching';
}

/** A small drawing of the frame: who is on screen, and how the shot moves between them. */
function FramePreview({ mode, ratio }) {
    return (
        <div className={`pod-frame pod-frame--${ratio === '16:9' ? 'wide' : 'tall'} pod-frame--${mode}`} aria-hidden="true">
            {mode === 'split' ? (
                <>
                    <span className="pod-frame__half">
                        <span className="pod-face is-talking" />
                    </span>
                    <span className="pod-frame__half">
                        <span className="pod-face" />
                    </span>
                    <span className="pod-frame__caption" />
                </>
            ) : (
                <>
                    <span className="pod-face pod-face--a" />
                    <span className="pod-face pod-face--b" />
                    <span className="pod-frame__caption" />
                </>
            )}
        </div>
    );
}

export default function PodcastPage() {
    const navigate = useNavigate();
    const [templates, setTemplates] = useState(null);
    const [error, setError] = useState(null);
    const [selected, setSelected] = useState(null);
    const [file, setFile] = useState(null);
    const fileInput = useRef(null);

    useEffect(() => {
        let live = true;
        apiClient('/ai-edit/presets')
            .then((res) => {
                if (!live) return;
                const list = (res.presets || []).filter((p) => p.category === 'podcast');
                setTemplates(list);
                setSelected((id) => id || list[0]?.id || null);
            })
            .catch((e) => live && setError(e.message || 'Templates could not be loaded. Refresh to try again.'));
        return () => {
            live = false;
        };
    }, []);

    const chosen = templates?.find((t) => t.id === selected) || null;

    const open = () => {
        if (!file || !chosen) return;
        const handoff = useEditorStore.getState();
        handoff.setVideo(file);
        handoff.setAiEditStyle(chosen.id);
        navigate('/editor');
    };

    return (
        <div className="pod-page">
            <header className="page-head">
                <div>
                    <h1>Podcasts & interviews</h1>
                    <p>Templates that cut to whoever is talking. The edit watches each face and its mouth movement, so a two-person podcast or a street interview switches on its own, on word boundaries.</p>
                </div>
            </header>

            {error ? <div className="pod-alert">{error}</div> : null}

            {!templates && !error ? (
                <div className="pod-loading">
                    <Loader2 size={18} className="spin" /> Loading templates…
                </div>
            ) : null}

            {templates?.length ? (
                <div className="pod-layout">
                    <section aria-labelledby="pod-templates">
                        <h2 id="pod-templates" className="pod-step">
                            <span>1</span> Pick a template
                        </h2>
                        <div className="pod-grid" role="radiogroup" aria-label="Podcast and interview templates">
                            {templates.map((t) => {
                                const mode = t.layout?.mode || 'track';
                                const active = t.id === selected;
                                return (
                                    <button key={t.id} type="button" role="radio" aria-checked={active} className={`pod-card ${active ? 'is-active' : ''}`} onClick={() => setSelected(t.id)}>
                                        <FramePreview mode={mode} ratio={t.format?.ratio} />
                                        <span className="pod-card__body">
                                            <strong>{t.name}</strong>
                                            <span className="pod-card__tags">
                                                <span>{RATIO_LABEL[t.format?.ratio] || t.format?.ratio}</span>
                                                <span>{LAYOUT_LABEL[mode] || mode}</span>
                                                {switchLabel(t.layout?.switchSec) ? <span>{switchLabel(t.layout.switchSec)}</span> : null}
                                            </span>
                                            <span className="pod-card__summary">{t.summary}</span>
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                    </section>

                    <aside className="pod-side" aria-labelledby="pod-recording">
                        <h2 id="pod-recording" className="pod-step">
                            <span>2</span> Add your recording
                        </h2>
                        <input
                            ref={fileInput}
                            type="file"
                            accept="video/*"
                            hidden
                            onChange={(e) => {
                                setFile(e.target.files?.[0] || null);
                                e.target.value = '';
                            }}
                        />
                        <button type="button" className="pod-drop" onClick={() => fileInput.current?.click()}>
                            {file ? <Video size={20} /> : <Upload size={20} />}
                            <strong>{file ? file.name : 'Choose a video'}</strong>
                            <span>{file ? `${(file.size / 1024 / 1024).toFixed(0)} MB · click to change` : 'MP4 or MOV from your camera, phone or recording app'}</span>
                        </button>

                        <button type="button" className="btn btn-primary pod-open" disabled={!file || !chosen} onClick={open}>
                            Open in the editor <ArrowRight size={16} />
                        </button>
                        <p className="pod-note">The editor opens AI Edit with {chosen ? <strong>{chosen.name}</strong> : 'this template'} selected. Set the length and focus there, then press Edit.</p>

                        <div className="pod-tips">
                            <h3>
                                <Mic size={15} /> For clean speaker switching
                            </h3>
                            <ul>
                                <li>Keep every face in shot and turned toward the camera for most of the recording.</li>
                                <li>One wide camera works; several cameras cut together work too. Camera cuts are found and reframed on their own.</li>
                                <li>
                                    <Users size={13} /> Split screen needs two people side by side in a wide shot. With one person in frame it follows them instead.
                                </li>
                                <li>Speaker switching reads faces, not voices, so a host who talks off camera keeps the shot on whoever is visible.</li>
                            </ul>
                        </div>
                    </aside>
                </div>
            ) : null}
        </div>
    );
}
