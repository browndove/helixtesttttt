/**
 * Client for the facility-wide parts of the scheduling API (/api/v1/scheduling/*), called
 * through the /api/proxy/scheduling pass-through (which adds facility_id). The admin panel
 * only holds facility-wide settings; per-roster settings live in the scheduling app.
 *
 * Shapes follow the backend Swagger (api-prod /swagger/doc.json, Dec 2026):
 *   shift-types              GET/PUT, DELETE /{code}   facility shift codes (PUT upserts one)
 *   clock-settings           GET/PUT                   clock-in rules (partial update)
 *   clock-zones              (src/lib/geofence.ts)     clock-in locations
 *   roster-visibility        GET/PUT                   who sees other departments' rosters
 *   leave-windows/{year}     GET, POST /publish        annual leave-month window
 */

import { isSchedulingOffError, publishSchedulingEnabled } from '@/lib/facility-product';

export const SCHEDULING_OFF_MESSAGE = 'Scheduling is turned off for your facility.';

export class RosterApiError extends Error {
    constructor(message: string, public status: number) {
        super(message);
    }
}

type Query = Record<string, string | number | null | undefined>;

export async function schedFetch<T>(
    path: string,
    { method = 'GET', query, body }: { method?: string; query?: Query; body?: unknown } = {},
): Promise<T> {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query || {})) {
        if (v != null && v !== '') qs.set(k, String(v));
    }
    const res = await fetch(`/api/proxy/scheduling/${path}${qs.size ? `?${qs}` : ''}`, {
        method,
        credentials: 'include',
        headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data: unknown = null;
    try {
        data = text ? JSON.parse(text) : null;
    } catch {
        data = null;
    }
    if (!res.ok) {
        if (isSchedulingOffError(res.status, data)) {
            // Turned off while the page was open: the workspace switches to its "turned off" screen.
            publishSchedulingEnabled(false);
            throw new RosterApiError(SCHEDULING_OFF_MESSAGE, res.status);
        }
        const rec = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
        const msg = [rec.message, rec.detail, rec.error].find(v => typeof v === 'string' && v.trim()) as string | undefined;
        throw new RosterApiError(
            res.status === 403 ? 'You need schedule access to change this.' : msg || `Request failed (${res.status})`,
            res.status,
        );
    }
    return data as T;
}

export const errorText = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong');
export const isNotFound = (err: unknown) => err instanceof RosterApiError && err.status === 404;

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : 0);
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const rec = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown) => (Array.isArray(v) ? v : []);

/* ── Shift types (facility-wide codes) ───────────────────────── */
export type ShiftType = {
    code: string;
    label: string;
    start_time: string;
    end_time: string;
    hours: number;
    is_working: boolean;
    sort_order: number;
};

