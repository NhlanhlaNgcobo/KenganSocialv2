import { cameraEndpoints } from './camera-motion.js';
/**
 * Turns the timeline into the server renderer's v2 edit config and runs the job.
 */
import { EXPORT_FORMATS } from '../constants';
import { useMediaStore } from '../stores/media-store';
import { useProjectStore } from '../stores/project-store';
import { useTimelineStore } from '../stores/timeline-store';
import type { MediaElement, TextElement } from '../types';
import { editorApi, pollJob } from './editor-api';
import { getElementEnd } from './time';
import { getTransform, isIdentity, scaleRange } from './transform';

export interface ExportProgress {
    stage: 'uploading' | 'rendering' | 'downloading' | 'done';
    progress: number;
    message: string;
}

/** Transform in the renderer's shape: zoom at clip start/end plus static framing. */
function exportTransform(el: MediaElement, isMain: boolean) {
    const t = getTransform(el);
    if (!isMain) t.animation = 'none'; // zoom animation renders on the main track only
    // A keyframed property replaces the static value (and camera motion) for that property.
    const kf = el.keyframes || {};
    if (kf.scale?.length) {
        t.scale = 1;
        t.animation = 'none';
    }
    if (kf.rotation?.length) t.rotation = 0;
    if (kf.x?.length || kf.y?.length) t.animation = 'none';
    if (isIdentity(t)) return null;
    const [scaleStart, scaleEnd] = scaleRange(t);
    return { scaleStart, scaleEnd, x: t.x, y: t.y, ...cameraEndpoints(t), rotation: t.rotation, flipH: t.flipH, flipV: t.flipV };
}

function sourceWindow(el: MediaElement) {
    return { sourceStart: el.trimStart, sourceEnd: el.duration - el.trimEnd };
}

export function buildEditConfig(uploadIds: Record<string, string>) {
    const { tracks, getTotalDuration } = useTimelineStore.getState();
    const { ratio, fps, backgroundColor } = useProjectStore.getState();
    const getItem = useMediaStore.getState().getItem;

    const mediaEl = (el: MediaElement, trackMuted: boolean, isMain = false) => {
        const item = getItem(el.mediaId);
        return {
            source: uploadIds[el.mediaId],
            kind: item?.type ?? 'video',
            timelineStart: el.startTime,
            timelineEnd: getElementEnd(el),
            ...sourceWindow(el),
            speed: el.speed || 1,
            volume: el.muted || trackMuted ? 0 : el.volume ?? 1,
            filter: el.filter || 'none',
            grade: el.grade || null,
            transform: exportTransform(el, isMain),
            // Effects and transitions render on the main track only (preview matches).
            effects: isMain ? el.effects || [] : [],
            keyframes: el.keyframes || null,
            color: el.color || null,
            transitionIn: isMain ? el.transitionIn || null : null,
            // Green/blue screen keys apply to overlays only (preview matches).
            chromaKey: isMain ? null : el.chromaKey || null,
            mask: isMain ? null : el.mask || null,
        };
    };

    const visible = (el: { hidden?: boolean }) => !el.hidden;
    const mainTrack = tracks.find((t) => t.isMain);
    const main = (mainTrack?.elements.filter(visible) as MediaElement[] | undefined)
        ?.map((el) => mediaEl(el, !!mainTrack?.muted, true))
        .sort((a, b) => a.timelineStart - b.timelineStart) ?? [];

    // Overlay media tracks are listed bottom-up so higher tracks composite last (on top).
    const overlayTracks = tracks.filter((t) => t.type === 'media' && !t.isMain).reverse();
    const overlays = overlayTracks.flatMap((t) => (t.elements.filter(visible) as MediaElement[]).map((el) => mediaEl(el, !!t.muted)));

    const audio = tracks
        .filter((t) => t.type === 'audio')
        .flatMap((t) => (t.elements.filter(visible) as MediaElement[]).map((el) => mediaEl(el, !!t.muted)));

    const text = tracks
        .filter((t) => t.type === 'text')
        .reverse()
        .flatMap((t) =>
            (t.elements.filter(visible) as TextElement[]).map((el) => ({
                content: el.content,
                timelineStart: el.startTime,
                timelineEnd: getElementEnd(el),
                fontSize: el.fontSize,
                fontFamily: el.fontFamily,
                color: el.color,
                backgroundColor: el.backgroundColor,
                bold: el.fontWeight === 'bold',
                align: el.textAlign,
                x: el.x,
                y: el.y,
                opacity: el.opacity,
                keyframes: el.keyframes || null,
                rotation: el.rotation || 0,
                strokeColor: el.strokeColor || 'transparent',
                strokeWidth: el.strokeWidth || 0,
                animation: el.animation || 'none',
                captionMotion: el.captionMotion,
                captionWords: el.captionWords,
                captionOffset: el.trimStart,
                captionDuration: el.duration,
                accentColor: el.accentColor,
            }))
        );

    // Imported LUTs used by any clip (creative look 'lut:<id>').
    const usedLuts: Record<string, { size: number; data: number[] }> = {};
    const allLuts = useProjectStore.getState().luts;
    for (const t of tracks)
        for (const el of t.elements) {
            const look = el.type === 'media' ? el.color?.creative?.look : null;
            if (look?.startsWith('lut:') && allLuts[look.slice(4)]) usedLuts[look.slice(4)] = { size: allLuts[look.slice(4)].size, data: allLuts[look.slice(4)].data };
        }

    return {
        version: 2,
        luts: usedLuts,
        exportFormat: EXPORT_FORMATS[ratio],
        fps,
        backgroundColor,
        duration: getTotalDuration(),
        main,
        overlays,
        audio,
        text,
    };
}

