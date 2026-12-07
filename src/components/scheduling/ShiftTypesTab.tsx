'use client';

import { useCallback, useEffect, useState } from 'react';
import {
    errorText, listShiftTypes, renameSummary, RosterApiError, schedFetch, shiftHours,
    type ShiftKind, type ShiftType,
} from '@/lib/roster-api';
import { Card, Empty, Icon, Loading, SaveBar, Switch, type Notify } from './roster-ui';

/**
 * Standard shift codes: the facility's list that each workstation copies from. Schedulers then
 * keep their own codes per workstation in the scheduling app; editing a standard code here
 * doesn't change workstations that already copied it.
 * PUT /scheduling/shift-types upserts one code (no department_id/unit_id); `old_code` renames.
 */

type Row = ShiftType & {
    key: string;
    isNew?: boolean;
    /** Set while renaming a saved code: the code it had. */
    renameFrom?: string;
};

const KINDS: Array<{ kind: ShiftKind; title: string; icon: string; sub: string; empty: string; add: string; color: string }> = [
    {
        kind: 'shift', title: 'Shift codes', icon: 'view_timeline',
        sub: 'Timed working shifts, such as Morning, Afternoon and Night. Every roster needs them.',
        empty: 'Add the shifts this facility works, e.g. Morning 07:00–15:00.', add: 'Add shift', color: '#2563eb',
    },
    {
        kind: 'rest', title: 'Rest and leave codes', icon: 'event_busy',
        sub: 'When someone isn’t working: days off, annual leave, sick leave. Never counted as working time.',
        empty: 'Add codes such as OFF, AL (annual leave) or SL (sick leave).', add: 'Add code', color: '#64748b',
    },
    {
        kind: 'additional', title: 'Additional codes', icon: 'label',
        sub: 'Used on top of a shift, such as Triage, Red or Yellow. Each workstation chooses which to use.',
        empty: 'Add codes such as TRIAGE or RED if rosters mark extra duties.', add: 'Add code', color: '#d97706',
    },
];

const toRows = (list: ShiftType[]): Row[] => list.map(s => ({ ...s, key: s.code }));

/** The PUT body for one code. */
function body(r: Row): Record<string, unknown> {
    const timed = r.kind !== 'rest' && !!r.start_time && !!r.end_time;
    return {
        code: r.code,
        label: r.label.trim(),
        kind: r.kind,
        start_time: timed ? r.start_time : '',
        end_time: timed ? r.end_time : '',
        hours: timed ? shiftHours(r.start_time, r.end_time) : 0,
        color: r.color,
        sort_order: r.sort_order,
        ...(r.kind === 'rest' ? { is_leave: r.is_leave } : {}),
        ...(r.renameFrom && r.renameFrom !== r.code ? { old_code: r.renameFrom } : {}),
    };
}

const same = (a: Row, b: Row) => JSON.stringify(body(a)) === JSON.stringify(body(b));

let keySeq = 0;