/** A time of day as HH:MM. The API sends "HH:MM[:SS]" or a pg time ({ Microseconds, Valid }). */
function clockTime(v: unknown): string {
    if (typeof v === 'string') return v.slice(0, 5);
    const t = rec(v);
    if (t.Valid === false || typeof t.Microseconds !== 'number') return '';
    const mins = Math.round(t.Microseconds / 60_000_000) % (24 * 60);
    return `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
}

/** hours may come back as a number, a string or a pg numeric ({int, exp}). */
export function normalizeShiftType(raw: unknown): ShiftType {
    const r = rec(raw);
    const h = r.hours;
    let hours = num(h);
    if (h && typeof h === 'object') {
        const n = h as { int?: unknown; exp?: unknown };
        if (typeof n.int === 'number' && typeof n.exp === 'number') hours = n.int * 10 ** n.exp;
    }
    return {
        code: str(r.code),
        label: str(r.label),
        start_time: clockTime(r.start_time),
        end_time: clockTime(r.end_time),
        hours,
        is_working: r.is_working !== false,
        sort_order: num(r.sort_order),
    };
}

export function listShiftTypes(raw: unknown): ShiftType[] {
    const r = rec(raw);
    const list = Array.isArray(raw) ? raw : arr(r.shift_types ?? r.items ?? r.data);
    return list.map(normalizeShiftType).filter(s => s.code).sort((a, b) => a.sort_order - b.sort_order || a.code.localeCompare(b.code));
}

/** Hours between two HH:MM times; an end at or before the start runs past midnight. */
export function shiftHours(start: string, end: string): number {
    const m = (t: string) => {
        const [h, mi] = t.split(':').map(Number);
        return Number.isFinite(h) && Number.isFinite(mi) ? h * 60 + mi : NaN;
    };
    const a = m(start);
    const b = m(end);
    if (Number.isNaN(a) || Number.isNaN(b)) return 0;
    const diff = b > a ? b - a : b + 24 * 60 - a;
    return Math.round((diff / 60) * 100) / 100;
}

/* ── Clock-in rules ──────────────────────────────────────────── */
export type ClockMode = 'confirm' | 'automatic';
export type ClockSettings = {
    time_zone: string;
    mode: ClockMode;
    /** Clock-in only counts inside an enabled zone. */
    boundary_enabled: boolean;
    early_arrival_minutes: number;
    short_tolerance_minutes: number;
    auto_close_minutes: number;
    clock_out_reminder_minutes: number;
    gps_tolerance_m: number;
    max_accuracy_m: number;
};

export const CLOCK_DEFAULTS: ClockSettings = {
    time_zone: 'Africa/Accra',
    mode: 'confirm',
    boundary_enabled: false,
    early_arrival_minutes: 30,
    short_tolerance_minutes: 10,
    auto_close_minutes: 120,
    clock_out_reminder_minutes: 15,
    gps_tolerance_m: 100,
    max_accuracy_m: 200,
};

export function normalizeClockSettings(raw: unknown): ClockSettings & { enabledIncludeZones: number } {
    const r = rec(rec(raw).data ?? raw);
    const n = (k: keyof ClockSettings) => (typeof r[k] === 'number' ? (r[k] as number) : CLOCK_DEFAULTS[k] as number);
    const zones = arr(r.zones).map(rec);
    return {
        time_zone: str(r.time_zone) || CLOCK_DEFAULTS.time_zone,
        mode: r.mode === 'automatic' ? 'automatic' : 'confirm',
        boundary_enabled: r.boundary_enabled === true,
        early_arrival_minutes: n('early_arrival_minutes'),
        short_tolerance_minutes: n('short_tolerance_minutes'),
        auto_close_minutes: n('auto_close_minutes'),
        clock_out_reminder_minutes: n('clock_out_reminder_minutes'),
        gps_tolerance_m: n('gps_tolerance_m'),
        max_accuracy_m: n('max_accuracy_m'),
        enabledIncludeZones: zones.filter(z => z.enabled !== false && str(z.kind || z.type || 'include') !== 'exclude').length,
    };
}

/* ── People ──────────────────────────────────────────────────── */
export type Person = { id: string; name: string; sub: string };

export function personFromStaff(raw: unknown): Person | null {
    const r = rec(raw);
    const id = str(r.id) || str(r.user_id) || str(r.staff_id);
    if (!id) return null;
    const name = str(r.display_name).trim() || [str(r.first_name), str(r.last_name)].filter(Boolean).join(' ') || str(r.email) || 'Unnamed';
    return { id, name, sub: str(r.job_title) || str(r.position_title) || str(r.email) };
}

export function initialsOf(name: string): string {
    return name.split(/\s+/).filter(Boolean).map(w => w[0]).slice(0, 2).join('').toUpperCase() || '?';
}

/* ── Roster visibility (who sees other departments' rosters) ──── */
export type VisibilityMode = 'everyone' | 'own_department' | 'counts_only';
/** viewer_ids see every roster whatever the mode. */
export type RosterVisibility = { mode: VisibilityMode; viewer_ids: string[] };

export function normalizeVisibility(raw: unknown): RosterVisibility & { viewers: Person[]; can_edit: boolean } {
    const r = rec(rec(raw).data ?? raw);
    const mode = str(r.mode);
    const viewers = arr(r.viewers).map(personFromStaff).filter((p): p is Person => !!p);
    return {
        mode: mode === 'own_department' || mode === 'counts_only' ? mode : 'everyone',
        viewer_ids: viewers.map(v => v.id),
        viewers,
        can_edit: r.can_edit !== false,
    };
}

/* ── Annual leave year ───────────────────────────────────────── */
export type LeaveWindow = { year: number; published: boolean; published_at: string };

/** pgtype.Timestamptz may arrive as a string or { Time, Valid }. */
function timestamp(v: unknown): string {
    if (typeof v === 'string') return v;
    const t = rec(v);
    return t.Valid === false ? '' : str(t.Time ?? t.time);
}

export function normalizeLeaveWindow(raw: unknown, year: number): LeaveWindow {
    const r = rec(rec(raw).data ?? raw);
    return { year: num(r.year) || year, published: r.published === true, published_at: timestamp(r.published_at) };
}

export const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
