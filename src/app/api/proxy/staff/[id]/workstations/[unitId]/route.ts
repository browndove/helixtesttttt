import { getProxyHeaders } from '@/lib/proxy-auth';
import { NextRequest, NextResponse } from 'next/server';
import { buildTenantUpstreamUrl } from '@/lib/proxy-upstream';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL || 'http://localhost:3000';

/**
 * PUT /staff/{id}/workstations/{unit_id} — scheduler access for one person on one workstation.
 * Body: { can_manage_schedule: boolean } → { can_manage_schedule, is_scheduler, unit_id }.
 * Facility admins only; 404 when they don't work there; 409 workstation_has_scheduler when the
 * workstation already has a signup scheduler.
 */
export async function PUT(
    req: NextRequest,
    { params }: { params: Promise<{ id: string; unitId: string }> }
) {
    try {
        const { id, unitId } = await params;
        const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
        if (typeof body.can_manage_schedule !== 'boolean') {
            return NextResponse.json({ error: 'can_manage_schedule must be true or false' }, { status: 400 });
        }
        const upstream = await buildTenantUpstreamUrl(
            req,
            API_BASE_URL,
            `/api/v1/staff/${encodeURIComponent(id)}/workstations/${encodeURIComponent(unitId)}`,
        );
        if (upstream instanceof NextResponse) return upstream;

        const res = await fetch(upstream.url, {
            method: 'PUT',
            headers: getProxyHeaders(req),
            body: JSON.stringify({ can_manage_schedule: body.can_manage_schedule }),
        });

        const text = await res.text();
        let data: unknown = {};
        try {
            data = text ? JSON.parse(text) : {};
        } catch {
            return NextResponse.json(
                { error: 'Backend returned invalid response', details: text.substring(0, 200) },
                { status: 502 },
            );
        }
        return NextResponse.json(data, { status: res.status });
    } catch (err) {
        console.error('Proxy error:', err);
        const message = err instanceof Error ? err.message : 'Unknown error';
        return NextResponse.json({ error: 'Proxy error', details: message }, { status: 500 });
    }
}
