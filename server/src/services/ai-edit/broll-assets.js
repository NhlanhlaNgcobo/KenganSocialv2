/**
 * AI Edit: finds a stock clip (Pexels) or, failing that, a licensed photo (Openverse) for each B-roll cue.
 * Searches go through the same cached stock-search service the editor's Stock panel uses.
 */
import { searchBrollVideos, searchStockImages } from '../stock-search.js';

const orientationFor = (ratio) => (ratio === '16:9' ? 'landscape' : ratio === '1:1' ? 'square' : 'portrait');

function pick(items, used, minDuration) {
    const fresh = items.filter((i) => !used.has(`${i.source}:${i.id}`));
    const long = fresh.filter((i) => i.kind !== 'video' || !i.duration || i.duration >= minDuration);
    return long[0] || fresh[0] || null;
}

/**
 * @param {Array<{start:number,end:number,query:string}>} cues
 * @param {{ratio?:string, search?:{videos:Function, images:Function}}} opts
 * @returns {Promise<{cues:Array, note:string|null}>} cues that found media, each with an `asset`
 */
export async function resolveBroll(cues, { ratio = '9:16', search } = {}) {
    if (!cues?.length) return { cues: [], note: null };
    const videos = search?.videos || searchBrollVideos;
    const images = search?.images || searchStockImages;
    const orientation = orientationFor(ratio);
    const used = new Set();
    const out = [];
    let failed = 0;
    for (const cue of cues) {
        const length = cue.end - cue.start;
        let asset = null;
        try {
            asset = pick(await videos(cue.query, orientation, 10), used, length);
            if (!asset) asset = pick(await images(cue.query, 10), used, 0);
        } catch (error) {
            failed += 1;
            console.warn('[AI Edit] B-roll search failed:', error.message);
        }
        if (!asset) continue;
        used.add(`${asset.source}:${asset.id}`);
        out.push({
            ...cue,
            asset: {
                kind: asset.kind,
                source: asset.source,
                id: String(asset.id),
                fileUrl: asset.fileUrl,
                thumb: asset.thumb || null,
                width: asset.width || null,
                height: asset.height || null,
                duration: asset.duration || null,
                license: asset.license || null,
                attribution: asset.attribution || null,
            },
        });
    }
    let note = null;
    if (!out.length) note = failed ? 'B-roll search is unavailable right now, so no cutaways were added.' : 'No matching stock footage was found for the B-roll moments.';
    else if (out.length < cues.length) note = `Stock footage was found for ${out.length} of ${cues.length} B-roll moments.`;
    return { cues: out, note };
}
