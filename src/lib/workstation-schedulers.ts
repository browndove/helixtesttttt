/**
 * Who schedules each workstation, and appointing schedulers (Go, Dec 23 2026).
 *
 *   GET    /scheduling/places                          every workstation and room roster, each with
 *                                                     `schedulers` (never null) and `scheduler_count`
 *   POST   /scheduling/places/schedulers               { unit_id | department_id, cubicle?, user_ids, until? }
 *   PATCH  /scheduling/places/schedulers/{user_id}     ?unit_id|department_id&cubicle  { until }  (null or "" clears it)
 *   DELETE /scheduling/places/schedulers/{user_id}     ?unit_id|department_id&cubicle
 *
 * A facility admin can use these for any workstation of the facility. cubicle "" is the whole
 * workstation; a workstation and each of its rooms are separate. A room's list holds its own
 * schedulers and the people who schedule the whole workstation (their cubicle is "").
 * Errors: already schedules it 409, not staff at the facility 404.
 *
 * One workstation's people (the unit and department pages):
 *   GET /units/{id}, GET /departments/{id}             `schedulers` of the workstation and of its rooms
 *   GET /scheduling/places/members                     its team, each with a photo and whether they schedule it
 *   PUT /staff/{id}/workstations/{unit_id}             { can_manage_schedule: true } makes someone who works
 *                                                     there its manager (source signup). One per workstation:
 *                                                     409 workstation_has_scheduler; 404 when they don't work there.
 */

import { fetchAllStaffPayload } from '@/lib/fetch-all-staff';
import { appendFacilityIdForProxy } from '@/lib/facility-client';
import { personFromStaff, RosterApiError, SCHEDULING_OFF_MESSAGE, schedFetch, type Person } from '@/lib/roster-api';

export type SchedulerSource = 'signup' | 'assigned';

export type Scheduler = {
    user_id: string;
    /** First Last, for display. */
    name: string;
    first_name: string;
    last_name: string;
    job_title: string;
    photo_url: string;
    source: SchedulerSource;
    /** The room they schedule; '' = the whole workstation. */
    cubicle: string;
    /** Last day of a temporary appointment (YYYY-MM-DD), else ''. */
    until: string;
    assigned_at: string;
    assigned_by_name: string;
};

export type PlaceKind = 'department' | 'ward' | 'cubicle';

/** One roster: a unit or a department, and '' or one of its rooms. */
export type PlaceRef = { unit_id: string; department_id: string; cubicle: string };

/** Someone on a workstation's team. */
export type Member = {
    user_id: string;
    name: string;
    job_title: string;
    photo_url: string;
    /** '' when they don't schedule it. */
    scheduler: '' | SchedulerSource;
    /** The room they work in, when the workstation has rooms. */
    cubicle: string;
};

export type Workstation = {
    key: string;
    name: string;
    kind: PlaceKind;
    unit_id: string;
    department_id: string;
    cubicle: string;
    group_id: string;
    group_name: string;
    schedulers: Scheduler[];
};

const rec = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** "Owusu, Michael" → "Michael Owusu"; first and last name win when both are there. */
function displayName(r: Record<string, unknown>): string {
    const first = str(r.first_name);
    const last = str(r.last_name);
    if (first || last) return [first, last].filter(Boolean).join(' ');
    const name = str(r.name);
    const comma = name.match(/^([^,]+),\s*(.+)$/);
    return comma ? `${comma[2]} ${comma[1]}` : name || 'Unnamed';
}

function normalizeScheduler(raw: unknown): Scheduler | null {
    const r = rec(raw);
    const id = str(r.user_id);
    if (!id) return null;
    return {
        user_id: id,
        name: displayName(r),
        first_name: str(r.first_name),
        last_name: str(r.last_name),
        job_title: str(r.job_title),
        photo_url: str(r.photo_url),
        source: str(r.source) === 'assigned' ? 'assigned' : 'signup',
        cubicle: str(r.cubicle),
        until: str(r.until).slice(0, 10),
        assigned_at: str(r.assigned_at),
        assigned_by_name: str(r.assigned_by_name),
    };
}

export function placeKey(p: { unit_id: string; department_id: string; cubicle: string }): string {
    return `${p.unit_id || `d:${p.department_id}`}|${p.cubicle}`;
}

export function normalizePlaces(raw: unknown): Workstation[] {
    const r = rec(raw);
    const list = Array.isArray(raw) ? raw : Array.isArray(r.data) ? r.data : Array.isArray(r.places) ? r.places : [];
    const out: Workstation[] = [];
    const seen = new Set<string>();
    for (const item of list) {
        const p = rec(item);
        const kind = str(p.kind);
        const unit_id = str(p.unit_id);
        const department_id = str(p.department_id);
        const cubicle = str(p.cubicle);
        // A roster group's own row (roster_group_id) is part of its workstation, not a workstation.
        if ((!unit_id && !department_id) || str(p.roster_group_id)) continue;
        const ws: Workstation = {
            key: '',
            name: str(p.name) || str(p.unit_name) || str(p.department_name) || 'Unnamed workstation',
            kind: kind === 'cubicle' || cubicle ? 'cubicle' : kind === 'department' && !unit_id ? 'department' : 'ward',
            // A unit's roster is stored under a department_id too: the unit is what it is.
            unit_id,
            department_id: unit_id ? '' : department_id,
            cubicle,
            group_id: str(p.group_id) || unit_id || department_id,
            group_name: str(p.group_name) || str(p.unit_name) || str(p.name),
            schedulers: (Array.isArray(p.schedulers) ? p.schedulers : [])
                .map(normalizeScheduler)
                .filter((s): s is Scheduler => !!s),
        };
        ws.key = placeKey(ws);
        if (seen.has(ws.key)) continue;
        seen.add(ws.key);
        out.push(ws);
    }
    return out;
}

