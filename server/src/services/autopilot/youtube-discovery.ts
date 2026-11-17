/**
 * Autopilot discovery through the YouTube Data API (YOUTUBE_API_KEY).
 *
 * Quota (default 10,000 units/day per Google project):
 *  - approved channel / playlist: channels.list + playlistItems.list + videos.list = ~3 units
 *  - niche search (suggestions only): search.list = 100 units + videos.list = 1
 * Source videos are only ever taken from sources the user approved; the niche search just suggests
 * channels to approve.
 */

type Fetch = typeof fetch;
const API = 'https://www.googleapis.com/youtube/v3';

export interface SourceVideo {
    videoId: string;
    title: string;
    channelId: string;
    channelTitle: string;
    publishedAt: string;
    durationS: number;
    views: number;
    likes: number;
    comments: number;
    url: string;
    thumbnail: string | null;
}

export interface AutopilotSource {
    type: 'channel' | 'playlist';
    /** Channel id (UC…), @handle, or playlist id (PL…/UU…). */
    id: string;
    label?: string;
}

export class DiscoveryError extends Error {
    constructor(public code: string, message: string) {
        super(message);
    }
}

function apiKey() {
    const key = process.env.YOUTUBE_API_KEY;
    if (!key) throw new DiscoveryError('YOUTUBE_API_KEY_MISSING', 'Add YOUTUBE_API_KEY to server/.env (Google Cloud → YouTube Data API v3 → API key) so Autopilot can look for videos.');
    return key;
}

