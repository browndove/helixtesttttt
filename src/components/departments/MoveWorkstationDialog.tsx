'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Moves a unit/ward or a department between Primary Work Stations and Other Departments with
 * `workstation_type` (PUT /units/{id} or PUT /departments/{id}).
 *
 * To Other Departments: Other departments have no roster, so the backend first answers
 * 409 `roster_will_be_deleted` with what would be deleted. We show that and only resend with
 * `confirm_delete_roster: true` once the admin agrees. 409 `rooms_have_beds` means a room that
 * would be deleted still has beds; nothing was changed.
 * To Primary Work Stations: `beds` or `roster_only`; it starts with an empty roster.
 */

export type WorkstationType = 'beds' | 'roster_only' | 'other';

export type MoveTarget = {
    kind: 'unit' | 'dept';
    id: string;
    name: string;
    to: 'other' | 'primary';
    /** Pre-selects Inpatient beds when moving to Primary. */
    hasBeds?: boolean;
};

export type RosterDeleted = {
    shifts: number;
    upcoming_shifts: number;
    roster_periods: number;
    team_members: number;
    rooms_deleted: string[];
};

export type MoveResult = { target: MoveTarget; type: WorkstationType; rosterDeleted: RosterDeleted | null };

type Phase =
    | { step: 'checking' }
    | { step: 'confirm'; willDelete: RosterDeleted }
    | { step: 'beds'; rooms: string[] }
    | { step: 'choose' }
    | { step: 'error'; message: string };

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const int = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0);
const names = (v: unknown) => (Array.isArray(v) ? v.map(x => (typeof x === 'string' ? x : String(rec(x).name ?? ''))).map(s => s.trim()).filter(Boolean) : []);

function parseRosterDeleted(raw: unknown): RosterDeleted | null {
    const r = rec(raw);
    if (!Object.keys(r).length) return null;
    return {
        shifts: int(r.shifts),
        upcoming_shifts: int(r.upcoming_shifts),
        roster_periods: int(r.roster_periods),
        team_members: int(r.team_members),
        rooms_deleted: names(r.rooms_deleted),
    };
}

