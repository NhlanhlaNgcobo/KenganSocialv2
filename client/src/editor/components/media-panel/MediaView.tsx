import { useRef, useState } from 'react';
import { CloudUpload, Image as ImageIcon, Layers, ListOrdered, Loader2, Music, Plus, Search, Trash2, Video } from 'lucide-react';
import { CANVAS_SIZES } from '../../constants';
import { defaultLayout, layoutTransform, OVERLAY_LAYOUTS } from '../../lib/overlay-layouts';
import { sceneChanges, sequenceClips } from '../../lib/sequence';
import { formatShort } from '../../lib/time';
import { useEnhanceStore } from '../../stores/enhance-store';
import { useMediaStore } from '../../stores/media-store';
import { usePlaybackStore } from '../../stores/playback-store';
import { getCanvasSize, useProjectStore } from '../../stores/project-store';
import { useTimelineStore } from '../../stores/timeline-store';
import { useUiStore } from '../../stores/ui-store';
import { DRAG_MIME, type MediaItem } from '../../types';
import { confirmDialog } from '../../../lib/dialogs';

const TYPE_ICONS = { video: Video, image: ImageIcon, audio: Music };
const FILMED_ORDER_KEY = 'ke-filmed-order';
const SCENE_TITLES_KEY = 'ke-scene-titles';
const stored = (key: string) => typeof localStorage !== 'undefined' && localStorage.getItem(key) === '1';

/** Videos and photos in the order they were filmed (camera time, then filename, then file date). */
async function inFilmedOrder(items: MediaItem[]) {
    const ordered = await sequenceClips(items);
    const byId = new Map(items.map((i) => [i.id, i]));
    return ordered.map((c) => ({ item: byId.get(c.id)!, scene: c.scene }));
}

