/**
 * Client for the roster parts of the scheduling API (/api/v1/scheduling/*), called through
 * the /api/proxy/scheduling pass-through (which adds facility_id).
 *
 * Shapes follow the backend Swagger (api-prod /swagger/doc.json, Nov 2026):
 *   roster-settings  GET/PUT  ranks, pairing, shift rules, rest, approvals, windows (per department)
 *   settings         GET/PUT  department caps; holds hours_per_week and the cubicles (work_areas)
 *   shift-types      GET/PUT  facility shift codes (PUT upserts one code; there is no delete)
 *   targets          GET/PUT  staff needed per shift code (per department)
 *   roster           GET      department roster members
 *   periods          GET      roster periods (for "this roster only" staff rules)
 *
 * Not in the backend yet (the screens show them and say so):
 *   roster-visibility GET/PUT  Other Rosters visibility (facility)
 *   staff-rules       GET/PUT  specific staff rules (per department)
 */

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
const strs = (v: unknown) => arr(v).filter((x): x is string => typeof x === 'string');

/* ── Roster settings ─────────────────────────────────────────── */
export type Seniority = 'senior' | 'mid' | 'junior';
export type PairingValue = 'required' | 'allowed' | 'not_allowed';
export type ApprovalType = 'leave' | 'swap' | 'roster';
export type RosterRank = { id: string; name: string; seniority: Seniority };
export type RosterApproval = { type: ApprovalType; mode: 'any' | 'all'; approvers: string[] };
export type DaysOffRule = { consecutive_shifts: number; rest_days_after: number; shift_codes: string[] };

export type RosterSettings = {
    department_id?: string;
    preparation_period: 'monthly' | 'weekly' | 'daily';
    workstation: { building: string; ward_unit: string };
    ranks: RosterRank[];
    require_senior_rank_id: string | null;
    pairing: Record<string, PairingValue>;
    max_hours_per_shift: number;
    excess_hours: { enabled: boolean; method: 'carry_forward' | 'spread' };
    rest: {
        min_rest_hours: number;
        max_consecutive_days: number;
        min_days_off: number;
        max_days_off: number;
        weekend_day_off: boolean;
        days_off_rules: DaysOffRule[];
    };
    approvals: RosterApproval[];
    staff_review: { enabled: boolean; opens_days_before: number; deadline_days_before: number };
    submission: {
        availability_opens_days_before: number;
        availability_deadline_days_before: number;
        annual_leave_opens_days_before_year_end: number;
        annual_leave_deadline_days_before_year_end: number;
    };
};

export const SENIORITIES: Seniority[] = ['senior', 'mid', 'junior'];
export const SENIORITY_LABEL: Record<Seniority, string> = { senior: 'Senior', mid: 'Mid-level', junior: 'Junior' };
export const PAIRS = ['senior+senior', 'senior+mid', 'senior+junior', 'mid+mid', 'mid+junior', 'junior+junior'];
export const APPROVAL_TYPES: ApprovalType[] = ['leave', 'swap', 'roster'];

export function normalizeRosterSettings(raw: unknown): RosterSettings {
    const r = rec(raw);
    const ws = rec(r.workstation);
    const ex = rec(r.excess_hours);
    const rest = rec(r.rest);
    const review = rec(r.staff_review);
    const sub = rec(r.submission);
    const approvals = arr(r.approvals).map(rec);
    const pairing: Record<string, PairingValue> = {};
    for (const [k, v] of Object.entries(rec(r.pairing))) {
        if (v === 'required' || v === 'allowed' || v === 'not_allowed') pairing[k] = v;
    }
    const period = str(r.preparation_period);
    return {
        department_id: str(r.department_id) || undefined,
        preparation_period: period === 'weekly' || period === 'daily' ? period : 'monthly',
        workstation: { building: str(ws.building), ward_unit: str(ws.ward_unit) },
        ranks: arr(r.ranks).map(rec).map(k => ({
            id: str(k.id),
            name: str(k.name),
            seniority: (SENIORITIES as string[]).includes(str(k.seniority)) ? (k.seniority as Seniority) : 'mid',
        })),
        require_senior_rank_id: str(r.require_senior_rank_id) || null,
        pairing,
        max_hours_per_shift: num(r.max_hours_per_shift),
        excess_hours: { enabled: !!ex.enabled, method: ex.method === 'spread' ? 'spread' : 'carry_forward' },
        rest: {
            min_rest_hours: num(rest.min_rest_hours),
            max_consecutive_days: num(rest.max_consecutive_days),
            min_days_off: num(rest.min_days_off),
            max_days_off: num(rest.max_days_off),
            weekend_day_off: !!rest.weekend_day_off,
            days_off_rules: arr(rest.days_off_rules).map(rec).map(d => ({
                consecutive_shifts: num(d.consecutive_shifts),
                rest_days_after: num(d.rest_days_after),
                shift_codes: strs(d.shift_codes),
            })),
        },
        // Always carry the three approval types, even when none were saved yet.
        approvals: APPROVAL_TYPES.map(type => {
            const found = approvals.find(a => a.type === type);
            return { type, mode: found?.mode === 'all' ? 'all' : 'any', approvers: strs(found?.approvers) };
        }),
        staff_review: { enabled: !!review.enabled, opens_days_before: num(review.opens_days_before), deadline_days_before: num(review.deadline_days_before) },
        submission: {
            availability_opens_days_before: num(sub.availability_opens_days_before),
            availability_deadline_days_before: num(sub.availability_deadline_days_before),
            annual_leave_opens_days_before_year_end: num(sub.annual_leave_opens_days_before_year_end),
            annual_leave_deadline_days_before_year_end: num(sub.annual_leave_deadline_days_before_year_end),
        },
    };
}

