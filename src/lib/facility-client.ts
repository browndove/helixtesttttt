import { API_ENDPOINTS } from '@/lib/config';
import { extractFacilityIdFromPayload } from '@/lib/facility-id';

const STORAGE_KEY = 'helix-client-facility-id';

let memoryFacilityId: string | undefined;

/**
 * How long an answer (acting as a facility or not, and which facility) is reused before asking
 * again. Nearly every proxy call starts by asking, so without this a page that loads ten things
 * made thirty requests, and the ten it wanted waited behind the other twenty.
 */
const RESOLVE_TTL_MS = 60_000;

type Remembered<T> = { value: Promise<T>; at: number; key: string };
let rememberedSupportMode: Remembered<boolean> | undefined;
let rememberedFacilityId: Remembered<string | undefined> | undefined;

function forgetResolved(): void {
    rememberedSupportMode = undefined;
    rememberedFacilityId = undefined;
}

// Another tab may have signed in or out, or started acting as a facility: ask again on return.
if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') forgetResolved();
    });
}

/** Read helix-facility from document.cookie (set during OTP or internal act-as). */
export function readHelixFacilityIdFromDocument(): string | undefined {
    if (typeof document === 'undefined') return undefined;
    const match = document.cookie.match(/(?:^|;\s*)helix-facility=([^;]+)/);
    const raw = match?.[1]?.trim();
    if (!raw) return undefined;
    try {
        return decodeURIComponent(raw);
    } catch {
        return raw;
    }
}

export function readClientSupportModeFromDocument(): boolean {
    if (typeof document === 'undefined') return false;
    return /(?:^|;\s*)helix-support-mode=1(?:;|$)/.test(document.cookie);
}

/** What this page can see of the session. A remembered answer is dropped when it changes. */
function sessionKey(): string {
    return `${readClientSupportModeFromDocument() ? 1 : 0}|${readHelixFacilityIdFromDocument() || ''}`;
}

function isFresh<T>(entry: Remembered<T> | undefined, key: string): entry is Remembered<T> {
    return Boolean(entry && entry.key === key && Date.now() - entry.at < RESOLVE_TTL_MS);
}

function cacheClientFacilityId(id: string): string {
    memoryFacilityId = id;
    try {
        sessionStorage.setItem(STORAGE_KEY, id);
    } catch {
        /* ignore */
    }
    return id;
}

/** Sync read of facility id cached by resolveClientFacilityId / primeClientFacilityId. */
export function getCachedClientFacilityId(): string | undefined {
    if (memoryFacilityId) return memoryFacilityId;
    try {
        const stored = sessionStorage.getItem(STORAGE_KEY)?.trim();
        if (stored) {
            memoryFacilityId = stored;
            return stored;
        }
    } catch {
        /* ignore */
    }
    return undefined;
}

/**
 * Whether an internal admin is acting as a facility. The cookie that says so is httpOnly, so the
 * page has to ask; the answer is remembered (RESOLVE_TTL_MS) and callers at the same moment share
 * one request. A failed request isn't remembered.
 */
export function isClientInternalSupportMode(): Promise<boolean> {
    if (readClientSupportModeFromDocument()) return Promise.resolve(true);
    const key = sessionKey();
    if (isFresh(rememberedSupportMode, key)) return rememberedSupportMode.value;

    const entry: Remembered<boolean> = { key, at: Date.now(), value: Promise.resolve(false) };
    const forget = () => {
        if (rememberedSupportMode === entry) rememberedSupportMode = undefined;
    };
    entry.value = (async () => {
        try {
            const res = await fetch(API_ENDPOINTS.INTERNAL_ACT_AS, { credentials: 'include' });
            if (!res.ok) {
                forget();
                return false;
            }
            const data = (await res.json()) as { support_mode?: boolean };
            return Boolean(data.support_mode);
        } catch {
            forget();
            return false;
        }
    })();
    rememberedSupportMode = entry;
    return entry.value;
}

/**
 * Resolves facility_id for browser → proxy calls.
 * Tenant admins: sync from auth/me (facility_id query is optional on the API).
 * Internal act-as: cookie / act-as context is required.
 */
export function resolveClientFacilityId(): Promise<string | undefined> {
    const key = sessionKey();
    if (isFresh(rememberedFacilityId, key)) return rememberedFacilityId.value;

    const entry: Remembered<string | undefined> = { key, at: Date.now(), value: lookUpClientFacilityId() };
    rememberedFacilityId = entry;
    // A lookup that found nothing isn't remembered: the next call asks again.
    const forget = () => {
        if (rememberedFacilityId === entry) rememberedFacilityId = undefined;
    };
    void entry.value.then(id => { if (!id) forget(); }, forget);
    return entry.value;
}

async function lookUpClientFacilityId(): Promise<string | undefined> {
    const support = await isClientInternalSupportMode();

    if (!support) {
        try {
            const meRes = await fetch(API_ENDPOINTS.AUTH_ME, { credentials: 'include' });
            if (meRes.ok) {
                const data = await meRes.json();
                const fid = extractFacilityIdFromPayload(data);
                if (fid) {
                    const cached = getCachedClientFacilityId();
                    if (cached && cached !== fid) forgetStoredFacilityId();
                    return cacheClientFacilityId(fid);
                }
            }
        } catch {
            /* ignore */
        }
        forgetStoredFacilityId();
        return readHelixFacilityIdFromDocument();
    }

    // Cookie/act-as context wins over a stale sessionStorage id from a prior facility.
    const fromDoc = readHelixFacilityIdFromDocument();
    const cached = getCachedClientFacilityId();
    if (fromDoc) {
        if (cached && cached !== fromDoc) forgetStoredFacilityId();
        return cacheClientFacilityId(fromDoc);
    }

    if (cached) return cached;

    try {
        const res = await fetch(API_ENDPOINTS.INTERNAL_ACT_AS, { credentials: 'include' });
        if (res.ok) {
            const data = (await res.json()) as { facility_id?: string; support_mode?: boolean };
            const fid = String(data.facility_id || '').trim();
            if (fid) return cacheClientFacilityId(fid);
        }
    } catch {
        /* ignore */
    }

    return undefined;
}

/** Call after act-as or when act-as GET returns facility_id so proxy fetches include it immediately. */
export function primeClientFacilityId(facilityId: string): void {
    const id = facilityId.trim();
    if (!id) return;
    cacheClientFacilityId(id);
    forgetResolved();
}

/** Append facility_id to a same-origin /api/proxy URL. */
export function appendFacilityIdToProxyUrl(url: string, facilityId?: string): string {
    if (!facilityId || typeof window === 'undefined') return url;
    const parsed = new URL(url, window.location.origin);
    parsed.searchParams.set('facility_id', facilityId);
    return `${parsed.pathname}${parsed.search}`;
}

/**
 * Always append the signed-in admin's facility_id (tenant own facility, or
 * act-as target for internal support). Required for facility-scoped routes
 * like join-code, directory-reviews/reports, conversation-retention, etc.
 */
export async function appendFacilityIdForProxy(url: string): Promise<string> {
    const facilityId = await resolveClientFacilityId();
    return appendFacilityIdToProxyUrl(url, facilityId);
}

function forgetStoredFacilityId(): void {
    memoryFacilityId = undefined;
    try {
        sessionStorage.removeItem(STORAGE_KEY);
    } catch {
        /* ignore */
    }
}

/** Sign-in, sign-out and leaving a facility call this: nothing about the old session is kept. */
export function clearClientFacilityIdCache(): void {
    forgetStoredFacilityId();
    forgetResolved();
}
