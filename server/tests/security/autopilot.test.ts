import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const HOUR = 3600000;

/** A fake YouTube Data API: records calls and answers channels/playlistItems/videos/search. */
function fakeYouTube(now: number, { quota = false } = {}) {
    const calls: string[] = [];
    const fetchImpl = async (url: string) => {
        const u = new URL(url);
        const endpoint = u.pathname.split('/').pop()!;
        calls.push(endpoint);
        assert.equal(u.searchParams.get('key'), 'test-key', 'API key sent');
        const json = (body: any, status = 200) => ({ ok: status < 400, status, json: async () => body }) as any;
        if (quota) return json({ error: { errors: [{ reason: 'quotaExceeded' }] } }, 403);
        if (endpoint === 'channels') {
            if (u.searchParams.get('forHandle') === '@missing') return json({ items: [] });
            return json({ items: [{ id: 'UCabcdefghijklmnopqrstuv', snippet: { title: 'Approved Pod' }, contentDetails: { relatedPlaylists: { uploads: 'UUabcdefghijklmnopqrstuv' } } }] });
        }
        if (endpoint === 'playlistItems') return json({ items: ['v1', 'v2', 'v3', 'v4'].map((id) => ({ contentDetails: { videoId: id } })) });
        if (endpoint === 'search') return json({ items: [{ id: { videoId: 'v2' } }] });
        if (endpoint === 'videos') {
            const all: Record<string, any> = {
                v1: { dur: 'PT45M', views: 50000, ageH: 48, title: 'Long chat about money' }, // 1 041 views/h
                v2: { dur: 'PT1H2M3S', views: 30000, ageH: 6, title: 'Stoicism and discipline' }, // 5 000 views/h
                v3: { dur: 'PT58S', views: 900000, ageH: 2, title: 'Already a short' }, // too short to clip
                v4: { dur: 'PT20M', views: 10000, ageH: 24 * 30, title: 'Old video' }, // too old
            };
            const ids = (u.searchParams.get('id') || '').split(',');
            return json({
                items: ids.map((id) => ({
                    id,
                    snippet: { title: all[id].title, channelId: 'UCabcdefghijklmnopqrstuv', channelTitle: 'Approved Pod', publishedAt: new Date(now - all[id].ageH * HOUR).toISOString() },
                    statistics: { viewCount: String(all[id].views), likeCount: '100', commentCount: '10' },
                    contentDetails: { duration: all[id].dur },
                })),
            });
        }
        return json({}, 404);
    };
    return { calls, fetchImpl: fetchImpl as any };
}

test('autopilot discovery: approved channel → recent videos, ranked by momentum, filtered and deduplicated', async () => {
    process.env.YOUTUBE_API_KEY = 'test-key';
    const now = Date.now();
    const { sourceVideos, pickSourceVideos, isoDurationSeconds, resolveChannel } = await import('../../src/services/autopilot/youtube-discovery');
    assert.equal(isoDurationSeconds('PT1H2M3S'), 3723);
    assert.equal(isoDurationSeconds('PT58S'), 58);
    assert.equal(isoDurationSeconds('P1DT1S'), 86401);

    const yt = fakeYouTube(now);
    const videos = await sourceVideos({ type: 'channel', id: '@approvedpod' }, yt.fetchImpl);
    assert.deepEqual(yt.calls, ['channels', 'playlistItems', 'videos'], 'about 3 quota units per source');
    assert.equal(videos.length, 4);

    const picked = pickSourceVideos(videos, { seen: new Set(), now, maxDurationS: 90 * 60 });
    assert.deepEqual(picked.map((v) => v.videoId), ['v2'], 'fastest-growing eligible video');
    assert.deepEqual(pickSourceVideos(videos, { seen: new Set(['v2']), now, maxDurationS: 90 * 60 }).map((v) => v.videoId), ['v1'], 'already-clipped videos are skipped');
    assert.deepEqual(pickSourceVideos(videos, { seen: new Set(), now, maxDurationS: 50 * 60 }).map((v) => v.videoId), ['v1'], 'source length limit');
    assert.equal(pickSourceVideos(videos, { seen: new Set(['v1', 'v2']), now }).length, 0, 'shorts and old videos are never sources');

    await assert.rejects(resolveChannel('@missing', yt.fetchImpl), /not found/);
    await assert.rejects(sourceVideos({ type: 'channel', id: '@x' }, fakeYouTube(now, { quota: true }).fetchImpl), (e: any) => e.code === 'YOUTUBE_QUOTA');
    delete process.env.YOUTUBE_API_KEY;
    await assert.rejects(sourceVideos({ type: 'playlist', id: 'PLxxxxxxxxxx' }, yt.fetchImpl), (e: any) => e.code === 'YOUTUBE_API_KEY_MISSING');
});

