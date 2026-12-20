import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Clock, Music, Plus, Trash2, Upload } from 'lucide-react';
import { formatDuration } from '../../lib/ai-edit';
import { TRANSITIONS } from '../../lib/fx';
import { captureLabel, sequenceClips, type SequencedClip } from '../../lib/sequence';
import { useAiEditStore } from '../../stores/ai-edit-store';
import { useMediaStore } from '../../stores/media-store';
import { useProjectStore } from '../../stores/project-store';
import { useUiStore } from '../../stores/ui-store';

/**
 * Footage for AI Edit: one clip, or a vlog of several clips edited one by one and joined in this
 * order, with transitions where each clip starts and an optional music bed under the whole edit.
 * There is no limit on the number of clips; the plan's footage minutes still apply.
 * Optional story order: the clips follow the time they were filmed (morning, midday, evening…),
 * new clips drop into their place, and scene titles can mark each part of the day.
 */
export function VlogClips() {
    const footageId = useAiEditStore((s) => s.footageId);
    const extra = useAiEditStore((s) => s.extraFootageIds);
    const finish = useAiEditStore((s) => s.finish);
    const setFootage = useAiEditStore((s) => s.setFootage);
    const setExtra = useAiEditStore((s) => s.setExtraFootage);
    const setFinish = useAiEditStore((s) => s.setFinish);
    const sequenced = useAiEditStore((s) => s.sequenced);
    const setSequence = useAiEditStore((s) => s.setSequence);
    const [timeline, setTimeline] = useState<Record<string, SequencedClip>>({});
    const items = useMediaStore((s) => s.items);
    const notify = useUiStore((s) => s.notify);
    const videoInput = useRef<HTMLInputElement>(null);
    const musicInput = useRef<HTMLInputElement>(null);

    const videos = items.filter((i) => i.type === 'video');
    const audio = items.filter((i) => i.type === 'audio');
    const clips = footageId ? [footageId, ...extra.filter((id) => id !== footageId)] : [];
    const unused = videos.filter((v) => !clips.includes(v.id));
    const total = clips.reduce((n, id) => n + (videos.find((v) => v.id === id)?.duration || 0), 0);

    const writeOrder = (order: string[]) => {
        setFootage(order[0] || null);
        setExtra(order.slice(1));
    };
    // Story order: read when each clip was filmed; when switched on, keep the list in that order.
    const clipKey = clips.join('|');
    useEffect(() => {
        let live = true;
        const media = clipKey ? clipKey.split('|').map((id) => useMediaStore.getState().getItem(id)).filter((m): m is NonNullable<typeof m> => !!m) : [];
        if (!media.length) return;
        sequenceClips(media).then((ordered) => {
            if (!live) return;
            setTimeline(Object.fromEntries(ordered.map((c) => [c.id, c])));
            if (!useAiEditStore.getState().sequenced) return;
            useAiEditStore.getState().setSequence(true, Object.fromEntries(ordered.map((c) => [c.id, c.scene])));
            const order = ordered.map((c) => c.id);
            if (order.join('|') !== clipKey) writeOrder(order);
        });
        return () => {
            live = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [clipKey, sequenced]);
    const unknownTimes = clips.filter((id) => timeline[id] && timeline[id].at === null).length;
    const manyDays = new Set(clips.map((id) => timeline[id]?.at && new Date(timeline[id].at!).toDateString()).filter(Boolean)).size > 1;

    const move = (i: number, by: number) => {
        // Moving a clip by hand means you are choosing the order: story order switches off.
        if (sequenced) {
            setSequence(false);
            notify('Filmed order is off: the clips keep the order you set.', 'info');
        }
        const next = [...clips];
        const j = i + by;
        if (j < 0 || j >= next.length) return;
        [next[i], next[j]] = [next[j], next[i]];
        writeOrder(next);
    };
    const add = (id: string) => writeOrder([...clips, id]);

    const upload = async (files: File[], kind: 'video' | 'music') => {
        const key = useProjectStore.getState().projectKey;
        if (!key || !files.length) return;
        try {
            const added = await useMediaStore.getState().addFiles(files, key);
            if (kind === 'music') {
                const track = added.find((i) => i.type === 'audio');
                if (track) setFinish({ musicId: track.id });
                else notify('That file could not be read as music. Try an MP3, WAV or M4A.', 'error');
                return;
            }
            const ids = added.filter((i) => i.type === 'video').map((i) => i.id);
            writeOrder([...clips, ...ids]);
        } catch (error) {
            notify((error as Error).message, 'error');
        }
    };

    return (
        <div className="aie-vlog">
            {clips.length ? (
                <ol className="aie-vlog__clips">
                    {clips.map((id, i) => {
                        const v = videos.find((x) => x.id === id);
                        const t = timeline[id];
                        const scene = sequenced ? t?.scene || null : null;
                        const sceneStarts = sequenced && scene && scene !== (timeline[clips[i - 1]]?.scene || null);
                        return (
                            <li key={id} className={sceneStarts ? 'aie-vlog__scene-start' : undefined} data-scene={sceneStarts ? scene : undefined}>
                                <span className="aie-vlog__n">{i + 1}</span>
                                <span className="aie-vlog__name" title={v?.name}>
                                    {v?.name || 'Missing clip'}
                                </span>
                                {t ? (
                                    <span className="ke-mono ke-muted aie-vlog__when" title={t.source === 'camera' ? 'Recording time from the camera' : t.source === 'filename' ? 'Time read from the filename' : t.source === 'file-date' ? 'File date (may be when it was copied)' : 'No time found'}>
                                        {captureLabel(t.at, manyDays)}
                                    </span>
                                ) : null}
                                <span className="ke-mono ke-muted">{formatDuration(v?.duration || 0)}</span>
                                <button className="ke-icon-btn" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move clip ${i + 1} up`}>
                                    <ArrowUp size={14} />
                                </button>
                                <button className="ke-icon-btn" onClick={() => move(i, 1)} disabled={i === clips.length - 1} aria-label={`Move clip ${i + 1} down`}>
                                    <ArrowDown size={14} />
                                </button>
                                <button className="ke-icon-btn" onClick={() => writeOrder(clips.filter((x) => x !== id))} aria-label={`Remove clip ${i + 1}`}>
                                    <Trash2 size={14} />
                                </button>
                            </li>
                        );
                    })}
                </ol>
            ) : (
                <p className="ke-muted">Add one clip to edit it, or several to join them into one vlog.</p>
            )}

            <div className="aie-footage">
                <select className="ke-select" value="" onChange={(e) => e.target.value && add(e.target.value)} disabled={!unused.length} aria-label="Add a clip from this project">
                    <option value="">{clips.length ? '+ Add clip from this project' : videos.length ? 'Choose a video from this project' : 'No videos in this project yet'}</option>
                    {unused.map((v) => (
                        <option key={v.id} value={v.id}>
                            {v.name} ({formatDuration(v.duration)})
                        </option>
                    ))}
                </select>
                <input ref={videoInput} type="file" accept="video/*" multiple hidden onChange={(e) => e.target.files && upload([...e.target.files], 'video')} />
                <button className="ke-btn" onClick={() => videoInput.current?.click()}>
                    <Upload size={14} /> From device
                </button>
            </div>
            {clips.length > 1 ? (
                <p className="ke-note">
                    {clips.length} clips, {formatDuration(total)} in all. Each clip is cut on its own, then they are joined in this order.
                </p>
            ) : null}
            {clips.length > 1 ? (
                <div className="aie-vlog__sequence">
                    <label className="ke-check">
                        <input type="checkbox" checked={sequenced} onChange={(e) => setSequence(e.target.checked)} />
                        <Clock size={13} /> Follow the time each clip was filmed
                    </label>
                    {sequenced ? (
                        <label className="ke-check">
                            <input type="checkbox" checked={finish.sceneTitles} onChange={(e) => setFinish({ sceneTitles: e.target.checked })} />
                            Scene titles (Morning, Afternoon, Evening…)
                        </label>
                    ) : null}
                    {sequenced && unknownTimes ? (
                        <p className="ke-note">
                            {unknownTimes === 1 ? '1 clip has' : `${unknownTimes} clips have`} no filming time, so {unknownTimes === 1 ? 'it goes' : 'they go'} last. Original camera files keep their time; files sent through chat apps often lose it.
                        </p>
                    ) : null}
                </div>
            ) : null}

            <div className="aie-options">
                {clips.length > 1 ? (
                    <div className="aie-options__row">
                        <span>Between</span>
                        <select className="ke-select" value={finish.transition} onChange={(e) => setFinish({ transition: e.target.value as typeof finish.transition })} aria-label="Transition between clips">
                            <option value="auto">Auto (dissolves; dip to black on a new scene)</option>
                            <option value="none">Straight cut</option>
                            {TRANSITIONS.map((t) => (
                                <option key={t.type} value={t.type}>
                                    {t.label}
                                </option>
                            ))}
                        </select>
                    </div>
                ) : null}
                <div className="aie-options__row">
                    <span>Music</span>
                    <select className="ke-select" value={finish.musicId || ''} onChange={(e) => setFinish({ musicId: e.target.value || null })} aria-label="Background music">
                        <option value="">No music</option>
                        {audio.map((a) => (
                            <option key={a.id} value={a.id}>
                                {a.name} ({formatDuration(a.duration)})
                            </option>
                        ))}
                    </select>
                    <input ref={musicInput} type="file" accept="audio/*" hidden onChange={(e) => e.target.files?.[0] && upload([e.target.files[0]], 'music')} />
                    <button className="ke-btn" onClick={() => musicInput.current?.click()}>
                        <Music size={14} /> Upload music
                    </button>
                </div>
                {finish.musicId ? (
                    <div className="aie-options__row">
                        <span>Level</span>
                        <input
                            type="range"
                            min={5}
                            max={100}
                            step={5}
                            value={Math.round(finish.musicVolume * 100)}
                            onChange={(e) => setFinish({ musicVolume: Number(e.target.value) / 100 })}
                            aria-label="Music level"
                        />
                        <span className="ke-mono">{Math.round(finish.musicVolume * 100)}%</span>
                        <span className="ke-muted aie-vlog__hint">20% sits under speech; raise it for B-roll without talking.</span>
                    </div>
                ) : null}
            </div>
            {!clips.length && !videos.length ? (
                <button className="ke-btn ke-btn--ghost" onClick={() => videoInput.current?.click()}>
                    <Plus size={14} /> Upload clips
                </button>
            ) : null}
        </div>
    );
}
