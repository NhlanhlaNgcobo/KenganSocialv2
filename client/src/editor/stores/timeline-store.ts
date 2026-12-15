/**
 * Timeline state: tracks, elements, selection and undo history.
 * Operations adapted from OpenCut's timeline-store (MIT).
 */
import { create } from 'zustand';
import { CAPTION_STYLES, DEFAULT_TEXT, TIMELINE } from '../constants';
import { generateId, getElementEnd, getElementLength } from '../lib/time';
import { retimeKeyframes } from '../lib/keyframes.js';
import { toTimelineBeats } from '../lib/beats.js';
import { CAPTION_TEMPLATE_MAP, captionLook, captionText } from '../lib/caption-templates';
import { useProjectStore } from './project-store';
import type {
    ClipTransform,
    CreateTimelineElement,
    MediaElement,
    MediaItem,
    SelectedElement,
    TextElement,
    TimelineElement,
    TimelineTrack,
    TrackType,
} from '../types';

const HISTORY_LIMIT = 100;
// Metadata is attached to immutable track snapshots without changing the existing history API.
const projectHistory = new WeakMap<TimelineTrack[], { ratio: ReturnType<typeof useProjectStore.getState>['ratio']; backgroundColor: string; projectKey: string | null }>();
function rememberProject(tracks: TimelineTrack[]) {
    const { ratio, backgroundColor, projectKey } = useProjectStore.getState();
    projectHistory.set(tracks, { ratio, backgroundColor, projectKey });
}
function restoreProject(tracks: TimelineTrack[]) {
    const settings = projectHistory.get(tracks);
    if (settings && settings.projectKey === useProjectStore.getState().projectKey) {
        useProjectStore.setState({ ratio: settings.ratio, backgroundColor: settings.backgroundColor });
    }
}
export const LYRIC_TRACK_NAME = 'Lyrics';

const TRACK_NAMES: Record<TrackType, string> = {
    media: 'Video',
    text: 'Text',
    audio: 'Audio',
};

function createTrack(type: TrackType, isMain = false): TimelineTrack {
    return {
        id: generateId('track'),
        name: isMain ? 'Main' : TRACK_NAMES[type],
        type,
        elements: [],
        muted: false,
        isMain,
    };
}

/** Text tracks on top, then overlay media, then main, then audio. */
export function sortTracks(tracks: TimelineTrack[]): TimelineTrack[] {
    const rank = (t: TimelineTrack) => (t.type === 'text' ? 0 : t.type === 'audio' ? 3 : t.isMain ? 2 : 1);
    return [...tracks].sort((a, b) => rank(a) - rank(b));
}

/**
 * The main track is magnetic (as in CapCut): its clips always sit back to back from 0:00, so
 * cuts line up for transitions and deleting or trimming a clip closes the gap. Order follows
 * each clip's centre, so a clip dragged onto another lands before or after it by position.
 */
function compactMain(track: TimelineTrack): TimelineTrack {
    if (!track.isMain || !track.elements.length) return track;
    const ordered = [...track.elements].sort((a, b) => a.startTime + getElementLength(a) / 2 - (b.startTime + getElementLength(b) / 2));
    let cursor = 0;
    let changed = false;
    const elements = ordered.map((el) => {
        const startTime = Math.round(cursor * 1000) / 1000;
        cursor += getElementLength(el);
        if (Math.abs(el.startTime - startTime) > 1e-4) {
            changed = true;
            return { ...el, startTime };
        }
        return el;
    });
    return changed || ordered.some((el, i) => el !== track.elements[i]) ? { ...track, elements } : track;
}

function ensureMainTrack(tracks: TimelineTrack[]): TimelineTrack[] {
    return tracks.some((t) => t.isMain) ? tracks : [...tracks, createTrack('media', true)];
}

export function canElementGoOnTrack(elementType: TimelineElement['type'], mediaType: MediaItem['type'] | null, trackType: TrackType) {
    if (elementType === 'text') return trackType === 'text';
    if (mediaType === 'audio') return trackType === 'audio';
    return trackType === 'media';
}

function overlaps(track: TimelineTrack, start: number, length: number, excludeId?: string) {
    const end = start + length;
    return track.elements.some((el) => {
        if (el.id === excludeId) return false;
        const elStart = el.startTime;
        const elEnd = getElementEnd(el);
        return start < elEnd - 1e-3 && end > elStart + 1e-3;
    });
}

