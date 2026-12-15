import axios from 'axios';

/**
 * Stock media search shared by the editor's Stock panel (routes/assets.ts) and AI Edit's automatic
 * B-roll (services/ai-edit/broll-assets.js).
 *  - Video B-roll: Pexels, when PEXELS_API_KEY is set (free key from pexels.com/api).
 *  - Images: Openverse, no key, commercial-use licences only.
 * Results carry a `fileUrl` on /api/assets/file/:provider/:id, which resolves the real download
 * URL by ID, so a client can never make the server fetch an arbitrary URL.
 */

const OPENVERSE = 'https://api.openverse.org/v1';
const CACHE_MS = 10 * 60 * 1000;
const cache = new Map();

export const pexelsKey = () => process.env.PEXELS_API_KEY || '';

export async function cached(key, load) {
    const hit = cache.get(key);
    if (hit && hit.expires > Date.now()) return hit.data;
    const data = await load();
    cache.set(key, { expires: Date.now() + CACHE_MS, data });
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    return data;
}

/** Pexels videos for a query; [] without a key. */
export async function searchBrollVideos(query, orientation = 'portrait', perPage = 15) {
    const key = pexelsKey();
    if (!key) return [];
    const q = String(query || '').trim().slice(0, 100) || 'creator';
    return cached(`broll:${orientation}:${perPage}:${q}`, async () => {
        const { data } = await axios.get('https://api.pexels.com/videos/search', {
            params: { query: q, per_page: perPage, orientation },
            headers: { Authorization: key },
            timeout: 15000,
        });
        return (data.videos || []).map((video) => ({
            id: String(video.id),
            kind: 'video',
            title: video.user?.name ? `Video by ${video.user.name}` : 'Pexels video',
            thumb: video.image,
            width: video.width,
            height: video.height,
            duration: video.duration,
            license: 'Pexels License',
            attribution: `Video by ${video.user?.name || 'unknown'} on Pexels`,
            fileUrl: `/api/assets/file/pexels-video/${video.id}`,
            source: 'pexels',
        }));
    });
}

/** Openverse images (commercial-use licences) for a query. */
export async function searchStockImages(query, pageSize = 20) {
    const q = String(query || '').trim().slice(0, 100) || 'city';
    return cached(`images:${pageSize}:${q}`, async () => {
        const { data } = await axios.get(`${OPENVERSE}/images/`, {
            params: { q, page_size: pageSize, license_type: 'commercial', mature: false },
            timeout: 15000,
        });
        return (data.results || []).map((r) => ({
            id: r.id,
            kind: 'image',
            title: r.title || 'Untitled image',
            thumb: r.thumbnail,
            width: r.width,
            height: r.height,
            license: `${String(r.license || '').toUpperCase()} ${r.license_version || ''}`.trim(),
            attribution: r.attribution || '',
            fileUrl: `/api/assets/file/openverse-image/${r.id}`,
            source: 'openverse',
        }));
    });
}