/** Who the place query names: the unit (or department) and the room. */
function placeQuery(ws: PlaceRef): Record<string, string> {
    const q: Record<string, string> = ws.unit_id ? { unit_id: ws.unit_id } : { department_id: ws.department_id };
    if (ws.cubicle) q.cubicle = ws.cubicle;
    return q;
}

/** The backend's message, or a plain one for the cases the API documents. */
function friendly(err: unknown, who?: string): Error {
    if (err instanceof RosterApiError) {
        if (err.status === 409) return new Error(`${who || 'That person'} already schedules this workstation.`);
        if (err.status === 404) return new Error(`${who || 'That person'} isn’t staff at this facility.`);
    }
    return err instanceof Error ? err : new Error('Something went wrong');
}

/**
 * Every workstation and room roster with its schedulers. `reported` is false when the server sent
 * no `schedulers` on any of them: a backend from before Dec 23 2026, which doesn't say who
 * schedules what. The list then can't tell "no scheduler" from "not reported".
 */
export async function listWorkstations(): Promise<{ places: Workstation[]; reported: boolean }> {
    const raw = await schedFetch<unknown>('places');
    const r = rec(raw);
    const list = Array.isArray(raw) ? raw : Array.isArray(r.data) ? r.data : Array.isArray(r.places) ? r.places : [];
    return {
        places: normalizePlaces(raw),
        reported: list.length === 0 || list.some(item => Array.isArray(rec(item).schedulers)),
    };
}

export async function appointSchedulers(ws: PlaceRef, userIds: string[], until: string | null, who?: string): Promise<void> {
    try {
        await schedFetch('places/schedulers', {
            method: 'POST',
            body: { ...placeQuery(ws), user_ids: userIds, ...(until ? { until } : {}) },
        });
    } catch (err) {
        throw friendly(err, userIds.length === 1 ? who : 'One of them');
    }
}

export async function setSchedulerEnd(ws: PlaceRef, userId: string, until: string | null): Promise<void> {
    try {
        await schedFetch(`places/schedulers/${encodeURIComponent(userId)}`, {
            method: 'PATCH',
            query: placeQuery(ws),
            body: { until: until || null },
        });
    } catch (err) {
        throw friendly(err);
    }
}

export async function removeScheduler(ws: PlaceRef, userId: string): Promise<void> {
    try {
        await schedFetch(`places/schedulers/${encodeURIComponent(userId)}`, { method: 'DELETE', query: placeQuery(ws) });
    } catch (err) {
        throw friendly(err);
    }
}

/* ── One workstation's people ──────────────────────────────────── */

async function getJson(path: string): Promise<unknown> {
    const res = await fetch(await appendFacilityIdForProxy(path), { credentials: 'include' });
    if (!res.ok) throw new RosterApiError(`Request failed (${res.status})`, res.status);
    return res.json();
}

/**
 * Who schedules one unit or department: the workstation's own schedulers and those of its rooms
 * (told apart by `cubicle`). From GET /units/{id} or /departments/{id}; when that record has no
 * `schedulers` (an older backend), the short list from GET /scheduling/places/schedulers.
 */
export async function loadPlaceSchedulers(place: PlaceRef): Promise<Scheduler[]> {
    const path = place.unit_id
        ? `/api/proxy/units/${encodeURIComponent(place.unit_id)}`
        : `/api/proxy/departments/${encodeURIComponent(place.department_id)}`;
    let list: unknown;
    try {
        const raw = rec(await getJson(path));
        const inner = [raw, rec(raw.data), rec(raw.unit), rec(raw.department)].find(r => Array.isArray(r.schedulers));
        list = inner?.schedulers;
    } catch { /* fall through to the scheduling list */ }
    if (!Array.isArray(list)) {
        try {
            list = rec(await schedFetch<unknown>('places/schedulers', { query: placeQuery(place) })).schedulers;
        } catch (err) {
            // An older backend lets only the workstation's own manager read this.
            if (err instanceof RosterApiError && (err.status === 403 || err.status === 404) && err.message !== SCHEDULING_OFF_MESSAGE) {
                throw new Error('Who schedules this isn’t available on this server yet.');
            }
            throw err;
        }
    }
    return (Array.isArray(list) ? list : []).map(normalizeScheduler).filter((s): s is Scheduler => !!s);
}

