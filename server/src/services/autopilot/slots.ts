/**
 * Posting slots: the next free times at the configured local times of day (in an IANA timezone),
 * skipping slots already taken by Autopilot posts. Spreads a day's clips instead of dumping them.
 */

/** Offset (ms) of `timeZone` from UTC at `date`. */
function tzOffsetMs(date: Date, timeZone: string): number {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(date);
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
    const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
    return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** The UTC instant of local `HH:MM` on the local calendar day `dayOffset` days from `from`. */
function localTime(from: Date, dayOffset: number, hhmm: string, timeZone: string): Date {
    const [h, m] = hhmm.split(':').map(Number);
    const local = new Date(from.getTime() + tzOffsetMs(from, timeZone));
    const guess = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + dayOffset, h, m);
    // Two passes handle a DST change between `from` and the slot.
    let utc = guess - tzOffsetMs(new Date(guess), timeZone);
    utc = guess - tzOffsetMs(new Date(utc), timeZone);
    return new Date(utc);
}

export function validTimeZone(tz: string): boolean {
    try {
        new Intl.DateTimeFormat('en-US', { timeZone: tz });
        return true;
    } catch {
        return false;
    }
}

/**
 * `count` free slots after `from` (+ `leadMinutes`), at `times` (["09:00","13:00","18:30"]) in
 * `timeZone`, not within 30 minutes of a `taken` time. Looks up to 14 days ahead.
 */
export function nextSlots({ count, times, timeZone, taken = [], from = new Date(), leadMinutes = 20 }: { count: number; times: string[]; timeZone: string; taken?: Date[]; from?: Date; leadMinutes?: number }): Date[] {
    const tz = validTimeZone(timeZone) ? timeZone : 'UTC';
    const valid = [...new Set(times.filter((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t)))].sort();
    const daily = valid.length ? valid : ['12:00'];
    const earliest = from.getTime() + leadMinutes * 60000;
    const busy = taken.map((d) => d.getTime());
    const out: Date[] = [];
    for (let day = 0; day < 14 && out.length < count; day += 1) {
        for (const t of daily) {
            const at = localTime(from, day, t, tz);
            if (at.getTime() < earliest) continue;
            if (busy.some((b) => Math.abs(b - at.getTime()) < 30 * 60000)) continue;
            out.push(at);
            busy.push(at.getTime());
            if (out.length >= count) break;
        }
    }
    return out;
}
