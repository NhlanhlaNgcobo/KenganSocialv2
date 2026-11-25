/**
 * Story Studio media library: a workspace's own images and video clips, used in scenes instead of AI
 * pictures (product photos, their gym, their footage), and stitched into the finished video.
 *
 * Firestore story_assets/{id}: { id, workspaceId, kind, name, note, mediaUrl, posterUrl, duration,
 * width, height, bytes, mime, createdAt, createdBy }. Files live in the workspace's storage folder
 * workspaces/<ws>/story/assets/ through the normal storage driver (local, S3/R2 or Firebase).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import sharp from 'sharp';
import { v4 as uuidv4 } from 'uuid';
import { FFMPEG, probe } from '../ffmpeg-runner.js';
import { deleteFile, LOCAL_UPLOAD_DIR, storageReadUrl, uploadFile, uploadLocalFile } from '../storage.service.js';
import { mediaWorkspace, parseMediaUrl } from '../media-links.js';
import type { AssetInfo } from './schema';

export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
export const VIDEO_TYPES = ['video/mp4', 'video/quicktime', 'video/webm'];
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 300 * 1024 * 1024;
export const MAX_VIDEO_SECONDS = 180;
export const MAX_ASSETS = 60;

export interface StoryAsset {
    id: string;
    workspaceId: string;
    kind: 'image' | 'video';
    name: string;
    note: string;
    mediaUrl: string;
    posterUrl: string | null;
    duration: number;
    width: number;
    height: number;
    bytes: number;
    mime: string;
    createdAt: string;
    createdBy: string;
}

const clean = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

function ffmpeg(args: string[]): Promise<void> {
    return new Promise((resolve, reject) => {
        const p = spawn(FFMPEG, args, { windowsHide: true });
        p.on('error', reject);
        p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}`))));
    });
}

/** Checks an uploaded file and describes it: kind, size, length. Throws a 400/413 for unusable files. */
export async function inspectUpload(filePath: string, mime: string, bytes: number) {
    if (IMAGE_TYPES.includes(mime)) {
        if (bytes > MAX_IMAGE_BYTES) throw fail(413, 'Images can be up to 15 MB.');
        const meta = await sharp(filePath).metadata().catch(() => null);
        if (!meta?.width || !meta?.height) throw fail(400, "That image couldn't be read. Try a JPG or PNG.");
        return { kind: 'image' as const, width: meta.width, height: meta.height, duration: 0 };
    }
    if (VIDEO_TYPES.includes(mime)) {
        if (bytes > MAX_VIDEO_BYTES) throw fail(413, 'Clips can be up to 300 MB.');
        const info = await probe(filePath).catch(() => null);
        if (!info?.hasVideo) throw fail(400, "That clip couldn't be read. Try an MP4 from your phone.");
        if (info.duration > MAX_VIDEO_SECONDS) throw fail(400, `Clips can be up to ${MAX_VIDEO_SECONDS / 60} minutes. Trim it first.`);
        return { kind: 'video' as const, width: info.width, height: info.height, duration: Math.round(info.duration * 100) / 100 };
    }
    throw fail(400, 'Upload a JPG, PNG or WebP image, or an MP4, MOV or WebM clip.');
}

/** Stores an upload in the workspace's library with a small poster for the picker. */
export async function storeAsset(opts: { workspaceId: string; uid: string; filePath: string; mime: string; bytes: number; name: string; note: string }): Promise<StoryAsset> {
    const info = await inspectUpload(opts.filePath, opts.mime, opts.bytes);
    const id = uuidv4().replace(/-/g, '').slice(0, 20);
    const folder = `workspaces/${opts.workspaceId}/story/assets`;
    const mediaUrl = await uploadLocalFile(opts.filePath, folder, opts.mime);
    let posterUrl: string | null = null;
    try {
        let poster: Buffer;
        if (info.kind === 'image') {
            poster = await sharp(opts.filePath).rotate().resize(360, 640, { fit: 'cover' }).jpeg({ quality: 78 }).toBuffer();
        } else {
            const out = `${opts.filePath}.poster.jpg`;
            await ffmpeg(['-hide_banner', '-y', '-ss', String(Math.min(1, info.duration / 3)), '-i', opts.filePath, '-frames:v', '1', '-vf', 'scale=360:640:force_original_aspect_ratio=increase,crop=360:640', '-q:v', '5', out]);
            poster = fs.readFileSync(out);
            fs.rm(out, { force: true }, () => {});
        }
        posterUrl = await uploadFile(poster, folder, 'image/jpeg');
    } catch {
        posterUrl = null; // the picker shows the name instead
    }
    return {
        id,
        workspaceId: opts.workspaceId,
        kind: info.kind,
        name: clean(opts.name, 80) || (info.kind === 'image' ? 'Image' : 'Clip'),
        note: clean(opts.note, 160),
        mediaUrl,
        posterUrl,
        duration: info.duration,
        width: info.width,
        height: info.height,
        bytes: opts.bytes,
        mime: opts.mime,
        createdAt: new Date().toISOString(),
        createdBy: opts.uid,
    };
}

export async function removeAssetFiles(asset: Pick<StoryAsset, 'mediaUrl' | 'posterUrl'>) {
    for (const url of [asset.mediaUrl, asset.posterUrl]) if (url) await deleteFile(url).catch(() => {});
}

export const assetInfo = (a: Pick<StoryAsset, 'id' | 'kind' | 'duration'>): AssetInfo => ({ id: a.id, kind: a.kind, duration: a.duration });

/**
 * Copies a stored asset to `dest` for rendering. Only files in this workspace's storage are read.
 * `fetchImpl` is for tests.
 */
export async function fetchAssetTo(asset: Pick<StoryAsset, 'mediaUrl' | 'workspaceId'>, dest: string, fetchImpl: typeof fetch = fetch): Promise<string> {
    const ref = parseMediaUrl(asset.mediaUrl);
    if (!ref || mediaWorkspace(ref.key) !== asset.workspaceId) throw fail(403, 'That file is not in this workspace.');
    if (ref.driver === 'local') {
        const src = path.resolve(LOCAL_UPLOAD_DIR, ref.key);
        if (!src.startsWith(LOCAL_UPLOAD_DIR + path.sep)) throw fail(403, 'Refusing a path outside the upload folder.');
        await fs.promises.copyFile(src, dest);
        return dest;
    }
    const url = await storageReadUrl(ref);
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(120000) });
    if (!res.ok || !res.body) throw fail(502, `Could not read the file from storage (${res.status}).`);
    await fs.promises.writeFile(dest, Buffer.from(await res.arrayBuffer()));
    return dest;
}

/** What the writer is told about the user's media, so it can place it in scenes. */
export function assetsForPrompt(assets: StoryAsset[]): string {
    return assets
        .map((a) => `- ${a.id}: ${a.kind === 'image' ? 'photo' : `video clip, ${Math.round(a.duration)} s`} — ${a.name}${a.note ? ` (${a.note})` : ''}`)
        .join('\n');
}