async function get(path: string, params: Record<string, string>, fetchImpl: Fetch): Promise<any> {
    const qs = new URLSearchParams({ ...params, key: apiKey() });
    const res = await fetchImpl(`${API}/${path}?${qs}`, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) {
        let reason = '';
        try {
            reason = ((await res.json()) as any)?.error?.errors?.[0]?.reason || '';
        } catch {
            /* no body */
        }
        if (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded') throw new DiscoveryError('YOUTUBE_QUOTA', 'The YouTube API daily quota is used up. Autopilot will try again tomorrow.');
        throw new DiscoveryError('YOUTUBE_API_ERROR', `YouTube API error ${res.status}${reason ? ` (${reason})` : ''}.`);
    }
    return res.json();
}

/** ISO 8601 duration (PT1H2M3S) → seconds. */
export function isoDurationSeconds(value: string): number {
    const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(String(value || ''));
    if (!m) return 0;
    return (Number(m[1]) || 0) * 86400 + (Number(m[2]) || 0) * 3600 + (Number(m[3]) || 0) * 60 + (Number(m[4]) || 0);
}

/** The uploads playlist of a channel id or @handle. */
async function uploadsPlaylist(id: string, fetchImpl: Fetch): Promise<{ playlistId: string; channelTitle: string; channelId: string }> {
    const params: Record<string, string> = { part: 'contentDetails,snippet' };
    if (id.startsWith('@')) params.forHandle = id;
    else params.id = id;
    const data = await get('channels', params, fetchImpl);
    const ch = data.items?.[0];
    if (!ch) throw new DiscoveryError('CHANNEL_NOT_FOUND', `YouTube channel ${id} was not found.`);
    return { playlistId: ch.contentDetails.relatedPlaylists.uploads, channelTitle: ch.snippet?.title || id, channelId: ch.id };
}

async function videoDetails(ids: string[], fetchImpl: Fetch): Promise<SourceVideo[]> {
    if (!ids.length) return [];
    const data = await get('videos', { part: 'snippet,statistics,contentDetails', id: ids.slice(0, 50).join(',') }, fetchImpl);
    return (data.items || []).map((v: any) => ({
        videoId: v.id,
        title: v.snippet?.title || '',
        channelId: v.snippet?.channelId || '',
        channelTitle: v.snippet?.channelTitle || '',
        publishedAt: v.snippet?.publishedAt || '',
        durationS: isoDurationSeconds(v.contentDetails?.duration),
        views: Number(v.statistics?.viewCount) || 0,
        likes: Number(v.statistics?.likeCount) || 0,
        comments: Number(v.statistics?.commentCount) || 0,
        url: `https://www.youtube.com/watch?v=${v.id}`,
        thumbnail: v.snippet?.thumbnails?.medium?.url || v.snippet?.thumbnails?.default?.url || null,
    }));
}

/** Recent videos from one approved source (most recent 25). */
export async function sourceVideos(source: AutopilotSource, fetchImpl: Fetch = fetch): Promise<SourceVideo[]> {
    const playlistId = source.type === 'playlist' ? source.id : (await uploadsPlaylist(source.id, fetchImpl)).playlistId;
    const items = await get('playlistItems', { part: 'contentDetails', playlistId, maxResults: '25' }, fetchImpl);
    const ids = (items.items || []).map((i: any) => i.contentDetails?.videoId).filter(Boolean);
    return videoDetails(ids, fetchImpl);
}

/** One video's details by id (1 quota unit). */
export async function videoById(videoId: string, fetchImpl: Fetch = fetch): Promise<SourceVideo | null> {
    const [video] = await videoDetails([videoId], fetchImpl);
    return video || null;
}

/** The video id in a YouTube watch / youtu.be / shorts / live link, or null. */
export function youtubeVideoId(url: string): string | null {
    const m = /^https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|live\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/.exec(String(url || '').trim());
    return m ? m[1] : null;
}

/** Resolves a channel id / @handle to its id and name (to show and store an approved source). */
export async function resolveChannel(id: string, fetchImpl: Fetch = fetch) {
    const { channelId, channelTitle } = await uploadsPlaylist(id, fetchImpl);
    return { channelId, channelTitle };
}

/**
 * Niche search: the most-viewed medium/long videos about `query` from the last `days` days.
 * Suggestions only (100 quota units per call): the user approves a channel before it is clipped.
 */
export async function nicheSearch(query: string, { days = 7, regionCode = '' } = {}, fetchImpl: Fetch = fetch): Promise<SourceVideo[]> {
    const publishedAfter = new Date(Date.now() - days * 86400000).toISOString();
    const params: Record<string, string> = { part: 'snippet', type: 'video', q: query.slice(0, 100), order: 'viewCount', publishedAfter, maxResults: '15', videoDuration: 'medium' };
    if (regionCode) params.regionCode = regionCode;
    const data = await get('search', params, fetchImpl);
    const ids = (data.items || []).map((i: any) => i.id?.videoId).filter(Boolean);
    return videoDetails(ids, fetchImpl);
}

/**
 * How much a video is taking off right now: views per hour since publishing, damped for age, with
 * a small boost for engagement and for matching the niche keywords. Higher = better clip source.
 */
export function momentumScore(v: SourceVideo, keywords: string[] = [], now = Date.now()): number {
    const hours = Math.max(1, (now - Date.parse(v.publishedAt)) / 3600000);
    const velocity = v.views / hours;
    const engagement = v.views ? (v.likes + 2 * v.comments) / v.views : 0;
    const title = v.title.toLowerCase();
    const match = keywords.some((k) => k && title.includes(k.toLowerCase())) ? 1.3 : 1;
    return Math.round(velocity * (1 + Math.min(engagement * 10, 1)) * match * 100) / 100;
}

/** Picks the source videos worth clipping: long enough to cut, within the length limit, not seen before. */
export function pickSourceVideos(
    videos: SourceVideo[],
    { seen, keywords = [], minDurationS = 120, maxDurationS = 60 * 60, maxAgeDays = 14, limit = 1, now = Date.now() }: { seen: Set<string>; keywords?: string[]; minDurationS?: number; maxDurationS?: number; maxAgeDays?: number; limit?: number; now?: number }
): SourceVideo[] {
    return videos
        .filter((v) => !seen.has(v.videoId))
        .filter((v) => v.durationS >= minDurationS && v.durationS <= maxDurationS)
        .filter((v) => now - Date.parse(v.publishedAt) <= maxAgeDays * 86400000)
        .sort((a, b) => momentumScore(b, keywords, now) - momentumScore(a, keywords, now))
        .slice(0, limit);
}