function collectMediaIds() {
    const ids: string[] = [];
    for (const track of useTimelineStore.getState().tracks) {
        for (const el of track.elements) if (el.type === 'media' && !el.hidden) ids.push(el.mediaId);
    }
    return ids;
}

/** Renders the timeline; `range` renders only that part (exact preview, same pipeline). */
export async function exportTimeline(onProgress: (p: ExportProgress) => void, signal?: AbortSignal, range?: { start: number; end: number }): Promise<Blob> {
    const mediaIds = collectMediaIds();
    if (!mediaIds.length && !useTimelineStore.getState().tracks.some((t) => t.type === 'text' && t.elements.length)) {
        throw new Error('Add something to the timeline before exporting.');
    }

    // One key per export: a retry of the same request returns the same job instead of a second render.
    const idempotencyKey = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const run = async (key: string) => {
        onProgress({ stage: 'uploading', progress: 0, message: 'Uploading media' });
        const uploadIds = await useMediaStore.getState().ensureUploaded(
            mediaIds,
            (done, total) => onProgress({ stage: 'uploading', progress: Math.round((done / total) * 100), message: `Uploading media ${done}/${total}` }),
            signal
        );
        return editorApi.startRender(range ? { ...buildEditConfig(uploadIds), range } : buildEditConfig(uploadIds), key);
    };

    let jobId: string;
    try {
        jobId = await run(idempotencyKey);
    } catch (error) {
        // The render server keeps uploads in memory, so a restart loses them. Re-upload once.
        if (/source .*not found/i.test((error as Error).message)) {
            useMediaStore.getState().invalidateUploads();
            jobId = await run(`${idempotencyKey}-r`); // the uploads changed, so it's a new request
        } else {
            throw error;
        }
    }

    // Closing the dialog / cancelling stops the server render too (and frees the export slot).
    const stopServer = () => editorApi.cancelRender(jobId).catch(() => {});
    signal?.addEventListener('abort', stopServer, { once: true });
    let job;
    try {
        job = await pollJob(
            () => editorApi.getRenderStatus(jobId),
            (j) => onProgress({ stage: 'rendering', progress: j.progress || 0, message: j.status === 'queued' ? `Waiting for the renderer${j.queuePosition ? ` (#${j.queuePosition} in line)` : ''}` : 'Rendering video' }),
            (j) => j.status === 'completed',
            signal
        );
    } finally {
        signal?.removeEventListener('abort', stopServer);
    }

    onProgress({ stage: 'downloading', progress: 100, message: 'Downloading' });
    const blob = await editorApi.downloadRender(job.downloadUrl!);
    onProgress({ stage: 'done', progress: 100, message: 'Export complete' });
    return blob;
}

export function saveBlob(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
}
