import { NextRequest } from 'next/server';
import { extractFacilityIdFromPayload } from '@/lib/facility-id';
import { getInternalTokenFromCookie, getTokenFromCookie, isInternalScopedRequest } from '@/lib/proxy-auth';

const FACILITY_CACHE_TTL_MS = 60_000;
const facilityIdCache = new Map<string, { facilityId: string; expiresAt: number }>();

function getCachedFacilityId(token: string): string | undefined {
    const entry = facilityIdCache.get(token);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
        facilityIdCache.delete(token);
        return undefined;
    }
    return entry.facilityId;
}

function setCachedFacilityId(token: string, facilityId: string): void {
    facilityIdCache.set(token, {
        facilityId,
        expiresAt: Date.now() + FACILITY_CACHE_TTL_MS,
    });
}

export { extractFacilityIdFromPayload } from '@/lib/facility-id';

/** Read facility id from request cookies/query (no upstream call). */
export function readFacilityIdFromRequest(req: NextRequest): string | undefined {
    const fromQuery = req.nextUrl.searchParams.get('facility_id')?.trim();
    if (fromQuery) return fromQuery;

    const fromHeader = req.headers.get('x-helix-facility-id')?.trim();
    if (fromHeader) return fromHeader;

    return (
        req.cookies.get('helix-support-facility')?.value?.trim()
        || req.cookies.get('helix-facility')?.value?.trim()
        || undefined
    );
}

async function fetchFacilityIdFromAuthMe(token: string, apiBaseUrl: string): Promise<string | undefined> {
    const headers = {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
    };

    try {
        const meRes = await fetch(`${apiBaseUrl}/api/v1/auth/me`, {
            method: 'GET',
            headers,
        });
        if (!meRes.ok) {
            console.log('[resolveFacilityId] auth/me status:', meRes.status);
            return undefined;
        }
        const meData = await meRes.json();
        const fid = extractFacilityIdFromPayload(meData);
        if (fid) {
            console.log('[resolveFacilityId] Resolved from auth/me:', fid);
            return fid;
        }
        if (meData?.staff && typeof meData.staff === 'object') {
            console.log('[resolveFacilityId] staff keys:', JSON.stringify(Object.keys(meData.staff)));
        }
        console.log('[resolveFacilityId] No facility_id found in auth/me');
    } catch {
        return undefined;
    }

    return undefined;
}

/** One auth/me per token at a time: requests that arrive together share it. */
const pendingFacilityId = new Map<string, Promise<string | undefined>>();

function facilityIdFromAuthMe(token: string, apiBaseUrl: string): Promise<string | undefined> {
    const running = pendingFacilityId.get(token);
    if (running) return running;
    const lookup = fetchFacilityIdFromAuthMe(token, apiBaseUrl).finally(() => {
        pendingFacilityId.delete(token);
    });
    pendingFacilityId.set(token, lookup);
    return lookup;
}

/**
 * Resolves facility_id for proxy → upstream calls.
 * Internal act-as: cookie/query wins.
 * Tenant admins: session facility from auth/me wins over stale client query params.
 */
export async function resolveFacilityId(req: NextRequest, apiBaseUrl: string): Promise<string | undefined> {
    const token = getTokenFromCookie(req) || getInternalTokenFromCookie(req);
    const fromRequest = readFacilityIdFromRequest(req);

    if (isInternalScopedRequest(req)) {
        if (fromRequest) {
            if (token) setCachedFacilityId(token, fromRequest);
            return fromRequest;
        }
        if (token) {
            const cached = getCachedFacilityId(token);
            if (cached) return cached;
        }
        return undefined;
    }

    if (token) {
        // The facility behind a session token doesn't change, so a recent answer is used as it is.
        // Asking auth/me on every call doubled the backend round trips of every proxied request.
        const cached = getCachedFacilityId(token);
        const fromSession = cached || await facilityIdFromAuthMe(token, apiBaseUrl);
        if (fromSession) {
            if (!cached) setCachedFacilityId(token, fromSession);
            if (fromRequest && fromRequest !== fromSession) {
                console.warn(
                    '[resolveFacilityId] Ignoring client facility_id',
                    fromRequest,
                    '— using session facility',
                    fromSession,
                );
            }
            return fromSession;
        }
    }

    return fromRequest;
}

/** Upstream Helix API expects ?facility_id= for internal-admin (support-mode) requests. */
export function withFacilityIdQuery(apiUrl: string, facilityId: string): string {
    const url = new URL(apiUrl);
    url.searchParams.set('facility_id', facilityId);
    return url.toString();
}