export function MediaView() {
    const { items, isImporting, importErrors, addFiles, removeItem } = useMediaStore();
    const projectKey = useProjectStore((s) => s.projectKey);
    const notify = useUiStore((s) => s.notify);
    // Separate primitive selectors: a selector returning a new object re-renders forever.
    const convertingId = useEnhanceStore((s) => s.runningMediaId);
    const convertingStage = useEnhanceStore((s) => s.stage);
    const convertingProgress = useEnhanceStore((s) => s.progress);
    const converting = convertingId ? { id: convertingId, stage: convertingStage, progress: convertingProgress } : null;
    const inputRef = useRef<HTMLInputElement>(null);
    const [query, setQuery] = useState('');
    const [dragOver, setDragOver] = useState(false);
    // Optional story order: imports go on the timeline in the order they were filmed.
    const [filmedOrder, setFilmedOrder] = useState(() => stored(FILMED_ORDER_KEY));
    const [sceneTitles, setSceneTitles] = useState(() => stored(SCENE_TITLES_KEY));
    const [sequencing, setSequencing] = useState(false);
    const remember = (key: string, on: boolean) => {
        try {
            localStorage.setItem(key, on ? '1' : '0');
        } catch {
            /* private mode: the choice lasts for this session */
        }
    };

    /**
     * Puts clips at the end of the main track one after another, optionally in filmed order with a
     * short scene title ("Morning", "Evening") where the part of the day changes. Returns how many.
     */
    const placeInOrder = async (visual: MediaItem[], start: number) => {
        const timeline = useTimelineStore.getState();
        const rows = filmedOrder ? await inFilmedOrder(visual) : visual.map((item) => ({ item, scene: null as string | null }));
        const canvas = CANVAS_SIZES[useProjectStore.getState().ratio];
        const starts: number[] = [];
        let cursor = start;
        let placed = 0;
        for (const { item } of rows) {
            starts.push(cursor);
            if (!timeline.addMediaAtTime(item, cursor)) continue;
            placed++;
            cursor += item.type === 'image' ? 5 : item.duration;
        }
        if (filmedOrder && sceneTitles) {
            for (const { index, scene } of sceneChanges(rows.map((r) => r.scene))) {
                timeline.addTextAtTime(starts[index], {
                    name: `Scene: ${scene}`,
                    content: scene.toUpperCase(),
                    duration: 1.8,
                    fontSize: Math.round(canvas.height * 0.03),
                    fontFamily: 'Poppins',
                    fontWeight: 'bold',
                    backgroundColor: 'rgba(15,15,18,0.72)',
                    y: Math.round(canvas.height * -0.4),
                    animation: 'pop',
                });
            }
        }
        return placed;
    };

    const importFiles = async (files: File[]) => {
        if (!projectKey || !files.length) return;
        const added = await addFiles(files, projectKey);
        // First import into an empty project goes straight onto the main track.
        const timeline = useTimelineStore.getState();
        if (added.length && timeline.getTotalDuration() === 0) await placeInOrder(added.filter((i) => i.type !== 'audio'), 0);
        // Camera formats (ProRes and others) play sound but no picture in the browser: their width
        // reads as 0. Convert them to MP4 on the server so the preview shows them.
        for (const item of added.filter((i) => i.type === 'video' && !i.width)) {
            notify(`${item.name} is in a format your browser can't show (common for camera files). Converting it to MP4…`, 'info');
            try {
                notify(await useEnhanceStore.getState().convertForPreview(item.id), 'success');
            } catch (error) {
                if ((error as Error).message !== 'Cancelled') notify(`${item.name} could not be converted: ${(error as Error).message}`, 'error');
            }
        }
    };

    const addToTimeline = (item: MediaItem) => {
        const ok = useTimelineStore.getState().addMediaAtTime(item, usePlaybackStore.getState().currentTime);
        if (!ok) notify(`Could not place ${item.name}.`, 'error');
    };

    /** Picture-in-picture at the playhead, placed by layout (portrait on landscape = presenter). */
    const addAsOverlay = (item: MediaItem) => {
        const canvas = getCanvasSize(useProjectStore.getState().ratio);
        const anchor = defaultLayout(item, canvas);
        const placed = useTimelineStore.getState().addOverlay(item, usePlaybackStore.getState().currentTime, layoutTransform(anchor, 'medium', item, canvas));
        if (!placed) return notify(`Could not overlay ${item.name}.`, 'error');
        const label = OVERLAY_LAYOUTS.find((l) => l.id === anchor)?.label.toLowerCase();
        notify(`Added as an overlay (${label}). Drag it on the preview, or pick a layout in Properties.`, 'success');
    };

    const remove = async (item: MediaItem) => {
        const used = useTimelineStore.getState().tracks.some((t) => t.elements.some((e) => e.type === 'media' && e.mediaId === item.id));
        if (used && !(await confirmDialog(`"${item.name}" is used on the timeline. Remove it and its clips?`, { confirmLabel: 'Remove', danger: true }))) return;
        if (used) useTimelineStore.getState().removeElementsForMedia(item.id);
        if (projectKey) removeItem(item.id, projectKey);
    };

    const filtered = items.filter((i) => i.name.toLowerCase().includes(query.toLowerCase()));
    const visual = items.filter((i) => i.type !== 'audio');
    const used = new Set(useTimelineStore((s) => s.tracks).flatMap((t) => t.elements.map((e) => (e.type === 'media' ? e.mediaId : null))));
    const notPlaced = visual.filter((i) => !used.has(i.id));

    /** Adds every video and photo not on the timeline yet, after what is there, in filmed order. */
    const sequenceToTimeline = async () => {
        if (!notPlaced.length || sequencing) return;
        setSequencing(true);
        try {
            const placed = await placeInOrder(notPlaced, useTimelineStore.getState().getTotalDuration());
            notify(`Added ${placed} clip${placed === 1 ? '' : 's'}${filmedOrder ? ' in the order they were filmed' : ''}.`, 'success');
        } finally {
            setSequencing(false);
        }
    };

    return (
        <div
            className={`ke-view ${dragOver ? 'is-dragover' : ''}`}
            onDragOver={(e) => {
                if (e.dataTransfer.types.includes('Files')) {
                    e.preventDefault();
                    setDragOver(true);
                }
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                importFiles(Array.from(e.dataTransfer.files || []));
            }}
        >
            <div className="ke-view__head">
                <h3>Media</h3>
                <button className="ke-btn ke-btn--primary ke-btn--sm" onClick={() => inputRef.current?.click()} disabled={isImporting}>
                    {isImporting ? <Loader2 size={14} className="ke-spin" /> : <Plus size={14} />} Import
                </button>
                <input
                    ref={inputRef}
                    type="file"
                    hidden
                    multiple
                    accept="video/*,image/*,audio/*"
                    onChange={(e) => {
                        importFiles(Array.from(e.target.files || []));
                        e.target.value = '';
                    }}
                />
            </div>

            {items.length > 0 ? (
                <label className="ke-search">
                    <Search size={14} />
                    <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search media" />
                </label>
            ) : null}

            {visual.length > 1 ? (
                <div className="ke-sequence">
                    <label className="ke-check" title="Sort by when each clip was filmed: the camera's recording time, a date in the filename, or the file date">
                        <input
                            type="checkbox"
                            checked={filmedOrder}
                            onChange={(e) => {
                                setFilmedOrder(e.target.checked);
                                remember(FILMED_ORDER_KEY, e.target.checked);
                            }}
                        />
                        Filmed order
                    </label>
                    {filmedOrder ? (
                        <label className="ke-check">
                            <input
                                type="checkbox"
                                checked={sceneTitles}
                                onChange={(e) => {
                                    setSceneTitles(e.target.checked);
                                    remember(SCENE_TITLES_KEY, e.target.checked);
                                }}
                            />
                            Scene titles
                        </label>
                    ) : null}
                    <button className="ke-btn ke-btn--sm" onClick={sequenceToTimeline} disabled={!notPlaced.length || sequencing} title={notPlaced.length ? 'Add the clips that are not on the timeline yet, one after another' : 'Every clip is already on the timeline'}>
                        {sequencing ? <Loader2 size={13} className="ke-spin" /> : <ListOrdered size={13} />} Sequence{notPlaced.length ? ` ${notPlaced.length}` : ''}
                    </button>
                </div>
            ) : null}

            {importErrors.length ? (
                <div className="ke-alert ke-alert--error">
                    {importErrors.map((err) => (
                        <p key={err}>{err}</p>
                    ))}
                </div>
            ) : null}

            {items.length === 0 ? (
                <button className="ke-dropzone" onClick={() => inputRef.current?.click()}>
                    <CloudUpload size={26} />
                    <strong>Drop videos, images or audio</strong>
                    <span>or click to browse. Files stay in your browser until you export.</span>
                </button>
            ) : (
                <div className="ke-media-grid">
                    {filtered.map((item) => {
                        const Icon = TYPE_ICONS[item.type];
                        return (
                            <div
                                key={item.id}
                                className="ke-media-card"
                                draggable
                                onDragStart={(e) => {
                                    e.dataTransfer.setData(DRAG_MIME, JSON.stringify({ kind: 'media', mediaId: item.id }));
                                    e.dataTransfer.effectAllowed = 'copy';
                                }}
                                onDoubleClick={() => addToTimeline(item)}
                                title={`${item.name} — drag to the timeline or double-click to add at the playhead`}
                            >
                                <div className="ke-media-card__thumb">
                                    {item.thumbnailUrl ? <img src={item.thumbnailUrl} alt="" draggable={false} /> : <Icon size={22} />}
                                    {item.type !== 'image' ? <span className="ke-media-card__dur">{formatShort(item.duration)}</span> : null}
                                    {item.uploadStatus === 'uploading' || converting?.id === item.id ? <Loader2 size={14} className="ke-spin ke-media-card__status" /> : null}
                                    {converting?.id === item.id ? (
                                        <span className="ke-media-card__converting">
                                            {converting.stage}
                                            {converting.progress ? ` ${converting.progress}%` : '…'}
                                            <button type="button" onClick={() => useEnhanceStore.getState().cancel()}>
                                                Cancel
                                            </button>
                                        </span>
                                    ) : null}
                                    <div className="ke-media-card__actions">
                                        <button className="ke-icon-btn ke-icon-btn--xs" title="Add at playhead" onClick={() => addToTimeline(item)}>
                                            <Plus size={12} />
                                        </button>
                                        {item.type !== 'audio' ? (
                                            <button className="ke-icon-btn ke-icon-btn--xs" title="Overlay: add on top of the main video (picture-in-picture)" aria-label={`Add ${item.name} as an overlay`} onClick={() => addAsOverlay(item)}>
                                                <Layers size={12} />
                                            </button>
                                        ) : null}
                                        <button className="ke-icon-btn ke-icon-btn--xs" title="Remove from project" onClick={() => remove(item)}>
                                            <Trash2 size={12} />
                                        </button>
                                    </div>
                                </div>
                                <span className="ke-media-card__name">
                                    <Icon size={11} /> {item.name}
                                </span>
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
}
