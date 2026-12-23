import { NextRequest, NextResponse } from 'next/server';
import { checkAccessToken } from '@/lib/session-token';
import { accessTokenNeedsRenewal, REFRESH_COOKIE, renewSession, sessionCookie, withCookies } from '@/lib/session-renew';

const COOKIE_NAME = 'helix-session';
const INTERNAL_COOKIE_NAME = 'helix-internal-session';
const SUPPORT_MODE_COOKIE = 'helix-support-mode';
const FACILITY_ID_COOKIE = 'helix-facility';

const PUBLIC_PATHS = ['/', '/login', '/forgot-password', '/reset-password', '/setup-account', '/setup-facility', '/setup', '/internal/login'];
const PUBLIC_PREFIXES = ['/api/auth', '/api/proxy', '/_next', '/favicon.ico', '/assets', '/.well-known'];
const PUBLIC_FILE_EXTENSIONS = /\.(png|jpg|jpeg|gif|webp|svg|ico)$/i;

/**
 * Renews a facility admin's session when its access token is missing or about to run out and the
 * browser holds a refresh token (see src/lib/session-renew.ts). Returns the response to send, or
 * null when nothing needed doing and the usual checks should run.
 *
 *   renewed      → the request goes on with the new tokens, and the browser gets the new cookies
 *   ended        → both cookies are cleared; a page goes to /login, an API call goes on and gets its 401
 *   unavailable  → nothing changes, so the next request tries again
 */
async function keepFacilitySession(req: NextRequest, kind: 'page' | 'api'): Promise<NextResponse | null> {
    // An internal admin acting as a facility uses the internal session, which has no refresh token.
    if (req.cookies.get(SUPPORT_MODE_COOKIE)?.value === '1') return null;
    const refreshToken = req.cookies.get(REFRESH_COOKIE)?.value;
    if (!refreshToken) return null;
    if (!accessTokenNeedsRenewal(req.cookies.get(COOKIE_NAME)?.value)) return null;

    const result = await renewSession(refreshToken);

    if (result.status === 'ok') {
        const { accessToken, refreshToken: nextRefreshToken } = result.tokens;
        // The page or route handler behind this proxy reads the cookies off the request.
        const headers = new Headers(req.headers);
        headers.set('cookie', withCookies(req.headers.get('cookie') || '', {
            [COOKIE_NAME]: accessToken,
            [REFRESH_COOKIE]: nextRefreshToken,
        }));
        const response = NextResponse.next({ request: { headers } });
        response.cookies.set(COOKIE_NAME, accessToken, sessionCookie());
        response.cookies.set(REFRESH_COOKIE, nextRefreshToken, sessionCookie());
        // The facility id cookie was set at sign-in with the same lifetime; keep it in step.
        const facilityId = req.cookies.get(FACILITY_ID_COOKIE)?.value;
        if (facilityId) response.cookies.set(FACILITY_ID_COOKIE, facilityId, { ...sessionCookie(), httpOnly: false });
        return response;
    }

    if (result.status === 'ended') {
        const response = kind === 'page' ? NextResponse.redirect(new URL('/login', req.url)) : NextResponse.next();
        response.cookies.delete(COOKIE_NAME);
        response.cookies.delete(REFRESH_COOKIE);
        return response;
    }

    // The backend couldn't be reached. A page still opens, so its own requests can try again.
    return kind === 'page' ? NextResponse.next() : null;
}

export async function proxy(req: NextRequest) {
    const { pathname } = req.nextUrl;

    // Facility API calls: renew first when the session is about to run out, so they don't come back 401.
    // Sign-in, sign-out and the other /auth routes manage the session themselves.
    if (pathname.startsWith('/api/proxy/') && !pathname.startsWith('/api/proxy/auth/')) {
        return (await keepFacilitySession(req, 'api')) ?? NextResponse.next();
    }

    // Allow public paths (magic-link staff phone update is unauthenticated; token is in query string)
    if (PUBLIC_PATHS.includes(pathname)) return NextResponse.next();
    if (pathname === '/update-phone' || pathname.startsWith('/update-phone/')) return NextResponse.next();
    if (pathname.startsWith('/setup-account')) return NextResponse.next();
    if (PUBLIC_PREFIXES.some(prefix => pathname.startsWith(prefix))) return NextResponse.next();
    if (PUBLIC_FILE_EXTENSIONS.test(pathname)) return NextResponse.next();

    const isInternalRoute = pathname.startsWith('/internal');
    const standardToken = req.cookies.get(COOKIE_NAME)?.value;
    const internalToken = req.cookies.get(INTERNAL_COOKIE_NAME)?.value;
    const supportMode = req.cookies.get(SUPPORT_MODE_COOKIE)?.value === '1';
    const internalStatus = checkAccessToken(internalToken, { requireInternal: true });

    const redirectInternalLogin = () => {
        const response = NextResponse.redirect(new URL('/internal/login', req.url));
        response.cookies.delete(INTERNAL_COOKIE_NAME);
        response.cookies.delete(SUPPORT_MODE_COOKIE);
        response.cookies.delete('helix-support-facility');
        response.cookies.delete('helix-support-facility-name');
        return response;
    };

    // Internal pages use only the internal session. Never send them to facility login.
    if (isInternalRoute) {
        if (internalStatus !== 'valid') return redirectInternalLogin();
        return NextResponse.next();
    }

    // Act-as facility pages are still the internal admin's session.
    if (supportMode) {
        if (internalStatus !== 'valid') return redirectInternalLogin();
        return NextResponse.next();
    }

    // Facility admin pages use only the facility session, renewed here while the admin keeps using the dashboard.
    const kept = await keepFacilitySession(req, 'page');
    if (kept) return kept;

    if (!standardToken) {
        if (internalStatus === 'valid') {
            return NextResponse.redirect(new URL('/internal/dashboard', req.url));
        }
        return NextResponse.redirect(new URL('/login', req.url));
    }

    const facilityStatus = checkAccessToken(standardToken);
    if (facilityStatus === 'valid') return NextResponse.next();

    const response = NextResponse.redirect(new URL('/login', req.url));
    response.cookies.delete(COOKIE_NAME);
    response.cookies.delete(REFRESH_COOKIE);
    return response;
}

export const config = {
    matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
