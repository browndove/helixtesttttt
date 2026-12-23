import { NextRequest, NextResponse } from 'next/server';
import { REFRESH_COOKIE } from '@/lib/session-renew';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL || 'http://localhost:3000';

function jsonWithSessionCleared(body: unknown, init: { status: number }) {
    const response = NextResponse.json(body, init);
    response.cookies.delete('helix-session');
    response.cookies.delete(REFRESH_COOKIE);
    response.cookies.delete('helix-facility');
    return response;
}

export async function POST(req: NextRequest) {
    try {
        const url = `${API_BASE_URL}/api/v1/auth/logout`;
        
        console.log('Proxy logout request to:', url);

        // The backend ends the session of the token it is given (and deletes its refresh token).
        // An internal admin acting as a facility keeps their own session: only the facility's is sent.
        const supportMode = req.cookies.get('helix-support-mode')?.value === '1';
        const token = supportMode ? undefined : req.cookies.get('helix-session')?.value;

        const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        });

        const text = await res.text();
        console.log('Backend response status:', res.status);
        
        let data;
        try {
            data = JSON.parse(text);
        } catch {
            console.error('Failed to parse backend response as JSON');
            return jsonWithSessionCleared(
                { error: 'Backend returned invalid response', details: text.substring(0, 200) },
                { status: 502 },
            );
        }
        
        return jsonWithSessionCleared(data, { status: res.status });
    } catch (err) {
        console.error('Proxy error:', err);
        const message = err instanceof Error ? err.message : 'Unknown error';
        return jsonWithSessionCleared({ error: 'Proxy error', details: message }, { status: 500 });
    }
}