function errorText(data: Record<string, unknown>, fallback: string): string {
    for (const key of ['message', 'error', 'detail']) {
        const v = data[key];
        if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return fallback;
}

const NOTHING_COUNTED: RosterDeleted = { shifts: 0, upcoming_shifts: 0, roster_periods: 0, team_members: 0, rooms_deleted: [] };

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** "Room A", or the name as is when it already says what it is. */
const roomName = (name: string) => (/^[A-Za-z0-9]{1,3}$/.test(name) ? `Room ${name}` : name);

function listText(items: string[]): string {
    if (items.length <= 1) return items.join('');
    return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

export default function MoveWorkstationDialog({
    target,
    schedulingOnly,
    onClose,
    onMoved,
}: {
    target: MoveTarget;
    /** Scheduling-only facilities have no beds, so Inpatient beds isn't offered. */
    schedulingOnly: boolean;
    onClose: () => void;
    onMoved: (result: MoveResult) => void;
}) {
    const [phase, setPhase] = useState<Phase>(target.to === 'other' ? { step: 'checking' } : { step: 'choose' });
    const [choice, setChoice] = useState<'beds' | 'roster_only'>(target.hasBeds && !schedulingOnly ? 'beds' : 'roster_only');
    const [saving, setSaving] = useState(false);
    const started = useRef(false);

    const url = `/api/proxy/${target.kind === 'unit' ? 'units' : 'departments'}/${encodeURIComponent(target.id)}`;

    /** PUT workstation_type; returns the parsed body and status. */
    const put = useCallback(async (body: Record<string, unknown>) => {
        const res = await fetch(url, {
            method: 'PUT',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        const data = rec(await res.json().catch(() => ({})));
        return { ok: res.ok, status: res.status, data: rec(data.data ?? data) };
    }, [url]);

    /** True when the reply shows the move happened (older backends ignore workstation_type). */
    const moved = (data: Record<string, unknown>, type: WorkstationType) => (
        data.workstation_type === type || (type === 'other' && data.workstation_removed === true)
    );

    const handleReply = useCallback((reply: { ok: boolean; status: number; data: Record<string, unknown> }, type: WorkstationType) => {
        const { ok, status, data } = reply;
        if (ok) {
            if (moved(data, type)) {
                onMoved({ target, type, rosterDeleted: parseRosterDeleted(data.roster_deleted) });
            } else {
                setPhase({ step: 'error', message: 'This server can’t move workstations between sections yet.' });
            }
            return;
        }
        const code = String(data.error_code ?? '');
        if (status === 409 && code === 'roster_will_be_deleted') {
            setPhase({ step: 'confirm', willDelete: parseRosterDeleted(data.will_delete) ?? NOTHING_COUNTED });
        } else if (status === 409 && code === 'rooms_have_beds') {
            setPhase({ step: 'beds', rooms: names(data.rooms) });
        } else {
            setPhase({ step: 'error', message: errorText(data, `Couldn’t move ${target.name}.`) });
        }
    }, [onMoved, target]);

    // To Other Departments: ask first, without confirming, to learn what would be deleted.
    useEffect(() => {
        if (target.to !== 'other' || started.current) return;
        started.current = true;
        void (async () => {
            try {
                handleReply(await put({ workstation_type: 'other' }), 'other');
            } catch {
                setPhase({ step: 'error', message: `Couldn’t reach the server to move ${target.name}.` });
            }
        })();
    }, [target, put, handleReply]);

    const submit = async () => {
        if (saving) return;
        setSaving(true);
        try {
            if (phase.step === 'confirm') {
                handleReply(await put({ workstation_type: 'other', confirm_delete_roster: true }), 'other');
            } else if (phase.step === 'choose') {
                handleReply(await put({ workstation_type: choice }), choice);
            }
        } catch {
            setPhase({ step: 'error', message: `Couldn’t reach the server to move ${target.name}.` });
        } finally {
            setSaving(false);
        }
    };

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !saving) onClose(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose, saving]);

    const title = target.to === 'other' ? 'Move to Other Departments' : 'Move to Primary Work Stations';
    const p: React.CSSProperties = { fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.5, margin: '0 0 10px' };

    let body: React.ReactNode;
    let action: React.ReactNode = null;
    if (phase.step === 'checking') {
        body = <p style={p}>Checking what moving <strong>{target.name}</strong> would delete…</p>;
    } else if (phase.step === 'error') {
        body = <p style={{ ...p, color: 'var(--danger, #b42318)' }}>{phase.message}</p>;
    } else if (phase.step === 'beds') {
        body = (
            <>
                <p style={p}>
                    <strong>{target.name}</strong> can’t move yet.{' '}
                    {phase.rooms.length > 0
                        ? <>{listText(phase.rooms.map(roomName))} still {phase.rooms.length === 1 ? 'has' : 'have'} beds</>
                        : <>A room that would be deleted still has beds</>}
                    . Move or remove those beds first.
                </p>
                <p style={{ ...p, marginBottom: 0 }}>Nothing was changed.</p>
            </>
        );
    } else if (phase.step === 'confirm') {
        const w = phase.willDelete;
        const past = Math.max(0, w.shifts - w.upcoming_shifts);
        body = (
            <>
                <p style={p}>
                    Other departments have no roster, so moving <strong>{target.name}</strong> deletes its roster:
                </p>
                <ul style={{ ...p, paddingLeft: 18, listStyle: 'disc' }}>
                    <li>
                        {w.shifts > 0
                            ? <>Every shift on its roster: <strong>{plural(w.shifts, 'shift')}</strong> ({w.upcoming_shifts.toLocaleString()} upcoming, {past.toLocaleString()} past), with their open shifts and attendance records.</>
                            : <>Its roster. It has no shifts yet.</>}
                    </li>
                    <li>
                        {w.roster_periods > 0 ? <>{plural(w.roster_periods, 'roster period')}</> : <>Its roster periods</>}, with reviews and comments, and its roster settings, shift codes, targets, templates, staff rules and schedulers.
                    </li>
                    {w.rooms_deleted.length > 0 && (
                        <li>
                            {w.rooms_deleted.length === 1 ? 'Its room with its own roster: ' : `Its ${w.rooms_deleted.length} rooms with their own roster: `}
                            <strong>{listText(w.rooms_deleted.map(roomName))}</strong>.
                        </li>
                    )}
                </ul>
                <p style={p}>
                    {target.kind === 'unit'
                        ? <>It stays under Other Departments. {w.team_members > 0 ? <>Its {plural(w.team_members, 'team member')} stay on it{w.rooms_deleted.length > 0 ? ', with no room' : ''}.</> : null}</>
                        : <>The department stays, under Other Departments. {w.team_members > 0 ? <>Its {plural(w.team_members, 'team member')} become department members.</> : null}</>}
                </p>
                <p style={{ ...p, marginBottom: 0, fontWeight: 600, color: 'var(--text-primary)' }}>This can’t be undone.</p>
            </>
        );
        action = (
            <button type="button" className="btn btn-danger btn-sm" onClick={() => void submit()} disabled={saving}>
                {saving ? 'Deleting roster…' : 'Delete roster and move'}
            </button>
        );
    } else {
        const options = ([
            { value: 'beds', label: 'Inpatient beds', help: 'A ward or unit with beds, and a roster.' },
            { value: 'roster_only', label: 'Roster only', help: 'A workstation with a staff roster, no beds.' },
        ] as const).filter(o => !(o.value === 'beds' && schedulingOnly));
        body = (
            <>
                <p style={p}>What does <strong>{target.name}</strong> have? It starts with an empty roster.</p>
                <div role="radiogroup" aria-label="Workstation type" style={{ display: 'grid', gap: 8 }}>
                    {options.map(o => (
                        <label
                            key={o.value}
                            style={{
                                display: 'flex', gap: 10, alignItems: 'flex-start', padding: '10px 12px', borderRadius: 8, cursor: 'pointer',
                                border: `1px solid ${choice === o.value ? 'var(--helix-primary, #1e3a5f)' : 'var(--border-subtle)'}`,
                            }}
                        >
                            <input type="radio" name="move-workstation-type" checked={choice === o.value} onChange={() => setChoice(o.value)} style={{ marginTop: 2 }} />
                            <span>
                                <span style={{ display: 'block', fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>{o.label}</span>
                                <span style={{ display: 'block', fontSize: 12, color: 'var(--text-muted)' }}>{o.help}</span>
                            </span>
                        </label>
                    ))}
                </div>
            </>
        );
        action = (
            <button type="button" className="btn btn-primary btn-sm" onClick={() => void submit()} disabled={saving}>
                {saving ? 'Moving…' : 'Move'}
            </button>
        );
    }

    return (
        <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="move-workstation-title"
            style={{
                position: 'fixed', inset: 0, zIndex: 2000, display: 'flex', alignItems: 'center', justifyContent: 'center',
                padding: 16, background: 'rgba(15, 23, 42, 0.45)', backdropFilter: 'blur(2px)',
            }}
            onClick={() => { if (!saving) onClose(); }}
        >
            <div
                className="card"
                style={{
                    width: 'min(520px, 100%)', maxHeight: 'calc(100vh - 32px)', overflowY: 'auto', padding: '18px 18px 16px',
                    background: 'var(--surface-card)', border: '1px solid var(--border-subtle)', boxShadow: '0 14px 32px rgba(2, 6, 23, 0.22)',
                }}
                onClick={e => e.stopPropagation()}
            >
                <div id="move-workstation-title" style={{ fontSize: 17, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 10 }}>{title}</div>
                {body}
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} disabled={saving}>
                        {action ? 'Cancel' : 'Close'}
                    </button>
                    {action}
                </div>
            </div>
        </div>
    );
}
