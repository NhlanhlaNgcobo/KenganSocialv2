/** Seconds of padding around each fetched moment (keyframes are forced at the cuts). */
export const SECTION_PAD = 1.5;

/** The time ranges to download at full quality for the chosen moments, padded. */
export function sectionsFor(clips: { id: string; start: number; end: number }[], pad = SECTION_PAD) {
    return clips.map((c) => ({ id: c.id, start: Math.max(0, c.start - pad), end: c.end + pad }));
}
