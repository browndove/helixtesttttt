/**
 * Keeps a facility admin signed in while they use the dashboard.
 *
 * Go's access token lasts about half an hour. Sign-in (POST /auth/admin/verify-otp) also returns a
 * refresh token; POST /auth/renew { refresh_token } swaps it for a new access token and a new
 * refresh token, and the old refresh token stops working after a short grace. The refresh token is
 * kept in an httpOnly cookie, and the proxy (src/proxy.ts) renews shortly before the access token
 * runs out, on any page load or API call. Both cookies last SESSION_IDLE_SECONDS from the last
 * renewal, so the dashboard signs out after that long without use.
 *
 * Internal admin sign-in (POST /auth/internal/verify-otp) gets no refresh token from Go, so an
 * internal session, and a facility opened through "Act as", can't be renewed here.
 */

import { decodeJwtPayload, tokenExpiryMs } from '@/lib/session-token';

export const SESSION_COOKIE = 'helix-session';
export const REFRESH_COOKIE = 'helix-refresh';

/** Signed out after this long without using the dashboard. */
export const SESSION_IDLE_SECONDS = 60 * 60 * 8;
/** Renew once the access token has less than this left. */
const RENEW_BEFORE_MS = 5 * 60 * 1000;
/** A renewal's result is reused this long: requests already on their way still carry the old tokens. */
const REUSE_MS = 60 * 1000;

const API_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL || 'http://localhost:3000';

export type SessionTokens = { accessToken: string; refreshToken: string };

export type RenewResult =
    | { status: 'ok'; tokens: SessionTokens }
    /** The backend refused the refresh token: signed out, signed in elsewhere, or idle too long. */
    | { status: 'ended' }
    /** The backend couldn't be reached or failed; the session may still be fine. */
    | { status: 'unavailable' };

/** httpOnly cookie settings for the session and refresh cookies. */
export function sessionCookie() {
    return {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax' as const,
        path: '/',
        maxAge: SESSION_IDLE_SECONDS,
    };
}

/** True when there is no usable access token, or it runs out within the next few minutes. */
export function accessTokenNeedsRenewal(token: string | undefined, now = Date.now()): boolean {
    if (!token) return true;
    const payload = decodeJwtPayload(token);
    if (!payload) return true;
    const expiry = tokenExpiryMs(payload);
    return expiry != null && expiry - now < RENEW_BEFORE_MS;
}

function tokenField(payload: unknown, keys: string[]): string {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return '';
    const root = payload as Record<string, unknown>;
    for (const source of [root, root.data, root.result, root.payload]) {
        if (!source || typeof source !== 'object' || Array.isArray(source)) continue;
        const rec = source as Record<string, unknown>;
        for (const key of keys) {
            const value = rec[key];
            if (typeof value === 'string' && value.trim()) return value.trim();
        }
    }
    return '';
}

/** The refresh token in a sign-in or renew response ('' when there is none). */
export function refreshTokenFrom(payload: unknown): string {
    return tokenField(payload, ['refresh_token', 'refreshToken']);
}

/** The response without its refresh token, for sending to the browser: the token stays in the httpOnly cookie. */
export function withoutRefreshToken<T>(payload: T): T {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload;
    const strip = (rec: Record<string, unknown>) => {
        const { refresh_token: _a, refreshToken: _b, ...rest } = rec;
        void _a; void _b;
        return rest;
    };
    const root = strip(payload as Record<string, unknown>);
    for (const key of ['data', 'result', 'payload']) {
        const nested = root[key];
        if (nested && typeof nested === 'object' && !Array.isArray(nested)) root[key] = strip(nested as Record<string, unknown>);
    }
    return root as T;
}

/** A Cookie header with the given cookies replaced, so the handler behind the proxy sees the new tokens. */
export function withCookies(header: string, values: Record<string, string>): string {
    const names = Object.keys(values);
    const kept = header
        .split(';')
        .map(part => part.trim())
        .filter(part => part && !names.some(name => part.startsWith(`${name}=`)));
    return [...kept, ...names.map(name => `${name}=${values[name]}`)].join('; ');
}

async function requestRenewal(refreshToken: string): Promise<RenewResult> {
    try {
        const res = await fetch(`${API_BASE_URL}/api/v1/auth/renew`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ refresh_token: refreshToken }),
            cache: 'no-store',
            signal: AbortSignal.timeout(10000),
        });
        if (res.status === 400 || res.status === 401 || res.status === 403) return { status: 'ended' };
        if (!res.ok) return { status: 'unavailable' };
        const data: unknown = await res.json().catch(() => null);
        const accessToken = tokenField(data, ['access_token', 'accessToken', 'token']);
        if (!accessToken) return { status: 'unavailable' };
        // The backend rotates the refresh token; keep the old one only if it sent none.
        return { status: 'ok', tokens: { accessToken, refreshToken: refreshTokenFrom(data) || refreshToken } };
    } catch {
        return { status: 'unavailable' };
    }
}

/** Renewals under way, and the ones just finished, by the refresh token they were asked with. */
const running = new Map<string, Promise<RenewResult>>();
const finished = new Map<string, { at: number; tokens: SessionTokens }>();

/**
 * Swaps a refresh token for new tokens. A page fires many requests at once, all carrying the same
 * refresh token; they share one call to the backend, and requests that arrive just after reuse its
 * result, so the browser never ends up holding a refresh token the backend has already replaced.
 */
export function renewSession(refreshToken: string): Promise<RenewResult> {
    const now = Date.now();
    for (const [key, hit] of finished) {
        if (now - hit.at > REUSE_MS) finished.delete(key);
    }
    const reused = finished.get(refreshToken);
    if (reused) return Promise.resolve({ status: 'ok', tokens: reused.tokens });

    const pending = running.get(refreshToken);
    if (pending) return pending;

    const call = requestRenewal(refreshToken)
        .then(result => {
            if (result.status === 'ok') finished.set(refreshToken, { at: Date.now(), tokens: result.tokens });
            return result;
        })
        .finally(() => { running.delete(refreshToken); });
    running.set(refreshToken, call);
    return call;
}
