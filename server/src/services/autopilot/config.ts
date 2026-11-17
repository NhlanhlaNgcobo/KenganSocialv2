/** Autopilot settings: defaults and validation (no side effects, safe to import anywhere). */
import type { AutopilotSource } from './youtube-discovery';
import { validTimeZone } from './slots';

export interface AutopilotConfig {
    enabled: boolean;
    sources: (AutopilotSource & { rightsConfirmedAt: string; rightsConfirmedBy: string })[];
    keywords: string[];
    clipsPerDay: number;
    minScore: number;
    approvalRequired: boolean;
    privacyStatus: 'public' | 'unlisted' | 'private';
    postTimes: string[];
    timeZone: string;
    runEveryHours: number;
    maxSourceMinutes: number;
    captionStyle: string;
    ownerUid: string;
    lastRun?: { at: string; status: string; message: string; sourceVideoId?: string | null; clips?: number } | null;
    nextRunAt?: string | null;
}

export const DEFAULT_CONFIG: Omit<AutopilotConfig, 'ownerUid'> = {
    enabled: false,
    sources: [],
    keywords: [],
    clipsPerDay: 3,
    minScore: 60,
    approvalRequired: true,
    privacyStatus: 'public',
    postTimes: ['09:00', '13:00', '18:00'],
    timeZone: 'Africa/Johannesburg',
    runEveryHours: 24,
    maxSourceMinutes: 60,
    captionStyle: 'bold',
};

/** Cleans a settings update from the app (sources are managed by their own endpoints). */
export function sanitizeConfig(input: any, current: Partial<AutopilotConfig> = {}): Partial<AutopilotConfig> {
    const out: Partial<AutopilotConfig> = {};
    const int = (v: unknown, min: number, max: number, d: number) => {
        const n = Math.round(Number(v));
        return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
    };
    if ('enabled' in input) out.enabled = input.enabled === true;
    if ('keywords' in input && Array.isArray(input.keywords)) out.keywords = [...new Set(input.keywords.map((k: unknown) => String(k).replace(/\s+/g, ' ').trim().slice(0, 40)).filter(Boolean))].slice(0, 5) as string[];
    // YouTube's default upload quota allows about 6 uploads a day.
    if ('clipsPerDay' in input) out.clipsPerDay = int(input.clipsPerDay, 1, 6, current.clipsPerDay ?? 3);
    if ('minScore' in input) out.minScore = int(input.minScore, 0, 100, current.minScore ?? 60);
    if ('approvalRequired' in input) out.approvalRequired = input.approvalRequired !== false;
    if ('privacyStatus' in input && ['public', 'unlisted', 'private'].includes(input.privacyStatus)) out.privacyStatus = input.privacyStatus;
    if ('postTimes' in input && Array.isArray(input.postTimes)) out.postTimes = [...new Set(input.postTimes.map(String).filter((t: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t)))].sort().slice(0, 6) as string[];
    if ('timeZone' in input && typeof input.timeZone === 'string' && validTimeZone(input.timeZone)) out.timeZone = input.timeZone;
    if ('runEveryHours' in input) out.runEveryHours = int(input.runEveryHours, 6, 168, current.runEveryHours ?? 24);
    if ('maxSourceMinutes' in input) out.maxSourceMinutes = int(input.maxSourceMinutes, 5, 180, current.maxSourceMinutes ?? 60);
    if ('captionStyle' in input && typeof input.captionStyle === 'string') out.captionStyle = input.captionStyle.slice(0, 30);
    return out;
}

