import { isClientInternalSupportMode, resolveClientFacilityId } from '@/lib/facility-client';

/** Page size for each GET /staff request while loading the full directory. */
export const STAFF_LIST_PAGE_SIZE = 100;

/** Cache key for the merged full staff list (not a real URL query). */
export const STAFF_CACHE_LIST_KEY = '/api/proxy/staff?all';

/** Server-side list filters: a workstation (unit id), and optionally one of its rooms. */
export type StaffListFilters = { unit_id?: string; room?: string };

function staffListPageUrl(pageId: number, pageSize = STAFF_LIST_PAGE_SIZE, facilityId?: string, filters?: StaffListFilters): string {
    const params = new URLSearchParams({
        page_size: String(pageSize),
        page_id: String(pageId),
    });
    if (facilityId) params.set('facility_id', facilityId);
    if (filters?.unit_id) {
        params.set('unit_id', filters.unit_id);
        // The API rejects room without unit_id.
        if (filters.room) params.set('room', filters.room);
    }
    return `/api/proxy/staff?${params.toString()}`;
}

function looksLikeStaffRecord(value: unknown): boolean {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const rec = value as Record<string, unknown>;
    const keys = ['id', 'staff_id', 'first_name', 'last_name', 'name', 'email', 'job_title', 'role', 'department', 'department_name', 'departments'];
    return keys.some(k => rec[k] !== undefined && rec[k] !== null && String(rec[k]).trim() !== '');
}

function extractStaffArrayFromPayload(raw: unknown): unknown[] {
    if (Array.isArray(raw)) return raw;
    if (!raw || typeof raw !== 'object') return [];

    const obj = raw as Record<string, unknown>;
    const preferredKeys = ['items', 'data', 'staff', 'results', 'rows', 'records', 'users', 'members'];
    for (const key of preferredKeys) {
        const value = obj[key];
        if (Array.isArray(value)) return value;
        if (value && typeof value === 'object' && !Array.isArray(value)) {
            const nested = value as Record<string, unknown>;
            for (const nestedKey of preferredKeys) {
                const nestedValue = nested[nestedKey];
                if (Array.isArray(nestedValue)) return nestedValue;
            }
        }
    }

    for (const value of Object.values(obj)) {
        if (!Array.isArray(value) || value.length === 0) continue;
        if (value.some(looksLikeStaffRecord)) return value;
    }

    if (looksLikeStaffRecord(obj)) return [obj];

    return [];
}

function readStaffListTotal(raw: unknown): number | undefined {
    if (!raw || typeof raw !== 'object') return undefined;
    const o = raw as Record<string, unknown>;
    const candidates = [o.total, o.total_count, o.totalCount, o.count];
    for (const c of candidates) {
        const n = Number(c);
        if (Number.isFinite(n) && n >= 0) return n;
    }
    for (const nestKey of ['pagination', 'meta', 'page'] as const) {
        const nest = o[nestKey];
        if (!nest || typeof nest !== 'object') continue;
        const p = nest as Record<string, unknown>;
        for (const k of ['total', 'total_count', 'totalCount'] as const) {
            const n = Number(p[k]);
            if (Number.isFinite(n) && n >= 0) return n;
        }
    }
    return undefined;
}

const MAX_STAFF_PAGES = 500;

type StaffPayload = { ok: boolean; data: { items: unknown[]; total: number } | null };

/** Loads that start within this long of each other share one run. */
const SHARE_WINDOW_MS = 2000;
const runningLoads = new Map<string, { at: number; result: Promise<StaffPayload> }>();

/**
 * Fetches every staff page until the API reports no more rows.
 * Returns a normalized `{ items: [...] }` payload for parseStaffList-style consumers.
 *
 * A page mounts several components that each ask for the whole directory at the same moment.
 * Those share one run of requests. A later call (after a save, say) starts its own, so it never
 * gets a list that was requested before the change.
 */
export async function fetchAllStaffPayload(
    init?: RequestInit,
    filters?: StaffListFilters,
): Promise<{ ok: boolean; data: unknown }> {
    // A caller that can cancel keeps its own requests: sharing would let it cancel everyone's.
    if (init?.signal) return loadAllStaff(init, filters);

    const key = JSON.stringify([init || {}, filters?.unit_id || '', filters?.room || '']);
    let entry = runningLoads.get(key);
    if (!entry || Date.now() - entry.at > SHARE_WINDOW_MS) {
        const started = { at: Date.now(), result: loadAllStaff(init, filters) };
        entry = started;
        runningLoads.set(key, started);
        void started.result.finally(() => {
            if (runningLoads.get(key) === started) runningLoads.delete(key);
        });
    }
    const shared = await entry.result;
    // Each caller gets its own list, so one can't change another's.
    return shared.data
        ? { ok: shared.ok, data: { items: [...shared.data.items], total: shared.data.total } }
        : shared;
}

async function loadAllStaff(init?: RequestInit, filters?: StaffListFilters): Promise<StaffPayload> {
    const allRows: unknown[] = [];
    let pageId = 1;
    let reportedTotal: number | undefined;
    const facilityId = (await isClientInternalSupportMode())
        ? await resolveClientFacilityId()
        : undefined;

    while (pageId <= MAX_STAFF_PAGES) {
        const pageUrl = staffListPageUrl(pageId, STAFF_LIST_PAGE_SIZE, facilityId, filters);
        const res = await fetch(pageUrl, init);
        if (!res.ok) {
            if (pageId === 1) return { ok: false, data: null };
            break;
        }

        let pageJson: unknown;
        try {
            pageJson = await res.json();
        } catch {
            if (pageId === 1) return { ok: false, data: null };
            break;
        }

        const pageRows = extractStaffArrayFromPayload(pageJson);
        if (reportedTotal === undefined) {
            reportedTotal = readStaffListTotal(pageJson);
        }

        allRows.push(...pageRows);

        if (pageRows.length === 0) break;
        if (pageRows.length < STAFF_LIST_PAGE_SIZE) break;
        if (reportedTotal !== undefined && allRows.length >= reportedTotal) break;

        pageId += 1;
    }

    return {
        ok: true,
        data: {
            items: allRows,
            total: reportedTotal ?? allRows.length,
        },
    };
}
