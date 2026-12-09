import { getProxyHeaders } from '@/lib/proxy-auth';
import { NextRequest, NextResponse } from 'next/server';
import { buildTenantUpstreamUrl } from '@/lib/proxy-upstream';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL || 'http://localhost:3000';

/**
 * GET /api/v1/staff/workstation-filters: every workstation of the facility (A–Z) with its staff
 * count, and per-room counts when its rooms have their own rosters. Feeds the Staff page filters.
 */
export async function GET(req: NextRequest) {
    try {
        const upstream = await buildTenantUpstreamUrl(req, API_BASE_URL, '/api/v1/staff/workstation-filters', {});
        if (upstream instanceof NextResponse) return upstream;
        const res = await fetch(upstream.url, { method: 'GET', headers: getProxyHeaders(req) });
        const text = await res.text();
        try {
            return NextResponse.json(JSON.parse(text), { status: res.status });
        } catch {
            return NextResponse.json({ error: 'Backend returned invalid response', details: text.substring(0, 200) }, { status: 502 });
        }
    } catch (err) {
        const message = err instanceof Error ? err.message : 'Unknown error';
        return NextResponse.json({ error: 'Proxy error', details: message }, { status: 500 });
    }
}