export default function ShiftTypesTab({ onNotify }: { onNotify: Notify }) {
    const [saved, setSaved] = useState<Row[] | null>(null);
    const [rows, setRows] = useState<Row[]>([]);
    const [error, setError] = useState('');
    const [saving, setSaving] = useState(false);
    const [confirmDelete, setConfirmDelete] = useState('');
    const [deleting, setDeleting] = useState('');
    /** Per-row problems from the last save, shown under the field. */
    const [rowErrors, setRowErrors] = useState<Record<string, { field: 'label' | 'code'; message: string }>>({});

    const fetchSaved = useCallback(async () => toRows(listShiftTypes(await schedFetch<unknown>('shift-types'))), []);

    const load = useCallback(async () => {
        setError('');
        try {
            const list = await fetchSaved();
            setSaved(list);
            setRows(list);
            setRowErrors({});
        } catch (err) {
            setError(errorText(err));
        }
    }, [fetchSaved]);
    useEffect(() => { void load(); }, [load]);

    if (!saved && !error) return <div className="ro-page"><Loading /></div>;
    if (!saved) {
        return (
            <div className="ro-page">
                <section className="settings-section">
                    <Empty icon="cloud_off" title="Couldn’t load shift codes" text={error} action={<button type="button" className="btn btn-secondary btn-sm" onClick={() => void load()}><Icon name="refresh" size={15} />Try again</button>} />
                </section>
            </div>
        );
    }

    const set = (key: string, patch: Partial<Row>) => {
        setRows(list => list.map(r => (r.key === key ? { ...r, ...patch } : r)));
        setRowErrors(prev => {
            if (!prev[key]) return prev;
            const next = { ...prev };
            delete next[key];
            return next;
        });
    };
    const add = (kind: ShiftKind) => setRows(list => [
        ...list,
        {
            key: `new-${++keySeq}`, isNew: true, code: '', label: '', kind,
            start_time: kind === 'shift' ? '07:00' : '', end_time: kind === 'shift' ? '15:00' : '',
            hours: 0, is_working: kind !== 'rest', is_leave: false,
            color: KINDS.find(k => k.kind === kind)?.color || '', sort_order: list.length + 1,
        },
    ]);

    const savedByCode = new Map(saved.map(r => [r.code, r]));
    const changed = rows.filter(r => r.isNew || r.renameFrom || !same(r, savedByCode.get(r.code) || r));
    const dirty = changed.length > 0;

    const validate = (): string | null => {
        const codes = new Set<string>();
        for (const r of rows) {
            if (!r.code.trim()) return 'Every code needs a short code, e.g. M or AL.';
            if (!r.label.trim()) return `Give ${r.code} a name.`;
            if (codes.has(r.code)) return `The code ${r.code} is used twice.`;
            codes.add(r.code);
            if (r.kind === 'shift' && (!r.start_time || !r.end_time)) return `Set the start and end time for ${r.code}.`;
        }
        return null;
    };

    const save = async () => {
        const problem = validate();
        if (problem) { onNotify(problem, 'error'); return; }
        setSaving(true);
        setRowErrors({});
        // Renames first, so a new code can't clash with one that's about to move.
        const queue = [...changed].sort((a, b) => Number(!!b.renameFrom) - Number(!!a.renameFrom));
        let done = 0;
        try {
            for (const r of queue) {
                const res = await schedFetch<unknown>('shift-types', { method: 'PUT', body: body(r) });
                if (r.renameFrom && r.renameFrom !== r.code) onNotify(renameSummary(res), 'success');
                done++;
                // Mark it saved so a later failure doesn't send it again.
                setRows(list => list.map(x => (x.key === r.key ? { ...x, key: x.code, isNew: false, renameFrom: undefined } : x)));
            }
            onNotify(`${done === 1 ? 'Code' : `${done} codes`} saved`, 'success');
            await load();
        } catch (err) {
            const failed = queue[done];
            if (err instanceof RosterApiError && failed) {
                if (err.status === 409 && err.code === 'duplicate_label') {
                    setRowErrors({ [failed.key]: { field: 'label', message: err.message } });
                } else if (err.status === 409) {
                    setRowErrors({ [failed.key]: { field: 'code', message: `${failed.code} already exists.` } });
                } else if (err.status === 404 && failed.renameFrom) {
                    setRowErrors({ [failed.key]: { field: 'code', message: `${failed.renameFrom} no longer exists. Reload and try again.` } });
                }
            }
            onNotify(
                err instanceof RosterApiError && err.status === 403 && failed?.renameFrom
                    ? 'Only facility admins can rename codes.'
                    : errorText(err),
                'error',
            );
            // Keep the unsaved edits; refresh what's saved so finished rows stop looking changed.
            try { setSaved(await fetchSaved()); } catch { /* keep the old copy */ }
        } finally {
            setSaving(false);
        }
    };

    const remove = async (r: Row) => {
        if (r.isNew) { setRows(list => list.filter(x => x.key !== r.key)); return; }
        setDeleting(r.code);
        try {
            await schedFetch(`shift-types/${encodeURIComponent(r.renameFrom || r.code)}`, { method: 'DELETE' });
            onNotify(`${r.renameFrom || r.code} deleted`, 'success');
            setConfirmDelete('');
            await load();
        } catch (err) {
            onNotify(
                err instanceof RosterApiError && err.status === 409
                    ? `${r.code} is in use (rosters, attendance, templates or targets refer to it), so it can’t be deleted. Rename it instead.`
                    : errorText(err),
                'error',
            );
        } finally {
            setDeleting('');
        }
    };

    const actions = (r: Row) => (
        confirmDelete === r.key ? (
            <span className="ro-inline-confirm">
                <button type="button" className="btn btn-secondary btn-xs" onClick={() => setConfirmDelete('')} disabled={!!deleting}>Keep</button>
                <button type="button" className="btn btn-danger btn-xs" onClick={() => void remove(r)} disabled={!!deleting}>
                    {deleting === (r.renameFrom || r.code) ? 'Deleting…' : 'Delete'}
                </button>
            </span>
        ) : (
            <span className="st-actions">
                {!r.isNew && (
                    r.renameFrom ? (
                        <button
                            type="button"
                            className="btn btn-ghost btn-xs"
                            onClick={() => set(r.key, { code: r.renameFrom, renameFrom: undefined })}
                        >
                            Cancel rename
                        </button>
                    ) : (
                        <button
                            type="button"
                            className="btn btn-ghost btn-xs ro-icon-btn"
                            aria-label={`Rename ${r.code}`}
                            title="Rename code (facility admins). Shifts, templates and rules using it move to the new code."
                            onClick={() => set(r.key, { renameFrom: r.code })}
                        >
                            <Icon name="drive_file_rename_outline" size={17} />
                        </button>
                    )
                )}
                <button
                    type="button"
                    className="btn btn-ghost btn-xs ro-icon-btn"
                    aria-label={`Delete ${r.code || 'code'}`}
                    title={r.isNew ? 'Remove' : 'Delete this code'}
                    onClick={() => (r.isNew ? void remove(r) : setConfirmDelete(r.key))}
                >
                    <Icon name="delete_outline" size={17} />
                </button>
            </span>
        )
    );

    const fieldError = (r: Row, field: 'label' | 'code') => (
        rowErrors[r.key]?.field === field ? <div className="st-error" role="alert">{rowErrors[r.key].message}</div> : null
    );

    const nameCell = (r: Row, placeholder: string) => (
        <td>
            <input
                className="input"
                aria-label="Name"
                aria-invalid={rowErrors[r.key]?.field === 'label' || undefined}
                placeholder={placeholder}
                value={r.label}
                onChange={e => set(r.key, { label: e.target.value })}
            />
            {fieldError(r, 'label')}
        </td>
    );

    const codeCell = (r: Row, placeholder: string) => {
        const editable = r.isNew || !!r.renameFrom;
        return (
            <td>
                <input
                    className={`input ro-code${r.renameFrom ? ' st-renaming' : ''}`}
                    aria-label={r.renameFrom ? `New code for ${r.renameFrom}` : 'Code'}
                    placeholder={placeholder}
                    maxLength={6}
                    value={r.code}
                    readOnly={!editable}
                    title={editable ? undefined : 'Use Rename to change a saved code.'}
                    onChange={e => set(r.key, { code: e.target.value.toUpperCase().replace(/\s/g, '') })}
                />
                {r.renameFrom && r.renameFrom !== r.code && <div className="st-hint">was {r.renameFrom}</div>}
                {fieldError(r, 'code')}
            </td>
        );
    };

    const colorCell = (r: Row) => (
        <td>
            <input
                type="color"
                className="st-color"
                aria-label={`Colour for ${r.code || 'code'}`}
                value={/^#[0-9a-f]{6}$/i.test(r.color) ? r.color : KINDS.find(k => k.kind === r.kind)?.color}
                onChange={e => set(r.key, { color: e.target.value })}
            />
        </td>
    );

    const timeCells = (r: Row) => (
        <>
            <td><input className="input ro-time" type="time" aria-label="Start time" value={r.start_time} onChange={e => set(r.key, { start_time: e.target.value })} /></td>
            <td><input className="input ro-time" type="time" aria-label="End time" value={r.end_time} onChange={e => set(r.key, { end_time: e.target.value })} /></td>
            <td className="is-num ro-muted">{r.start_time && r.end_time ? `${shiftHours(r.start_time, r.end_time)}h` : ''}</td>
        </>
    );

    return (
        <div className="ro-page ro-stack">
            {KINDS.map(group => {
                const list = rows.filter(r => r.kind === group.kind);
                return (
                    <Card
                        key={group.kind}
                        title={group.title}
                        icon={group.icon}
                        sub={group.sub}
                        actions={<button type="button" className="btn btn-secondary btn-sm" onClick={() => add(group.kind)}><Icon name="add" size={15} />{group.add}</button>}
                        flush
                    >
                        {list.length === 0 ? (
                            <Empty icon={group.icon} title="None yet" text={group.empty} />
                        ) : (
                            <div className="ro-table-wrap">
                                <table className="ro-table st-table">
                                    <thead>
                                        <tr>
                                            <th>Name</th>
                                            <th>Code</th>
                                            {group.kind !== 'rest' && <><th>Start{group.kind === 'additional' ? ' (optional)' : ''}</th><th>End</th><th className="is-num">Hours</th></>}
                                            {group.kind === 'rest' && <th>Leave</th>}
                                            <th>Colour</th>
                                            <th aria-label="Actions" />
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {list.map(r => (
                                            <tr key={r.key}>
                                                {nameCell(r, group.kind === 'shift' ? 'Morning' : group.kind === 'rest' ? 'Annual leave' : 'Triage')}
                                                {codeCell(r, group.kind === 'shift' ? 'M' : group.kind === 'rest' ? 'AL' : 'TRI')}
                                                {group.kind !== 'rest' && timeCells(r)}
                                                {group.kind === 'rest' && (
                                                    <td>
                                                        <Switch
                                                            label={`${r.code || 'Code'} is leave, not a day off`}
                                                            checked={r.is_leave}
                                                            onChange={v => set(r.key, { is_leave: v })}
                                                        />
                                                    </td>
                                                )}
                                                {colorCell(r)}
                                                <td>{actions(r)}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                        {group.kind === 'rest' && list.length > 0 && (
                            <p className="ro-foot">Turn on Leave for codes such as AL or SL, so they count as leave rather than a day off.</p>
                        )}
                    </Card>
                );
            })}

            <p className="ro-muted st-note">
                <Icon name="info" size={15} />
                These are the standard codes new workstations copy. Schedulers adjust each workstation’s own codes in the scheduling app; changing a code here doesn’t change workstations that already copied it.
            </p>

            <SaveBar dirty={dirty} saving={saving} onSave={() => void save()} onDiscard={() => { setRows(saved); setRowErrors({}); }} />
        </div>
    );
}
