import type { MediaItem } from '../types';

/**
 * Story order for footage: when each clip was filmed, which part of the day that is (a "scene"),
 * and the clips sorted along that timeline. Used by AI Edit vlogs, the Media panel and templates.
 *
 * Capture time, best source first:
 *  1. the camera's own recording time inside the MP4/MOV (the `mvhd` box), UTC
 *  2. a date and time in the filename (VID_20261215_083012, PXL_20261215_083012345, 2026-12-15 08.30.12)
 *  3. the file's modified date (often the copy date, so least trusted)
 */

export type CaptureSource = 'camera' | 'filename' | 'file-date' | 'unknown';
export interface CaptureInfo {
    /** Milliseconds since 1970, or null when nothing usable was found. */
    at: number | null;
    source: CaptureSource;
}
export interface SequencedClip {
    id: string;
    at: number | null;
    source: CaptureSource;
    /** "Morning", or "Day 2 · Morning" when the clips span more than one day. Null when the time is unknown. */
    scene: string | null;
}

export const SCENES = [
    { name: 'Night', from: 0 },
    { name: 'Morning', from: 5 },
    { name: 'Midday', from: 11 },
    { name: 'Afternoon', from: 14 },
    { name: 'Evening', from: 17 },
    { name: 'Night', from: 20 },
] as const;

/** Part of the day for a local time. Night runs 20:00 to 05:00. */
export function sceneOf(at: number): string {
    const hour = new Date(at).getHours();
    let name: string = SCENES[0].name;
    for (const s of SCENES) if (hour >= s.from) name = s.name;
    return name;
}

const MP4_EPOCH_OFFSET_S = 2082844800; // seconds from 1904-01-01 to 1970-01-01
const plausible = (ms: number) => ms > Date.UTC(2000, 0, 1) && ms < Date.now() + 86400000;

async function readView(blob: Blob, start: number, length: number): Promise<DataView> {
    return new DataView(await blob.slice(start, Math.min(blob.size, start + length)).arrayBuffer());
}
const fourcc = (v: DataView, at: number) => String.fromCharCode(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3));

/** The recording time an MP4/MOV stores in moov/mvhd, reading only box headers (no full file read). */
export async function mp4CreationTime(blob: Blob): Promise<number | null> {
    let pos = 0;
    for (let guard = 0; guard < 200 && pos + 8 <= blob.size; guard++) {
        const head = await readView(blob, pos, 16);
        if (head.byteLength < 8) return null;
        let size = head.getUint32(0);
        const type = fourcc(head, 4);
        let header = 8;
        if (size === 1) {
            if (head.byteLength < 16) return null;
            size = Number(head.getBigUint64(8));
            header = 16;
        } else if (size === 0) size = blob.size - pos;
        if (size < header) return null;
        if (type === 'moov') {
            // mvhd is the first child of moov in practice; scan the first children only.
            let child = pos + header;
            const end = Math.min(pos + size, blob.size);
            for (let n = 0; n < 50 && child + 8 <= end; n++) {
                const c = await readView(blob, child, 32);
                if (c.byteLength < 8) return null;
                const csize = c.getUint32(0);
                if (fourcc(c, 4) === 'mvhd') {
                    if (c.byteLength < 20) return null;
                    const version = c.getUint8(8);
                    const seconds = version === 1 ? Number(c.getBigUint64(12)) : c.getUint32(12);
                    const ms = (seconds - MP4_EPOCH_OFFSET_S) * 1000;
                    return plausible(ms) ? ms : null;
                }
                if (csize < 8) return null;
                child += csize;
            }
            return null;
        }
        pos += size;
    }
    return null;
}

const NAME_STAMP = /(20\d{2})[-_.]?(0[1-9]|1[0-2])[-_.]?(0[1-9]|[12]\d|3[01])[-_ T.]{0,3}([01]\d|2[0-3])[-_.:h]?([0-5]\d)[-_.:m]?([0-5]\d)/;

/** A local date and time written in the filename, as phones and cameras name their files. */
export function filenameTime(name: string): number | null {
    const m = NAME_STAMP.exec(name);
    if (!m) return null;
    const [, y, mo, d, h, mi, s] = m.map(Number);
    const ms = new Date(y, mo - 1, d, h, mi, s).getTime();
    return plausible(ms) ? ms : null;
}

const cache = new WeakMap<Blob, Promise<CaptureInfo>>();

/** When this clip was filmed. Cached per file. */
export function captureTime(item: Pick<MediaItem, 'name' | 'file'>): Promise<CaptureInfo> {
    const known = cache.get(item.file);
    if (known) return known;
    const found = (async (): Promise<CaptureInfo> => {
        try {
            const camera = await mp4CreationTime(item.file);
            if (camera) return { at: camera, source: 'camera' };
        } catch {
            /* not an MP4/MOV, or unreadable: fall through */
        }
        const named = filenameTime(item.name);
        if (named) return { at: named, source: 'filename' };
        const modified = (item.file as File).lastModified;
        if (typeof modified === 'number' && plausible(modified)) return { at: modified, source: 'file-date' };
        return { at: null, source: 'unknown' };
    })();
    cache.set(item.file, found);
    return found;
}

/** Calendar day of a capture, with the small hours (before 05:00) counted as the night before. */
const storyDay = (at: number) => {
    const d = new Date(at - 5 * 3600000);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};

/**
 * Sorts clips along the day they were filmed and names each one's scene. Clips with no known time
 * keep their place relative to each other and go last.
 */
export async function sequenceClips(items: Pick<MediaItem, 'id' | 'name' | 'file'>[]): Promise<SequencedClip[]> {
    const infos = await Promise.all(items.map((i) => captureTime(i)));
    const rows = items.map((item, i) => ({ id: item.id, ...infos[i], order: i }));
    rows.sort((a, b) => (a.at === null ? 1 : 0) - (b.at === null ? 1 : 0) || (a.at ?? 0) - (b.at ?? 0) || a.order - b.order);
    const days = [...new Set(rows.filter((r) => r.at !== null).map((r) => storyDay(r.at!)))].sort((a, b) => a - b);
    return rows.map(({ id, at, source }) => ({
        id,
        at,
        source,
        scene: at === null ? null : days.length > 1 ? `Day ${days.indexOf(storyDay(at)) + 1} · ${sceneOf(at)}` : sceneOf(at),
    }));
}

/** Short time label for a list row, e.g. "08:30" or "15 Dec 08:30" across days. */
export function captureLabel(at: number | null, withDate = false): string {
    if (at === null) return 'time unknown';
    const d = new Date(at);
    const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return withDate ? `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}` : time;
}

/**
 * Where the scene changes along an ordered list: [{ index, scene }] for the first clip and every
 * clip whose scene differs from the one before. Used for scene titles and list headers.
 */
export function sceneChanges(scenes: (string | null)[]): { index: number; scene: string }[] {
    const out: { index: number; scene: string }[] = [];
    scenes.forEach((scene, index) => {
        if (scene && scene !== scenes[index - 1]) out.push({ index, scene });
    });
    return out;
}