function normalizeMember(raw: unknown): Member | null {
    const r = rec(raw);
    const id = str(r.user_id) || str(r.id);
    if (!id) return null;
    const scheduler = str(r.scheduler);
    return {
        user_id: id,
        name: displayName(r),
        job_title: str(r.job_title),
        photo_url: str(r.profile_photo_url) || str(r.photo_url),
        scheduler: scheduler === 'signup' || scheduler === 'assigned' ? scheduler : '',
        cubicle: str(r.cubicle) || str(r.room_cubicle),
    };
}

/**
 * A unit's or department's people, by name. With a roster: its team (GET /scheduling/places/members),
 * which has photos and who schedules it. Without one, or when scheduling is off or that fails: the
 * staff directory filtered to the unit, or the department's members.
 */
export async function listMembers(place: PlaceRef, { roster = true }: { roster?: boolean } = {}): Promise<Member[]> {
    let rows: unknown[] | null = null;
    if (roster) {
        try {
            const raw = await schedFetch<unknown>('places/members', { query: placeQuery(place) });
            const r = rec(raw);
            rows = Array.isArray(raw) ? raw : Array.isArray(r.data) ? r.data : Array.isArray(r.members) ? r.members : [];
        } catch { /* fall back to the directory below */ }
    }
    if (rows === null && place.unit_id) {
        const { ok, data } = await fetchAllStaffPayload({ credentials: 'include' }, { unit_id: place.unit_id });
        if (!ok) throw new Error('Couldn’t load this workstation’s staff');
        const r = rec(data);
        rows = Array.isArray(data) ? data : Array.isArray(r.items) ? r.items : [];
    }
    if (rows === null) {
        let raw: unknown;
        try {
            raw = await getJson(`/api/proxy/departments/${encodeURIComponent(place.department_id)}/members`);
        } catch {
            throw new Error('Couldn’t load this department’s staff');
        }
        const r = rec(raw);
        rows = Array.isArray(raw) ? raw : Array.isArray(r.data) ? r.data : Array.isArray(r.members) ? r.members : Array.isArray(r.items) ? r.items : [];
    }
    const seen = new Set<string>();
    return rows
        .map(normalizeMember)
        .filter((m): m is Member => !!m && !seen.has(m.user_id) && !!seen.add(m.user_id))
        .sort((a, b) => a.name.localeCompare(b.name));
}

/** Makes someone who works at the workstation its manager: schedule access on it as their own workstation. */
export async function makeManager(workstationId: string, userId: string, who = 'That person'): Promise<void> {
    const res = await fetch(`/api/proxy/staff/${encodeURIComponent(userId)}/workstations/${encodeURIComponent(workstationId)}`, {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ can_manage_schedule: true }),
    });
    if (res.ok) return;
    const data = rec(await res.json().catch(() => null));
    if (res.status === 409) throw new Error('This workstation already has a manager. Remove them first to choose someone else.');
    if (res.status === 404) throw new Error(`${who} doesn’t work at this workstation, so they can’t be its manager.`);
    if (res.status === 403) throw new Error('Only facility admins can change this.');
    const msg = [data.message, data.detail, data.error].find(v => typeof v === 'string' && v.trim()) as string | undefined;
    throw new Error(msg || `Request failed (${res.status})`);
}

/** Everyone at the facility, for picking schedulers. Kept for a minute so opening several workstations doesn't reload it. */
let staffCache: { at: number; people: Promise<Person[]> } | null = null;
export function allStaffPeople(): Promise<Person[]> {
    if (staffCache && Date.now() - staffCache.at < 60_000) return staffCache.people;
    const people = fetchAllStaffPayload({ credentials: 'include' }).then(({ ok, data }) => {
        if (!ok) throw new Error('Couldn’t load staff');
        const r = rec(data);
        const rows = Array.isArray(data) ? data : Array.isArray(r.items) ? r.items : [];
        return rows.map(personFromStaff).filter((p): p is Person => !!p).sort((a, b) => a.name.localeCompare(b.name));
    });
    staffCache = { at: Date.now(), people };
    people.catch(() => { if (staffCache?.people === people) staffCache = null; });
    return people;
}

export const memberAsPerson = (m: Member): Person => ({ id: m.user_id, name: m.name, sub: m.job_title, ...(m.photo_url ? { photo: m.photo_url } : {}) });

/* ── Dates ─────────────────────────────────────────────────────── */

export function todayIso(): string {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Whole days from today to an ISO date (0 = today, negative = past). */
export function daysUntil(iso: string): number | null {
    const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    const end = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.round((end.getTime() - start.getTime()) / 86_400_000);
}

export function formatDay(iso: string): string {
    const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return '';
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** "Ends today", "Ends in 3 days", "Until 31 Dec 2026". */
export function endLabel(iso: string): { text: string; soon: boolean } {
    const days = daysUntil(iso);
    if (days == null) return { text: '', soon: false };
    if (days <= 0) return { text: 'Ends today', soon: true };
    if (days === 1) return { text: 'Ends tomorrow', soon: true };
    if (days <= 7) return { text: `Ends in ${days} days`, soon: true };
    return { text: `Until ${formatDay(iso)}`, soon: false };
}