test('autopilot niche search suggests, ranked by momentum with keyword match', async () => {
    process.env.YOUTUBE_API_KEY = 'test-key';
    const now = Date.now();
    const { nicheSearch, momentumScore } = await import('../../src/services/autopilot/youtube-discovery');
    const yt = fakeYouTube(now);
    const found = await nicheSearch('stoicism', { days: 7 }, yt.fetchImpl);
    assert.deepEqual(yt.calls, ['search', 'videos']);
    assert.equal(found[0].videoId, 'v2');
    const v = found[0];
    assert.ok(momentumScore(v, ['stoicism'], now) > momentumScore(v, ['cooking'], now), 'niche keywords boost');
    delete process.env.YOUTUBE_API_KEY;
});

test('autopilot slots: local posting times in the chosen timezone, spread and never doubled', async () => {
    const { nextSlots, validTimeZone } = await import('../../src/services/autopilot/slots');
    // 2026-11-17 06:00 UTC = 08:00 in Johannesburg (UTC+2).
    const from = new Date('2026-11-17T06:00:00Z');
    const slots = nextSlots({ count: 4, times: ['09:00', '18:00', '13:00'], timeZone: 'Africa/Johannesburg', from });
    assert.deepEqual(slots.map((d) => d.toISOString()), ['2026-11-17T07:00:00.000Z', '2026-11-17T11:00:00.000Z', '2026-11-17T16:00:00.000Z', '2026-11-18T07:00:00.000Z']);
    const next = nextSlots({ count: 1, times: ['09:00', '13:00'], timeZone: 'Africa/Johannesburg', from, taken: [slots[0]] });
    assert.equal(next[0].toISOString(), '2026-11-17T11:00:00.000Z', 'taken slot skipped');
    // Lead time: 08:50 local leaves too little time before 09:00.
    const late = nextSlots({ count: 1, times: ['09:00'], timeZone: 'Africa/Johannesburg', from: new Date('2026-11-17T06:50:00Z') });
    assert.equal(late[0].toISOString(), '2026-11-18T07:00:00.000Z');
    // DST zone: New York 09:00 is 14:00 UTC in November (EST).
    assert.equal(nextSlots({ count: 1, times: ['09:00'], timeZone: 'America/New_York', from })[0].toISOString(), '2026-11-17T14:00:00.000Z');
    assert.equal(validTimeZone('Not/AZone'), false);
    assert.equal(nextSlots({ count: 1, times: ['nonsense'], timeZone: 'Not/AZone', from })[0].toISOString(), '2026-11-17T12:00:00.000Z', 'bad input falls back to 12:00 UTC');
});

