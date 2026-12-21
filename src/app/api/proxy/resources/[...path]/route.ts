import { NextRequest, NextResponse } from 'next/server';
import { getProxyHeaders } from '@/lib/proxy-auth';
import { buildTenantUpstreamUrl } from '@/lib/proxy-upstream';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL || 'http://localhost:3000';

/** /api/v1/resources/{tree | folders | items | files}… : the facility's Forms and Policies library. */
const ALLOWED = new Set(['tree', 'folders', 'items', 'files']);

/**
 * Pass-through for the Resources API. The facility comes from the session; internal admins in
 * support mode also send it as X-Facility-Id. Uploads (multipart) are forwarded as is, and file
 * contents are streamed back with their type and disposition.
 */
async function forward(req: NextRequest, params: Promise<{ path: string[] }>) {
    try {
        const { path } = await params;
        if (!ALLOWED.has(path[0])) return NextResponse.json({ error: 'Not found' }, { status: 404 });

        const query = Object.fromEntries(req.nextUrl.searchParams.entries());
        const upstream = await buildTenantUpstreamUrl(
            req,
            API_BASE_URL,
            `/api/v1/resources/${path.map(encodeURIComponent).join('/')}`,
            query,
        );
        if (upstream instanceof NextResponse) return upstream;

        const headers: Record<string, string> = { ...(getProxyHeaders(req) as Record<string, string>), 'X-Facility-Id': upstream.facilityId };
        let body: BodyInit | undefined;
        if (req.method !== 'GET' && req.method !== 'DELETE') {
            const contentType = req.headers.get('content-type') || '';
            if (contentType.toLowerCase().startsWith('multipart/form-data')) {
                headers['Content-Type'] = contentType; // keeps the boundary
                body = await req.arrayBuffer();
            } else {
                const raw = await req.text();
                body = raw || undefined;
            }
        }

        const res = await fetch(upstream.url, { method: req.method, headers, body, cache: 'no-store' });

        // File contents: stream the bytes back untouched.
        if (path[0] === 'files' && path[2] === 'content' && res.ok) {
            const out = new Headers();
            for (const h of ['content-type', 'content-disposition', 'content-length', 'cache-control']) {
                const v = res.headers.get(h);
                if (v) out.set(h, v);
            }
            if (!out.has('cache-control')) out.set('cache-control', 'private, no-store');
            return new NextResponse(res.body, { status: res.status, headers: out });
        }

        const text = await res.text();
        if (!text) return new NextResponse(null, { status: res.status });
        try {
            return NextResponse.json(JSON.parse(text), { status: res.status });
        } catch {
            return NextResponse.json(
                { error: text.trim().substring(0, 200) || `HTTP ${res.status}` },
                { status: res.ok ? 502 : res.status },
            );
        }
    } catch (err) {
        console.error('Resources proxy error:', err);
        const message = err instanceof Error ? err.message : 'Unknown error';
        return NextResponse.json({ error: 'Proxy error', details: message }, { status: 500 });
    }
}

type Ctx = { params: Promise<{ path: string[] }> };

export const GET = (req: NextRequest, { params }: Ctx) => forward(req, params);
export const POST = (req: NextRequest, { params }: Ctx) => forward(req, params);
export const PATCH = (req: NextRequest, { params }: Ctx) => forward(req, params);
export const DELETE = (req: NextRequest, { params }: Ctx) => forward(req, params);
