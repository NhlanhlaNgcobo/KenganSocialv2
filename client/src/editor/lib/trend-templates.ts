import type { AutoCutTemplate } from './templates';
import type { ClipEffect, ClipTransition } from '../types';

export interface RecipeShot {
    label: string;
    seconds: number;
    speed?: number;
    sourcePosition?: number;
    transition?: ClipTransition | null;
    effects?: ClipEffect[];
    title?: string;
    overlay?: 'inset' | 'split';
    repeatSource?: number;
}
const transition = (type: ClipTransition['type'], duration = 0.4): ClipTransition => ({ type, duration });
const fx = (type: ClipEffect['type'], amount = 0.45): ClipEffect[] => [{ type, amount }];
// Cuts between the signature accents: short, punchy and varied (8-20 frames), so no cut is a dead hard cut.
const BETWEEN: ClipTransition[] = [transition('ks-whip-carry', 0.3), transition('flash', 0.2), transition('ks-focus-snap', 0.25), transition('zoomin', 0.3)];
const common = { ratio: '9:16' as const, strategy: 'even' as const, clipSeconds: [1, 4] as [number, number], fill: true, framing: 'none' as const, captions: null, filter: 'none' as const, transitions: BETWEEN };

export const TREND_TEMPLATES: AutoCutTemplate[] = [
    { ...common, id: 'ks-video-drop-switch', name: 'Drop Switch', description: 'A quiet setup, lens-cover reveal, three fast details and a held payoff. Assign before and after footage to the slots.', targetSeconds: 12, hookText: 'Same place. New energy.', recipe: [
        { label: 'Before', seconds: 2 }, { label: 'Reveal', seconds: 3, transition: transition('ks-lens-cover', 0.5), effects: fx('ks-exposure-hit', 0.3) },
        { label: 'Detail 1', seconds: 1 }, { label: 'Detail 2', seconds: 1 }, { label: 'Detail 3', seconds: 1 }, { label: 'After', seconds: 4, transition: transition('ks-focus-snap') },
    ] },
    { ...common, id: 'ks-video-velocity-run', name: 'Velocity Run', description: 'Editable slow and fast speed blocks with impact cuts. Best with high-frame-rate action footage; these are stepped speeds, not optical-flow ramps.', targetSeconds: 15, filter: 'drama', recipe: [
        { label: 'Slow opening', seconds: 3, speed: 0.5 }, { label: 'Accelerate', seconds: 1, speed: 2 }, { label: 'Impact', seconds: 3, speed: 0.6, transition: transition('ks-whip-carry'), effects: fx('ks-impact-shake', 0.5) },
        { label: 'Fast travel', seconds: 1, speed: 2.5 }, { label: 'Hero movement', seconds: 4, speed: 0.5, transition: transition('ks-spin-catch') }, { label: 'Settle', seconds: 3 },
    ] },
    { ...common, id: 'ks-video-camera-roll', name: 'Camera Roll Diary', description: 'Eight memories, alternating image movement, a paired postcard and a paper-tear chapter change.', targetSeconds: 18, filter: 'film-warm', framing: 'kenburns', hookText: 'A few things I want to remember', recipe: [
        { label: 'Opening memory', seconds: 3 }, { label: 'Small detail', seconds: 2 }, { label: 'People', seconds: 2, overlay: 'split' }, { label: 'Place', seconds: 2, transition: transition('ks-tear-through', 0.55) },
        { label: 'Moment', seconds: 2 }, { label: 'Texture', seconds: 2 }, { label: 'Favourite', seconds: 2 }, { label: 'Last memory', seconds: 3 },
    ] },
    { ...common, id: 'ks-video-proof-first', name: 'Proof First', description: 'Lead with the result, show three steps, then hold the proof and your call to action. Every title is editable.', targetSeconds: 20, hookText: 'Here is what changed', ctaText: 'See how it works', recipe: [
        { label: 'Result first', seconds: 3, title: 'THE RESULT' }, { label: 'Starting point', seconds: 3, transition: transition('ks-crash-reveal'), title: 'BEFORE' },
        { label: 'Step one', seconds: 3, title: '01 / THE CHANGE' }, { label: 'Step two', seconds: 3, title: '02 / THE PROCESS' },
        { label: 'Evidence', seconds: 5, transition: transition('ks-focus-snap'), title: 'THE PROOF' }, { label: 'Next step', seconds: 3 },
    ] },
    { ...common, id: 'ks-video-reaction-receipt', name: 'Reaction + Receipt', description: 'Keep the opening reaction in an inset over the evidence, then let the punchline take the full screen.', targetSeconds: 15, recipe: [
        { label: 'Reaction', seconds: 2, title: 'Wait. Watch this.' }, { label: 'Evidence', seconds: 5, overlay: 'inset', transition: transition('ks-shutter-roll') },
        { label: 'Context', seconds: 4, overlay: 'inset' }, { label: 'Punchline', seconds: 4, transition: transition('ks-elastic-pull'), effects: fx('ks-impact-shake', 0.25) },
    ] },
    { ...common, id: 'ks-video-fit-check', name: 'Fit Check Switch', description: 'Four outfit reveals alternate lens-cover and whip cuts, with a short detail shot between looks.', targetSeconds: 12, recipe: [
        { label: 'Look 01', seconds: 2.5, title: 'LOOK 01' }, { label: 'Detail 01', seconds: 0.5 }, { label: 'Look 02', seconds: 2.5, title: 'LOOK 02', transition: transition('ks-lens-cover') },
        { label: 'Detail 02', seconds: 0.5 }, { label: 'Look 03', seconds: 2.5, title: 'LOOK 03', transition: transition('ks-whip-carry') }, { label: 'Detail 03', seconds: 0.5 },
        { label: 'Look 04', seconds: 3, title: 'LOOK 04', transition: transition('ks-lens-cover') },
    ] },
    { ...common, id: 'ks-video-desk-to-done', name: 'Desk to Done', description: 'A before shot, three numbered steps, and an after reveal with a comparison inset.', targetSeconds: 20, recipe: [
        { label: 'Before', seconds: 3, title: 'START HERE' }, { label: 'Step 1', seconds: 4, title: '01 / CLEAR IT' }, { label: 'Step 2', seconds: 4, title: '02 / BUILD IT' },
        { label: 'Step 3', seconds: 4, title: '03 / FINISH IT' }, { label: 'After', seconds: 5, overlay: 'inset', transition: transition('ks-focus-snap'), title: 'THAT IS BETTER' },
    ] },
    { ...common, id: 'ks-video-city-postcard', name: 'City Postcard', description: 'Wide shots and tiny details alternate, with one prism chapter change and warm highlight bloom.', targetSeconds: 18, filter: 'golden', framing: 'slow-zoom', hookText: 'Somewhere worth slowing down', recipe: [
        { label: 'Arrival', seconds: 4, effects: fx('ks-halation', 0.3) }, { label: 'Street detail', seconds: 2 }, { label: 'Wide view', seconds: 4, transition: transition('ks-prism-pass', 0.55) },
        { label: 'Local detail', seconds: 2 }, { label: 'Evening', seconds: 3, effects: fx('ks-halation', 0.4) }, { label: 'Goodbye', seconds: 3 },
    ] },
    { ...common, id: 'ks-video-mic-drop', name: 'Mic Drop Insight', description: 'A claim, its explanation, evidence, and a final thought. Source positions advance through the same interview when one video fills the slots.', targetSeconds: 25, framing: 'punch', hookText: 'The part nobody tells you', recipe: [
        { label: 'Opening claim', seconds: 4, sourcePosition: 0 }, { label: 'Explanation', seconds: 8, sourcePosition: 0.2 }, { label: 'Evidence', seconds: 7, sourcePosition: 0.5, transition: transition('ks-focus-snap') },
        { label: 'Final thought', seconds: 6, sourcePosition: 0.8 },
    ] },
    { ...common, id: 'ks-video-return-ticket', name: 'Return Ticket', description: 'A ten-second visual round trip that repeats the opening shot at the end. Adjust the final trim to match your movement for a loop.', targetSeconds: 10, recipe: [
        { label: 'Opening', seconds: 2, sourcePosition: 0 }, { label: 'Go', seconds: 2, transition: transition('ks-whip-carry') }, { label: 'Explore', seconds: 2, transition: transition('ks-elastic-pull') },
        { label: 'Return', seconds: 2, transition: transition('ks-crash-reveal') }, { label: 'Opening reprise', seconds: 2, sourcePosition: 0, repeatSource: 0 },
    ] },
    // Formats seen across TikTok/CapCut in late 2026. Shot lengths sit on half-second steps so
    // "Cut on the beat" with your own song only nudges each cut a little.
    { ...common, id: 'ks-video-photo-dump', name: 'Photo Dump', description: 'Twelve quick frames on the beat: photos or short clips, one per beat, with a held last frame. Best with "Cut on the beat" and your own song.', targetSeconds: 12, framing: 'kenburns', filter: 'film-warm', hookText: 'recent camera roll', recipe: [
        ...Array.from({ length: 11 }, (_, i) => ({ label: `Frame ${i + 1}`, seconds: i < 4 ? 1 : 0.5 + (i % 2) * 0.5 })),
        { label: 'Last frame', seconds: 3, transition: transition('fade', 0.5) },
    ] },
    { ...common, id: 'ks-video-day-in-my-life', name: 'Day in My Life', description: 'Morning to night in timestamped chapters: wake up, coffee, work, move, food, evening, lights out.', targetSeconds: 24, filter: 'film-warm', hookText: 'a day in my life', recipe: [
        { label: 'Wake up', seconds: 3, title: '6:30 AM' }, { label: 'Coffee', seconds: 3, title: '7:00 AM' }, { label: 'Work', seconds: 4, title: '9:00 AM', transition: transition('slideleft', 0.4) },
        { label: 'Move', seconds: 3, title: '12:30 PM' }, { label: 'Food', seconds: 3, title: '1:00 PM' }, { label: 'Evening', seconds: 4, title: '6:00 PM', transition: transition('ks-luma-bloom', 0.5) },
        { label: 'Lights out', seconds: 4, title: '10:30 PM', transition: transition('fade', 0.6) },
    ] },
    { ...common, id: 'ks-video-grwm', name: 'Get Ready With Me', description: 'Talking GRWM: bare start, product steps in close-up while you keep talking, then the full look reveal.', targetSeconds: 25, framing: 'punch', hookText: 'get ready with me', recipe: [
        { label: 'Bare start', seconds: 4, sourcePosition: 0 }, { label: 'Step 1 close-up', seconds: 4, sourcePosition: 0.2 }, { label: 'Step 2 close-up', seconds: 4, sourcePosition: 0.4 },
        { label: 'Step 3 close-up', seconds: 4, sourcePosition: 0.6 }, { label: 'Final touches', seconds: 3, sourcePosition: 0.8 },
        { label: 'The look', seconds: 6, transition: transition('ks-lens-cover', 0.5), effects: fx('ks-halation', 0.35), title: 'DONE' },
    ] },
    { ...common, id: 'ks-video-wearing-vs-styling', name: 'Wearing vs Styling', description: 'One piece, two ways: how most people wear it, then how you style it. Hard switch on the drop.', targetSeconds: 12, recipe: [
        { label: 'Wearing it', seconds: 3, title: 'HOW THEY WEAR IT' }, { label: 'Detail', seconds: 1 },
        { label: 'Styling it', seconds: 4, title: 'HOW I STYLE IT', transition: transition('ks-whip-carry', 0.3), effects: fx('ks-exposure-hit', 0.3) },
        { label: 'Detail', seconds: 1 }, { label: 'Full look', seconds: 3, transition: transition('zoomin', 0.3) },
    ] },
    { ...common, id: 'ks-video-glow-up', name: 'Glow-Up Reveal', description: 'Before, a slow build, then a flash reveal on the drop. Works for transformations, renovations and progress checks.', targetSeconds: 14, hookText: 'wait for it', recipe: [
        { label: 'Before', seconds: 3, title: 'BEFORE' }, { label: 'Build 1', seconds: 1.5 }, { label: 'Build 2', seconds: 1.5 }, { label: 'Build 3', seconds: 1 },
        { label: 'After', seconds: 5, title: 'AFTER', transition: transition('flash', 0.2), effects: fx('ks-impact-shake', 0.4) },
        { label: 'Side by side', seconds: 2, overlay: 'split' },
    ] },
    { ...common, id: 'ks-video-year-recap', name: 'A Random Day In…', description: 'Year recap, one clip per month with the month as a title. Twelve beats, warm film look.', targetSeconds: 24, filter: 'film-warm', hookText: 'a random day in every month', recipe: [
        ...['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER']
            .map((m, i) => ({ label: m[0] + m.slice(1).toLowerCase(), seconds: 2, title: m, ...(i === 6 ? { transition: transition('ks-tear-through', 0.5) } : {}) })),
    ] },
    { ...common, id: 'ks-video-slowmo-beat', name: 'Slow-Mo on the Drop', description: 'Normal speed build-up, then slow motion lands on the drop with an impact hit. Use 60 fps footage if you have it.', targetSeconds: 13, filter: 'drama', recipe: [
        { label: 'Build 1', seconds: 1.5 }, { label: 'Build 2', seconds: 1.5 }, { label: 'Build 3', seconds: 1 },
        { label: 'The drop', seconds: 5, speed: 0.4, transition: transition('flash', 0.2), effects: fx('ks-impact-shake', 0.5) },
        { label: 'Back to speed', seconds: 2, speed: 1.5 }, { label: 'Hold', seconds: 2, speed: 0.6 },
    ] },
    { ...common, id: 'ks-video-item-by-item', name: 'Item by Item', description: 'Gift basket, haul or packing video: each item gets one beat and a label, then the full reveal.', targetSeconds: 15, hookText: 'everything inside', recipe: [
        { label: 'Empty', seconds: 2 }, ...Array.from({ length: 6 }, (_, i) => ({ label: `Item ${i + 1}`, seconds: 1.5, title: `ITEM ${i + 1}` })),
        { label: 'Full reveal', seconds: 4, transition: transition('ks-lens-cover', 0.5), effects: fx('ks-halation', 0.3) },
    ] },
    { ...common, id: 'ks-video-challenge-reps', name: 'Challenge Reps', description: 'Gym or calisthenics challenge: the setup, rep cuts on the beat with a counter, and the finish hold.', targetSeconds: 14, filter: 'drama', hookText: 'can you do this?', recipe: [
        { label: 'Setup', seconds: 2 }, ...Array.from({ length: 8 }, (_, i) => ({ label: `Rep ${i + 1}`, seconds: 1, title: `${i + 1}` })),
        { label: 'Finish', seconds: 4, speed: 0.6, transition: transition('ks-crash-reveal'), effects: fx('ks-impact-shake', 0.4) },
    ] },
];