test('autopilot copy: Shorts limits, #Shorts tag, source credit, and a fallback when the AI fails', async () => {
    const { finalizeCopy, writeShortCopy } = await import('../../src/services/autopilot/copy');
    const long = finalizeCopy({ title: `<b>${'x'.repeat(150)}</b>`, description: 'Would you do this?', hashtags: ['stoic life', '#discipline', '#discipline', 'a'] }, 'Clip from "Ep 1" by Pod: https://youtu.be/x', 'fallback', 'ai');
    assert.ok(long.title.length <= 100 && !/[<>]/.test(long.title));
    assert.deepEqual(long.hashtags, ['#stoiclife', '#discipline', '#Shorts']);
    assert.match(long.description, /Clip from "Ep 1" by Pod/);
    assert.match(long.description, /#Shorts$/);

    // AI unreachable: the clip finder's own title and caption are used.
    const server = http.createServer((_req, res) => {
        res.statusCode = 500;
        res.end();
    }).listen(0);
    process.env.AI_PROVIDER = 'ollama';
    process.env.OLLAMA_BASE_URL = `http://127.0.0.1:${(server.address() as any).port}`;
    try {
        const copy = await writeShortCopy({ title: 'He quit his job for this', caption: 'The moment it clicked. #career #money' }, { credit: 'Credit line' });
        assert.equal(copy.source, 'finder');
        assert.equal(copy.title, 'He quit his job for this');
        assert.deepEqual(copy.hashtags, ['#career', '#money', '#Shorts']);
        assert.match(copy.description, /^The moment it clicked\./);
    } finally {
        server.close();
        delete process.env.AI_PROVIDER;
    }
});

test('autopilot settings are validated and capped (YouTube upload quota, times, timezone)', async () => {
    const { sanitizeConfig } = await import('../../src/services/autopilot/config');
    const out = sanitizeConfig({ enabled: true, clipsPerDay: 50, minScore: -5, privacyStatus: 'everyone', postTimes: ['25:00', '18:00', '09:00', '09:00'], timeZone: 'Mars/Base', keywords: ['  stoicism ', 'stoicism', 'x'.repeat(80)], runEveryHours: 1, approvalRequired: 'no' });
    assert.equal(out.enabled, true);
    assert.equal(out.clipsPerDay, 6);
    assert.equal(out.minScore, 0);
    assert.equal(out.privacyStatus, undefined);
    assert.deepEqual(out.postTimes, ['09:00', '18:00']);
    assert.equal(out.timeZone, undefined);
    assert.deepEqual(out.keywords, ['stoicism', 'x'.repeat(40)]);
    assert.equal(out.runEveryHours, 6);
    assert.equal(out.approvalRequired, true, 'only an explicit false turns approval off');
    assert.equal(sanitizeConfig({ approvalRequired: false }).approvalRequired, false);
});

test('autopilot pasted links: every YouTube link shape gives the video id; other links are refused', async () => {
    const { youtubeVideoId } = await import('../../src/services/autopilot/youtube-discovery');
    for (const url of [
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        'https://youtube.com/watch?feature=share&v=dQw4w9WgXcQ&t=30',
        'https://youtu.be/dQw4w9WgXcQ?si=abc',
        'https://www.youtube.com/shorts/dQw4w9WgXcQ',
        'https://m.youtube.com/live/dQw4w9WgXcQ',
        '  https://www.youtube.com/embed/dQw4w9WgXcQ  ',
    ]) assert.equal(youtubeVideoId(url), 'dQw4w9WgXcQ', url);
    for (const url of ['https://vimeo.com/123', 'https://www.youtube.com/@channel', 'https://evil.example/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ', '']) assert.equal(youtubeVideoId(url), null, url);
});

test("autopilot: past the AI allowance the finder's copy is used, with no AI call", async () => {
    const { finderCopy } = await import('../../src/services/autopilot/copy.ts');
    const copy = finderCopy({ title: 'He lifted twice his weight', caption: 'Day 12 of the challenge #fitness #gym' }, 'Clip from X');
    assert.equal(copy.source, 'finder');
    assert.equal(copy.title, 'He lifted twice his weight');
    assert.ok(copy.hashtags.includes('#fitness') && copy.hashtags.includes('#Shorts'));
    assert.ok(copy.description.includes('Clip from X'), 'source credit kept');
});
