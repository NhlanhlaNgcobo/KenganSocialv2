/**
 * When a cut gets a template's transition. A dissolve on every jump cut of a talk reads as a
 * mistake; editors keep dissolves and dips for real jumps in time and use whips, flashes and zooms
 * on jump cuts. Same rule as AI Edit's planner (server/src/services/ai-edit/enhance.js).
 */
import type { ClipTransition, TransitionType } from '../types';

/** Transitions that read as a hard cut with motion: fine on a jump cut inside one talk. */
export const JUMP_FRIENDLY: ReadonlySet<TransitionType> = new Set<TransitionType>([
    'flash',
    'zoomin',
    'glitchbands',
    'ks-whip-carry',
    'ks-crash-reveal',
    'ks-spin-catch',
    'ks-focus-snap',
]);

/**
 * The transition for the cut between two pieces of the same source, or null for a hard cut.
 * @param gap  source seconds skipped at the cut (next start − previous end)
 */
export function cutTransition(transition: ClipTransition | null | undefined, { prevLength, nextLength, gap }: { prevLength: number; nextLength: number; gap: number }): ClipTransition | null {
    if (!transition) return null;
    const jump = Math.abs(gap);
    if (jump < 0.25) return null; // the same take carries on
    if (jump < 1 && !JUMP_FRIENDLY.has(transition.type)) return null;
    // Centred on the cut, so each side gives up half; keep most of both pieces visible.
    const duration = Math.min(transition.duration, 0.8 * Math.min(prevLength, nextLength));
    if (duration < 0.15) return null;
    return { type: transition.type, duration: Math.round(duration * 100) / 100 };
}