/** Groups transcript words into short caption phrases. */
function groupWords(words: { text: string; start: number; end: number }[], maxWords = 3, maxGap = 0.6) {
    const phrases: { text: string; start: number; end: number }[] = [];
    let current: { text: string[]; start: number; end: number } | null = null;
    for (const word of words) {
        const text = String(word.text || '').trim();
        if (!text) continue;
        const startsNew =
            !current || current.text.length >= maxWords || word.start - current.end > maxGap || /[.!?]$/.test(current.text[current.text.length - 1]);
        if (startsNew) {
            if (current) phrases.push({ text: current.text.join(' '), start: current.start, end: current.end });
            current = { text: [text], start: word.start, end: word.end };
        } else if (current) {
            current.text.push(text);
            current.end = word.end;
        }
    }
    if (current) phrases.push({ text: current.text.join(' '), start: current.start, end: current.end });
    return phrases;
}

interface TimelineState {
    tracks: TimelineTrack[];
    selected: SelectedElement[];
    snappingEnabled: boolean;
    /** Snap to music beats and beat markers (when snapping is on). */
    beatSnapping: boolean;
    rippleEnabled: boolean;
    history: TimelineTrack[][];
    future: TimelineTrack[][];

    // history
    pushHistory: () => void;
    undo: () => void;
    redo: () => void;

    // persistence
    loadTracks: (tracks: TimelineTrack[]) => void;
    clearTimeline: () => void;

    // settings
    toggleSnapping: () => void;
    toggleBeatSnapping: () => void;
    toggleRipple: () => void;

    // selection
    selectElement: (trackId: string, elementId: string, multi?: boolean) => void;
    clearSelection: () => void;
    getSelectedElements: () => { track: TimelineTrack; element: TimelineElement }[];

    // tracks
    addTrack: (type: TrackType) => string;
    insertTrackAt: (type: TrackType, index: number) => string;
    removeTrack: (trackId: string) => void;
    toggleTrackMute: (trackId: string) => void;

    // elements
    addElementToTrack: (trackId: string, element: CreateTimelineElement) => string | null;
    removeElement: (trackId: string, elementId: string) => void;
    removeSelected: () => void;
    updateElement: (trackId: string, elementId: string, partial: Partial<MediaElement> | Partial<TextElement>, recordHistory?: boolean) => void;
    moveElement: (fromTrackId: string, toTrackId: string, elementId: string, newStartTime: number) => boolean;
    updateElementTrim: (trackId: string, elementId: string, trimStart: number, trimEnd: number, startTime?: number) => void;
    splitElement: (trackId: string, elementId: string, time: number) => string | null;
    splitAtPlayhead: (time: number) => number;
    duplicateSelected: () => void;
    toggleElementHidden: (trackId: string, elementId: string) => void;
    toggleElementMuted: (trackId: string, elementId: string) => void;

    // insertion helpers
    addMediaAtTime: (item: MediaItem, time: number, trackId?: string) => boolean;
    addTextAtTime: (time: number, partial?: Partial<TextElement>, trackId?: string) => boolean;
    addCaptions: (words: { text: string; start: number; end: number }[], style: keyof typeof CAPTION_STYLES, canvasHeight?: number) => number;
    /** Puts lyric lines on a single "Lyrics" text track, replacing any previous one. Returns the count. */
    replaceLyricTrack: (lines: (Partial<TextElement> & { content: string; startTime: number; duration: number })[]) => number;
    /** Picture-in-picture: a library item on an overlay track (above the main one) at `time`. */
    addOverlay: (item: MediaItem, time: number, transform: ClipTransform) => { trackId: string; elementId: string } | null;
    /** Moves a main-track clip onto an overlay track at the same time, with `transform`. */
    makeOverlay: (trackId: string, elementId: string, transform: ClipTransform) => { trackId: string; elementId: string } | null;
    /** Lyric video background: the main track becomes copies of one loop (muted) from 0 to `until`. */
    setBackgroundLoop: (mediaId: string, name: string, loopDuration: number, until: number, transform?: MediaElement['transform']) => number;
    replaceMainTrackSegments: (mediaId: string, segments: { start: number; end: number; label?: string }[], mediaDuration: number) => void;
    /**
     * Applies a generated edit (AI Edit) as one undo step: replaces the main track, and replaces
     * earlier caption and AI title tracks with the given text tracks. Other tracks are kept.
     */
    /**
     * Writes a generated edit in one undo step: `main` replaces the main track; text tracks and
     * extra tracks (AI B-roll, AI layout, AI sound effects, vlog music) replace earlier tracks of the
     * same name and type, so applying again never stacks a second copy. Media tracks go above the
     * main track; audio tracks go at the bottom.
     */
    applyGeneratedEdit: (
        main: MediaElement[],
        textTracks: { name: string; elements: TextElement[] }[],
        extraTracks?: { name: string; type: 'media' | 'audio'; elements: MediaElement[] }[]
    ) => void;
    /** Moves video and image clips from overlay tracks onto the main track (in time order). Returns how many moved. */
    moveOverlaysToMain: () => number;
    removeElementsForMedia: (mediaId: string) => void;
    replaceMedia: (oldMediaId: string, newMediaId: string, newDuration: number, newName: string) => number;

