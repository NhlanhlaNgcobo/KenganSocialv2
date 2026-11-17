/**
 * One clip project at a time in this process (transcription and rendering are CPU-heavy). Shared
 * by the Clips page and Autopilot so they never render at the same time.
 */
let running = Promise.resolve();

export function enqueueClipJob(task) {
    const next = running.then(task, task);
    running = next.then(() => undefined, () => undefined);
    return next;
}