/* ── Department settings (PUT replaces the whole row, so keep every field) ── */
export type DepartmentSettings = Record<string, unknown> & {
    hours_per_week: number;
    work_area_kind: string;
    work_areas: string[];
};

export function normalizeDepartmentSettings(raw: unknown): DepartmentSettings {
    const r = rec(raw);
    return {
        ...r,
        hours_per_week: num(r.hours_per_week),
        work_area_kind: str(r.work_area_kind) || 'none',
        work_areas: strs(r.work_areas),
    };
}

/* ── Shift codes ─────────────────────────────────────────────── */
export type ShiftType = {
    code: string;
    label: string;
    start_time: string;
    end_time: string;
    hours: number;
    is_working: boolean;
    sort_order: number;
};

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
        start_time: str(r.start_time).slice(0, 5),
        end_time: str(r.end_time).slice(0, 5),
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

/* ── Targets ─────────────────────────────────────────────────── */
export type ShiftTarget = { code: string; role_id?: string; weekday?: number; target: number };

export function normalizeTargets(raw: unknown): ShiftTarget[] {
    return arr(rec(raw).targets).map(rec).map(t => {
        const out: ShiftTarget = { code: str(t.code), target: num(t.target) };
        if (str(t.role_id)) out.role_id = str(t.role_id);
        if (typeof t.weekday === 'number') out.weekday = t.weekday;
        return out;
    }).filter(t => t.code);
}

/** The plain per-code row (no role, no weekday) is the "min staff" a shift needs. */
export const isPlainTarget = (t: ShiftTarget) => !t.role_id && t.weekday === undefined;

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

/* ── Periods ─────────────────────────────────────────────────── */
export type RosterPeriod = { id: string; start_date: string; end_date: string; status: string };

export function listPeriods(raw: unknown): RosterPeriod[] {
    const list = Array.isArray(raw) ? raw : arr(rec(raw).periods ?? rec(raw).items);
    return list.map(rec).map(p => ({ id: str(p.id), start_date: str(p.start_date).slice(0, 10), end_date: str(p.end_date).slice(0, 10), status: str(p.status) }))
        .filter(p => p.id)
        .sort((a, b) => b.start_date.localeCompare(a.start_date));
}

/* ── Other Rosters visibility (proposed endpoint: roster-visibility) ── */
export type VisibilityMode = 'everyone' | 'own_department' | 'counts_only';
export type RosterVisibility = { mode: VisibilityMode; see_all_user_ids: string[] };

export function normalizeVisibility(raw: unknown): RosterVisibility {
    const r = rec(raw);
    const mode = str(r.mode);
    return {
        mode: mode === 'own_department' || mode === 'counts_only' ? mode : 'everyone',
        see_all_user_ids: strs(r.see_all_user_ids),
    };
}

/* ── Specific staff rules (proposed endpoint: staff-rules) ──────────── */
export type StaffRuleKind = 'only_works' | 'cant_work';
export type StaffRuleDuration = 'always' | 'date_range' | 'this_roster';
export type StaffRuleStrictness = 'must' | 'try';

export type StaffRule = {
    id: string;
    staff_id: string;
    kind: StaffRuleKind;
    /** 0 = Monday … 6 = Sunday (same as targets). Empty = any day. */
    weekdays: number[];
    /** Shift codes. Empty = any shift. */
    shift_codes: string[];
    duration: StaffRuleDuration;
    start_date: string;
    end_date: string;
    period_id: string;
    strictness: StaffRuleStrictness;
};

export function normalizeStaffRules(raw: unknown): StaffRule[] {
    const list = Array.isArray(raw) ? raw : arr(rec(raw).rules);
    return list.map(rec).map(r => ({
        id: str(r.id) || newId(),
        staff_id: str(r.staff_id),
        kind: r.kind === 'cant_work' ? 'cant_work' : 'only_works',
        weekdays: arr(r.weekdays).filter((n): n is number => typeof n === 'number' && n >= 0 && n <= 6),
        shift_codes: strs(r.shift_codes),
        duration: r.duration === 'date_range' || r.duration === 'this_roster' ? r.duration : 'always',
        start_date: str(r.start_date).slice(0, 10),
        end_date: str(r.end_date).slice(0, 10),
        period_id: str(r.period_id),
        strictness: r.strictness === 'try' ? 'try' : 'must',
    }) as StaffRule).filter(r => r.staff_id);
}

export function newId(): string {
    return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `r-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function formatDate(iso: string): string {
    if (!iso) return '';
    const d = new Date(`${iso}T00:00:00`);
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}