    // derived
    getTotalDuration: () => number;
    findElement: (elementId: string) => { track: TimelineTrack; element: TimelineElement } | null;
    getSnapPoints: (excludeElementId?: string) => number[];
}

export const useTimelineStore = create<TimelineState>((set, get) => {
    const writeTracks = (tracks: TimelineTrack[]) => set({ tracks: sortTracks(ensureMainTrack(tracks).map(compactMain)) });

    const mapElement = (trackId: string, elementId: string, fn: (el: TimelineElement) => TimelineElement) =>
        get().tracks.map((track) =>
            track.id === trackId ? { ...track, elements: track.elements.map((el) => (el.id === elementId ? fn(el) : el)) } : track
        );

    /** Shifts later elements left after a removal when ripple editing is on. */
    const rippleClose = (tracks: TimelineTrack[], trackId: string, gapStart: number, gapLength: number) =>
        tracks.map((track) =>
            track.id !== trackId
                ? track
                : {
                      ...track,
                      elements: track.elements.map((el) =>
                          el.startTime >= gapStart - 1e-3 ? { ...el, startTime: Math.max(0, el.startTime - gapLength) } : el
                      ),
                  }
        );

    return {
        tracks: [createTrack('media', true)],
        selected: [],
        snappingEnabled: true,
        beatSnapping: true,
        rippleEnabled: false,
        history: [],
        future: [],

        pushHistory: () => {
            rememberProject(get().tracks);
            set((state) => ({
                history: [...state.history, state.tracks].slice(-HISTORY_LIMIT),
                future: [],
            }));
        },
        undo: () =>
            set((state) => {
                if (!state.history.length) return state;
                const previous = state.history[state.history.length - 1];
                rememberProject(state.tracks);
                restoreProject(previous);
                return {
                    tracks: previous,
                    history: state.history.slice(0, -1),
                    future: [state.tracks, ...state.future],
                    selected: [],
                };
            }),
        redo: () =>
            set((state) => {
                if (!state.future.length) return state;
                const [next, ...rest] = state.future;
                rememberProject(state.tracks);
                restoreProject(next);
                return {
                    tracks: next,
                    history: [...state.history, state.tracks],
                    future: rest,
                    selected: [],
                };
            }),

        loadTracks: (tracks) => set({ tracks: sortTracks(ensureMainTrack(tracks).map(compactMain)), history: [], future: [], selected: [] }),
        clearTimeline: () => set({ tracks: [createTrack('media', true)], history: [], future: [], selected: [] }),

        toggleSnapping: () => set((s) => ({ snappingEnabled: !s.snappingEnabled })),
        toggleBeatSnapping: () => set((s) => ({ beatSnapping: !s.beatSnapping })),
        toggleRipple: () => set((s) => ({ rippleEnabled: !s.rippleEnabled })),

        selectElement: (trackId, elementId, multi = false) =>
            set((state) => {
                const exists = state.selected.some((s) => s.elementId === elementId);
                if (multi) {
                    return {
                        selected: exists
                            ? state.selected.filter((s) => s.elementId !== elementId)
                            : [...state.selected, { trackId, elementId }],
                    };
                }
                return { selected: [{ trackId, elementId }] };
            }),
        clearSelection: () => set({ selected: [] }),
        getSelectedElements: () => {
            const { tracks, selected } = get();
            return selected
                .map(({ trackId, elementId }) => {
                    const track = tracks.find((t) => t.id === trackId);
                    const element = track?.elements.find((e) => e.id === elementId);
                    return track && element ? { track, element } : null;
                })
                .filter(Boolean) as { track: TimelineTrack; element: TimelineElement }[];
        },

        addTrack: (type) => {
            const track = createTrack(type);
            writeTracks([...get().tracks, track]);
            return track.id;
        },
        insertTrackAt: (type, index) => {
            const track = createTrack(type);
            const tracks = [...get().tracks];
            tracks.splice(index, 0, track);
            writeTracks(tracks);
            return track.id;
        },
        removeTrack: (trackId) => {
            const track = get().tracks.find((t) => t.id === trackId);
            if (!track || track.isMain) return;
            get().pushHistory();
            writeTracks(get().tracks.filter((t) => t.id !== trackId));
            set((s) => ({ selected: s.selected.filter((sel) => sel.trackId !== trackId) }));
        },
        toggleTrackMute: (trackId) => {
            get().pushHistory();
            writeTracks(get().tracks.map((t) => (t.id === trackId ? { ...t, muted: !t.muted } : t)));
        },

        addElementToTrack: (trackId, element) => {
            const track = get().tracks.find((t) => t.id === trackId);
            if (!track) return null;
            const id = generateId(element.type === 'text' ? 'text' : 'clip');
            const newElement = { ...element, id } as TimelineElement;
            if (overlaps(track, newElement.startTime, getElementLength(newElement))) return null;
            get().pushHistory();
            writeTracks(get().tracks.map((t) => (t.id === trackId ? { ...t, elements: [...t.elements, newElement] } : t)));
            set({ selected: [{ trackId, elementId: id }] });
            return id;
        },

        removeElement: (trackId, elementId) => {
            const found = get().findElement(elementId);
            if (!found) return;
            get().pushHistory();
            let tracks = get().tracks.map((t) =>
                t.id === trackId ? { ...t, elements: t.elements.filter((e) => e.id !== elementId) } : t
            );
            if (get().rippleEnabled) {
                tracks = rippleClose(tracks, trackId, getElementEnd(found.element), getElementLength(found.element));
            }
            // Drop empty non-main tracks, as OpenCut does.
            tracks = tracks.filter((t) => t.isMain || t.elements.length > 0);
            writeTracks(tracks);
            set((s) => ({ selected: s.selected.filter((sel) => sel.elementId !== elementId) }));
        },
        removeSelected: () => {
            const selected = get().getSelectedElements();
            if (!selected.length) return;
            get().pushHistory();
            const ids = new Set(selected.map((s) => s.element.id));
            let tracks = get().tracks.map((t) => ({ ...t, elements: t.elements.filter((e) => !ids.has(e.id)) }));
            if (get().rippleEnabled) {
                const sorted = [...selected].sort((a, b) => b.element.startTime - a.element.startTime);
                for (const { track, element } of sorted) {
                    tracks = rippleClose(tracks, track.id, getElementEnd(element), getElementLength(element));
                }
            }
            tracks = tracks.filter((t) => t.isMain || t.elements.length > 0);
            writeTracks(tracks);
            set({ selected: [] });
        },

        updateElement: (trackId, elementId, partial, recordHistory = true) => {
            if (recordHistory) get().pushHistory();
            writeTracks(mapElement(trackId, elementId, (el) => ({ ...el, ...partial }) as TimelineElement));
        },

        moveElement: (fromTrackId, toTrackId, elementId, newStartTime) => {
            const found = get().findElement(elementId);
            const toTrack = get().tracks.find((t) => t.id === toTrackId);
            if (!found || !toTrack) return false;
            const { element } = found;
            const startTime = Math.max(0, newStartTime);
            if (toTrack.type !== found.track.type) return false;
            // The magnetic main track reorders instead of refusing overlaps.
            if (!toTrack.isMain && overlaps(toTrack, startTime, getElementLength(element), element.id)) return false;

            get().pushHistory();
            const moved = { ...element, startTime } as TimelineElement;
            let tracks = get().tracks.map((t) => {
                if (t.id === fromTrackId && t.id === toTrackId) {
                    return { ...t, elements: t.elements.map((e) => (e.id === elementId ? moved : e)) };
                }
                if (t.id === fromTrackId) return { ...t, elements: t.elements.filter((e) => e.id !== elementId) };
                if (t.id === toTrackId) return { ...t, elements: [...t.elements, moved] };
                return t;
            });
            tracks = tracks.filter((t) => t.isMain || t.elements.length > 0);
            writeTracks(tracks);
            set({ selected: [{ trackId: toTrackId, elementId }] });
            return true;
        },

        updateElementTrim: (trackId, elementId, trimStart, trimEnd, startTime) => {
            writeTracks(
                mapElement(trackId, elementId, (el) => {
                    const speed = el.type === 'media' ? el.speed || 1 : 1;
                    const headShift = (Math.max(0, trimStart) - el.trimStart) / speed;
                    return {
                        ...el,
                        trimStart: Math.max(0, trimStart),
                        trimEnd: Math.max(0, trimEnd),
                        ...(startTime !== undefined ? { startTime: Math.max(0, startTime) } : {}),
                        ...(el.keyframes && Math.abs(headShift) > 1e-6 ? { keyframes: retimeKeyframes(el.keyframes, -headShift) } : {}),
                    } as TimelineElement;
                })
            );
        },

        splitElement: (trackId, elementId, time) => {
            const found = get().findElement(elementId);
            if (!found) return null;
            const { element } = found;
            const end = getElementEnd(element);
            if (time <= element.startTime + 0.01 || time >= end - 0.01) return null;

            get().pushHistory();
            const speed = element.type === 'media' ? element.speed || 1 : 1;
            const sourceLength = element.duration - element.trimStart - element.trimEnd;
            const relative = (time - element.startTime) * speed;
            const rightId = generateId(element.type === 'text' ? 'text' : 'clip');

            writeTracks(
                get().tracks.map((t) =>
                    t.id !== trackId
                        ? t
                        : {
                              ...t,
                              elements: t.elements.flatMap((el) =>
                                  el.id !== elementId
                                      ? [el]
                                      : [
                                            { ...el, trimEnd: el.trimEnd + (sourceLength - relative) },
                                            {
                                                ...el,
                                                id: rightId,
                                                startTime: time,
                                                trimStart: el.trimStart + relative,
                                                ...(el.keyframes ? { keyframes: retimeKeyframes(el.keyframes, -(time - el.startTime)) } : {}),
                                            },
                                        ]
                              ),
                          }
                )
            );
            return rightId;
        },

        splitAtPlayhead: (time) => {
            const selected = get().getSelectedElements();
            const targets = selected.length
                ? selected
                : get().tracks.flatMap((track) =>
                      track.elements
                          .filter((el) => time > el.startTime && time < getElementEnd(el))
                          .map((element) => ({ track, element }))
                  );
            let count = 0;
            for (const { track, element } of targets) {
                if (get().splitElement(track.id, element.id, time)) count += 1;
            }
            return count;
        },

        duplicateSelected: () => {
            const selected = get().getSelectedElements();
            if (!selected.length) return;
            get().pushHistory();
            let tracks = get().tracks;
            const newSelection: SelectedElement[] = [];
            for (const { track, element } of selected) {
                const copy = { ...element, id: generateId(element.type === 'text' ? 'text' : 'clip'), startTime: getElementEnd(element) } as TimelineElement;
                const current = tracks.find((t) => t.id === track.id)!;
                let targetId = track.id;
                if (overlaps(current, copy.startTime, getElementLength(copy))) {
                    const newTrack = createTrack(track.type);
                    tracks = [...tracks, newTrack];
                    targetId = newTrack.id;
                }
                tracks = tracks.map((t) => (t.id === targetId ? { ...t, elements: [...t.elements, copy] } : t));
                newSelection.push({ trackId: targetId, elementId: copy.id });
            }
            writeTracks(tracks);
            set({ selected: newSelection });
        },

        toggleElementHidden: (trackId, elementId) => {
            get().pushHistory();
            writeTracks(mapElement(trackId, elementId, (el) => ({ ...el, hidden: !el.hidden })));
        },
        toggleElementMuted: (trackId, elementId) => {
            get().pushHistory();
            writeTracks(mapElement(trackId, elementId, (el) => (el.type === 'media' ? { ...el, muted: !el.muted } : el)));
        },

        addMediaAtTime: (item, time, trackId) => {
            const trackType: TrackType = item.type === 'audio' ? 'audio' : 'media';
            const duration = item.type === 'image' ? TIMELINE.DEFAULT_IMAGE_DURATION : item.duration || TIMELINE.DEFAULT_IMAGE_DURATION;
            const startTime = Math.max(0, time);
            const { tracks } = get();
            const main = tracks.find((t) => t.isMain);

            // Video and images go onto the magnetic main track (unless dropped on another track):
            // inserted at the nearest cut to the playhead, later clips move along.
            if (trackType === 'media' && main && (!trackId || trackId === main.id)) {
                const clips = [...main.elements].sort((a, b) => a.startTime - b.startTime);
                const end = clips.reduce((e, c) => Math.max(e, getElementEnd(c)), 0);
                let insertAt = end;
                for (const c of clips) {
                    if (startTime < getElementEnd(c)) {
                        insertAt = startTime < c.startTime + getElementLength(c) / 2 ? c.startTime : getElementEnd(c);
                        break;
                    }
                }
                get().pushHistory();
                const id = generateId('clip');
                const element: MediaElement = {
                    id,
                    type: 'media',
                    mediaId: item.id,
                    name: item.name,
                    duration,
                    startTime: insertAt,
                    trimStart: 0,
                    trimEnd: 0,
                    muted: false,
                    volume: 1,
                    speed: 1,
                    filter: 'none',
                };
                const shifted = main.elements.map((e) => (e.startTime >= insertAt - 1e-3 ? { ...e, startTime: e.startTime + duration } : e));
                writeTracks(get().tracks.map((t) => (t.id === main.id ? { ...t, elements: [...shifted, element] } : t)));
                set({ selected: [{ trackId: main.id, elementId: id }] });
                return true;
            }

            let targetId: string | null = null;
            const preferred = trackId ? tracks.find((t) => t.id === trackId && t.type === trackType) : undefined;
            if (preferred && !overlaps(preferred, startTime, duration)) targetId = preferred.id;
            if (!targetId) {
                // Main track first so a plain import lands where export expects it.
                const candidates = [...tracks.filter((t) => t.type === trackType)].sort((a, b) => Number(!!b.isMain) - Number(!!a.isMain));
                targetId = candidates.find((t) => !overlaps(t, startTime, duration))?.id ?? null;
            }
            if (!targetId) targetId = get().addTrack(trackType);

            return !!get().addElementToTrack(targetId, {
                type: 'media',
                mediaId: item.id,
                name: item.name,
                duration,
                startTime,
                trimStart: 0,
                trimEnd: 0,
                muted: false,
                volume: 1,
                speed: 1,
                filter: 'none',
            });
        },

        addTextAtTime: (time, partial = {}, trackId) => {
            const element = { ...DEFAULT_TEXT, ...partial, startTime: Math.max(0, time) } as Omit<TextElement, 'id'>;
            const length = element.duration;
            const existing = trackId
                ? get().tracks.find((t) => t.id === trackId && t.type === 'text')
                : get().tracks.find((t) => t.type === 'text' && !overlaps(t, element.startTime, length));
            const target = existing && !overlaps(existing, element.startTime, length) ? existing.id : get().insertTrackAt('text', 0);
            return !!get().addElementToTrack(target, element);
        },

        addCaptions: (words, style, canvasHeight = 1920) => {
            const template = CAPTION_TEMPLATE_MAP[style] || CAPTION_TEMPLATE_MAP.bold;
            const phrases = groupWords(words, template.words);
            if (!phrases.length) return 0;
            get().pushHistory();
            const captionTrack: TimelineTrack = {
                ...createTrack('text'),
                name: 'Captions',
                elements: phrases.map((p, i) => ({
                    ...DEFAULT_TEXT,
                    ...captionLook(template.id, i, p.text, canvasHeight),
                    id: generateId('cap'),
                    name: p.text.slice(0, 24),
                    content: captionText(template.id, p.text),
                    rawContent: p.text,
                    captionWords: words.filter((w) => w.start >= p.start && w.start < p.end).map((w) => ({
                        text: w.text, start: w.start - p.start, end: Math.min(p.end, w.end) - p.start,
                    })),
                    startTime: p.start,
                    duration: Math.max(0.2, p.end - p.start),
                    isCaption: true,
                })) as TextElement[],
            };
            // Replace any previous caption track instead of stacking them.
            const tracks = get().tracks.filter((t) => !(t.type === 'text' && t.elements.length > 0 && t.elements.every((e) => e.type === 'text' && e.isCaption)));
            writeTracks([captionTrack, ...tracks]);
            return phrases.length;
        },

        replaceLyricTrack: (lines) => {
            const valid = lines.filter((l) => l.content.trim() && l.duration > 0);
            if (!valid.length) return 0;
            get().pushHistory();
            const lyricTrack: TimelineTrack = {
                ...createTrack('text'),
                name: LYRIC_TRACK_NAME,
                elements: valid.map((line) => ({
                    ...DEFAULT_TEXT,
                    ...line,
                    id: generateId('lyr'),
                    name: line.content.slice(0, 24),
                    duration: Math.max(0.2, line.duration),
                })) as TextElement[],
            };
            writeTracks([lyricTrack, ...get().tracks.filter((t) => !(t.type === 'text' && t.name === LYRIC_TRACK_NAME))]);
            return valid.length;
        },

        addOverlay: (item, time, transform) => {
            if (item.type === 'audio') return null;
            const duration = item.type === 'image' ? TIMELINE.DEFAULT_IMAGE_DURATION : item.duration || TIMELINE.DEFAULT_IMAGE_DURATION;
            const startTime = Math.max(0, time);
            // A free overlay track at this time, else a new one (overlay tracks sort above main).
            const free = get().tracks.find((t) => t.type === 'media' && !t.isMain && !overlaps(t, startTime, duration));
            const trackId = free?.id ?? get().addTrack('media');
            const elementId = get().addElementToTrack(trackId, {
                type: 'media',
                mediaId: item.id,
                name: item.name,
                duration,
                startTime,
                trimStart: 0,
                trimEnd: 0,
                muted: false,
                volume: 1,
                speed: 1,
                filter: 'none',
                transform,
            });
            return elementId ? { trackId, elementId } : null;
        },

        makeOverlay: (trackId, elementId, transform) => {
            const found = get().findElement(elementId);
            if (!found || found.track.id !== trackId || found.element.type !== 'media' || !found.track.isMain) return null;
            const el = found.element as MediaElement;
            const length = getElementLength(el);
            get().pushHistory();
            const free = get().tracks.find((t) => t.type === 'media' && !t.isMain && !overlaps(t, el.startTime, length));
            const target = free ?? createTrack('media');
            const targetId = target.id;
            // Transitions belong to cuts on the main track; an overlay doesn't keep them.
            const moved: MediaElement = { ...el, transform, transitionIn: null };
            const tracks = get().tracks.map((t) => (t.id === trackId ? { ...t, elements: t.elements.filter((e) => e.id !== elementId) } : t));
            const withTarget = free ? tracks : [...tracks, target];
            writeTracks(withTarget.map((t) => (t.id === targetId ? { ...t, elements: [...t.elements, moved] } : t)));
            set({ selected: [{ trackId: targetId, elementId }] });
            return { trackId: targetId, elementId };
        },

        setBackgroundLoop: (mediaId, name, loopDuration, until, transform) => {
            if (!(loopDuration > 0) || !(until > 0)) return 0;
            get().pushHistory();
            const elements: MediaElement[] = [];
            for (let start = 0, i = 0; start < until - 0.01; start += loopDuration, i++) {
                const length = Math.min(loopDuration, until - start);
                elements.push({
                    id: generateId('clip'),
                    type: 'media',
                    mediaId,
                    name: `${name} ${i + 1}`,
                    duration: loopDuration,
                    startTime: start,
                    trimStart: 0,
                    trimEnd: Math.max(0, loopDuration - length),
                    muted: true,
                    volume: 0,
                    speed: 1,
                    filter: 'none',
                    ...(transform ? { transform } : {}),
                });
            }
            writeTracks(get().tracks.map((t) => (t.isMain ? { ...t, elements } : t)));
            set({ selected: [] });
            return elements.length;
        },

        replaceMainTrackSegments: (mediaId, segments, mediaDuration) => {
            if (!segments.length) return;
            get().pushHistory();
            let cursor = 0;
            const elements: MediaElement[] = segments
                .filter((s) => s.end > s.start)
                .map((segment, index) => {
                    const el: MediaElement = {
                        id: generateId('clip'),
                        type: 'media',
                        mediaId,
                        name: segment.label || `Keep ${index + 1}`,
                        duration: mediaDuration,
                        startTime: cursor,
                        trimStart: Math.max(0, segment.start),
                        trimEnd: Math.max(0, mediaDuration - segment.end),
                        muted: false,
                        volume: 1,
                        speed: 1,
                        filter: 'none',
                    };
                    cursor += segment.end - segment.start;
                    return el;
                });
            writeTracks(get().tracks.map((t) => (t.isMain ? { ...t, elements } : t)));
            set({ selected: [] });
        },

        applyGeneratedEdit: (main, textTracks, extraTracks = []) => {
            get().pushHistory();
            const names = new Set(textTracks.map((t) => t.name));
            const extraNames = new Set(extraTracks.map((t) => `${t.type}:${t.name}`));
            const isCaptionTrack = (t: TimelineTrack) => t.type === 'text' && t.elements.length > 0 && t.elements.every((e) => e.type === 'text' && e.isCaption);
            const kept = get()
                .tracks.filter((t) => !(t.type === 'text' && (names.has(t.name) || isCaptionTrack(t))))
                .filter((t) => t.isMain || !extraNames.has(`${t.type}:${t.name}`))
                .map((t) => (t.isMain ? { ...t, elements: main } : t));
            const added = textTracks.filter((t) => t.elements.length).map((t) => ({ ...createTrack('text'), name: t.name, elements: t.elements as TimelineElement[] }));
            const extra = (type: 'media' | 'audio') =>
                extraTracks.filter((t) => t.type === type && t.elements.length).map((t) => ({ ...createTrack(t.type), name: t.name, elements: t.elements as TimelineElement[] }));
            writeTracks([...added, ...extra('media'), ...kept, ...extra('audio')]);
            set({ selected: [] });
        },

        moveOverlaysToMain: () => {
            const tracks = get().tracks;
            const main = tracks.find((t) => t.isMain);
            const overlay = tracks.filter((t) => t.type === 'media' && !t.isMain).flatMap((t) => t.elements);
            if (!main || !overlay.length) return 0;
            get().pushHistory();
            // Overlay clips keep their time order and go after any clip they started after.
            const merged = [...main.elements, ...overlay].sort((a, b) => a.startTime - b.startTime).map((e, i) => ({ ...e, startTime: i }));
            writeTracks(tracks.filter((t) => !(t.type === 'media' && !t.isMain)).map((t) => (t.isMain ? { ...t, elements: merged as TimelineElement[] } : t)));
            set({ selected: [] });
            return overlay.length;
        },

        removeElementsForMedia: (mediaId) => {
            get().pushHistory();
            writeTracks(
                get()
                    .tracks.map((t) => ({ ...t, elements: t.elements.filter((e) => !(e.type === 'media' && e.mediaId === mediaId)) }))
                    .filter((t) => t.isMain || t.elements.length > 0)
            );
            set({ selected: [] });
        },

        /** Points every clip using one source at a processed version of it, keeping cuts and timing. */
        replaceMedia: (oldMediaId, newMediaId, newDuration, newName) => {
            let count = 0;
            const tracks = get().tracks.map((t) => ({
                ...t,
                elements: t.elements.map((el) => {
                    if (el.type !== 'media' || el.mediaId !== oldMediaId) return el;
                    count += 1;
                    const trimStart = Math.min(el.trimStart, Math.max(0, newDuration - TIMELINE.ELEMENT_MIN_DURATION));
                    const trimEnd = Math.max(0, Math.min(el.trimEnd, newDuration - trimStart - TIMELINE.ELEMENT_MIN_DURATION));
                    return { ...el, mediaId: newMediaId, duration: newDuration, trimStart, trimEnd, name: newName };
                }),
            }));
            if (count) {
                get().pushHistory();
                writeTracks(tracks);
            }
            return count;
        },

        getTotalDuration: () =>
            get().tracks.reduce((max, track) => track.elements.reduce((m, el) => Math.max(m, getElementEnd(el)), max), 0),

        findElement: (elementId) => {
            for (const track of get().tracks) {
                const element = track.elements.find((e) => e.id === elementId);
                if (element) return { track, element };
            }
            return null;
        },

        getSnapPoints: (excludeElementId) => {
            const points = new Set<number>([0]);
            for (const track of get().tracks) {
                for (const el of track.elements) {
                    if (el.id === excludeElementId) continue;
                    points.add(el.startTime);
                    points.add(getElementEnd(el));
                    if (get().beatSnapping && el.type === 'media' && el.beats) {
                        for (const t of toTimelineBeats(el, 'beats')) points.add(t);
                        for (const t of toTimelineBeats(el, 'markers')) points.add(t);
                    }
                }
            }
            return [...points];
        },
    };
});
