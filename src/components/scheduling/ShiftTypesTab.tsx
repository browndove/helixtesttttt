'use client';

import { useCallback, useEffect, useState } from 'react';
import { errorText, listShiftTypes, RosterApiError, sameJson, schedFetch, shiftHours, type ShiftType } from '@/lib/roster-api';
import { Card, Empty, Icon, Loading, SaveBar, Switch, type Notify } from './roster-ui';

/**
 * Facility shift types (codes, times, hours, working or not). One list for the whole facility;
 * every roster and report uses it. PUT /scheduling/shift-types upserts one code at a time.
 */

type Row = ShiftType & { key: string; isNew?: boolean };

const toRows = (list: ShiftType[]): Row[] => list.map(s => ({ ...s, key: s.code }));
const strip = (r: Row): ShiftType => ({
    code: r.code, label: r.label, start_time: r.start_time, end_time: r.end_time,
    hours: r.is_working ? shiftHours(r.start_time, r.end_time) : 0, is_working: r.is_working, sort_order: r.sort_order,
});

let keySeq = 0;

export default function ShiftTypesTab({ onNotify }: { onNotify: Notify }) {
    const [saved, setSaved] = useState<Row[] | null>(null);
    const [rows, setRows] = useState<Row[]>([]);
    const [error, setError] = useState('');
    const [saving, setSaving] = useState(false);
    const [confirmDelete, setConfirmDelete] = useState('');
    const [deleting, setDeleting] = useState('');

    const load = useCallback(async () => {
        setError('');
        try {
            const list = toRows(listShiftTypes(await schedFetch<unknown>('shift-types')));
            setSaved(list);
            setRows(list);
        } catch (err) {
            setError(errorText(err));
        }
    }, []);
    useEffect(() => { void load(); }, [load]);

    if (!saved && !error) return <div className="ro-page"><Loading /></div>;
    if (!saved) {
        return (
            <div className="ro-page">
                <section className="settings-section">
                    <Empty icon="cloud_off" title="Couldn’t load shift types" text={error} action={<button type="button" className="btn btn-secondary btn-sm" onClick={() => void load()}><Icon name="refresh" size={15} />Try again</button>} />
                </section>
            </div>
        );
    }

    const set = (key: string, patch: Partial<Row>) => setRows(list => list.map(r => (r.key === key ? { ...r, ...patch } : r)));
    const add = (isWorking: boolean) => setRows(list => [
        ...list,
        { key: `new-${++keySeq}`, isNew: true, code: '', label: '', start_time: isWorking ? '07:00' : '', end_time: isWorking ? '15:00' : '', hours: 0, is_working: isWorking, sort_order: list.length + 1 },
    ]);

    const savedByCode = new Map(saved.map(r => [r.code, r]));
    const changed = rows.filter(r => r.isNew || !sameJson(strip(r), strip(savedByCode.get(r.code) || r)));
    const dirty = changed.length > 0;

    const validate = (): string | null => {
        const codes = new Set<string>();
        for (const r of rows) {
            if (!r.code.trim()) return 'Every shift type needs a code.';
            if (!r.label.trim()) return `Give ${r.code} a name.`;
            if (codes.has(r.code)) return `The code ${r.code} is used twice.`;
            codes.add(r.code);
            if (r.is_working && (!r.start_time || !r.end_time)) return `Set the start and end time for ${r.code}.`;
        }
        return null;
    };

    const save = async () => {
        const problem = validate();
        if (problem) { onNotify(problem, 'error'); return; }
        setSaving(true);
        try {
            for (const r of changed) await schedFetch('shift-types', { method: 'PUT', body: strip(r) });
            onNotify(`${changed.length === 1 ? 'Shift type' : `${changed.length} shift types`} saved`, 'success');
            await load();
        } catch (err) {
            onNotify(errorText(err), 'error');
            await load();
        } finally {
            setSaving(false);
        }
    };

    const remove = async (r: Row) => {
        if (r.isNew) { setRows(list => list.filter(x => x.key !== r.key)); return; }
        setDeleting(r.code);
        try {
            await schedFetch(`shift-types/${encodeURIComponent(r.code)}`, { method: 'DELETE' });
            onNotify(`${r.code} deleted`, 'success');
            setConfirmDelete('');
            await load();
        } catch (err) {
            onNotify(
                err instanceof RosterApiError && err.status === 409
                    ? `${r.code} is in use (rosters, attendance, templates or targets refer to it), so it can’t be deleted.`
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
                    {deleting === r.code ? 'Deleting…' : 'Delete'}
                </button>
            </span>
        ) : (
            <button
                type="button"
                className="btn btn-ghost btn-xs ro-icon-btn"
                aria-label={`Delete ${r.code || 'shift type'}`}
                title={r.isNew ? 'Remove' : 'Delete this shift type'}
                onClick={() => (r.isNew ? void remove(r) : setConfirmDelete(r.key))}
            >
                <Icon name="delete_outline" size={17} />
            </button>
        )
    );

    const codeInput = (r: Row, placeholder: string) => (
        <input
            className="input ro-code"
            aria-label="Code"
            placeholder={placeholder}
            maxLength={6}
            value={r.code}
            readOnly={!r.isNew}
            title={r.isNew ? undefined : 'Saved codes can’t be renamed. Delete it and add a new one if it’s unused.'}
            onChange={e => set(r.key, { code: e.target.value.toUpperCase().replace(/\s/g, '') })}
        />
    );

    const working = rows.filter(r => r.is_working);
    const other = rows.filter(r => !r.is_working);

    return (
        <div className="ro-page ro-stack">
            <Card
                title="Working shifts" icon="view_timeline"
                sub="The shifts this facility works. Every roster and report uses these codes."
                actions={<button type="button" className="btn btn-secondary btn-sm" onClick={() => add(true)}><Icon name="add" size={15} />Add shift</button>}
                flush
            >
                {working.length === 0 ? (
                    <Empty icon="schedule" title="No shifts yet" text="Add the shifts this facility works, e.g. Morning 07:00–15:00." />
                ) : (
                    <div className="ro-table-wrap">
                        <table className="ro-table">
                            <thead>
                                <tr><th>Name</th><th>Code</th><th>Start</th><th>End</th><th className="is-num">Hours</th><th>Working</th><th aria-label="Actions" /></tr>
                            </thead>
                            <tbody>
                                {working.map(r => (
                                    <tr key={r.key}>
                                        <td><input className="input" aria-label="Shift name" placeholder="Morning" value={r.label} onChange={e => set(r.key, { label: e.target.value })} /></td>
                                        <td>{codeInput(r, 'M')}</td>
                                        <td><input className="input ro-time" type="time" aria-label="Start time" value={r.start_time} onChange={e => set(r.key, { start_time: e.target.value })} /></td>
                                        <td><input className="input ro-time" type="time" aria-label="End time" value={r.end_time} onChange={e => set(r.key, { end_time: e.target.value })} /></td>
                                        <td className="is-num ro-muted">{r.start_time && r.end_time ? `${shiftHours(r.start_time, r.end_time)}h` : ''}</td>
                                        <td><Switch label={`${r.code || 'Shift'} is a working shift`} checked onChange={v => set(r.key, { is_working: v })} /></td>
                                        <td>{actions(r)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </Card>

            <Card
                title="Other codes" icon="label"
                sub="Codes that aren’t working time, such as AL (annual leave), SL (sick leave) or OFF."
                actions={<button type="button" className="btn btn-secondary btn-sm" onClick={() => add(false)}><Icon name="add" size={15} />Add code</button>}
                flush
            >
                {other.length === 0 ? (
                    <Empty icon="label" title="No other codes yet" />
                ) : (
                    <div className="ro-table-wrap">
                        <table className="ro-table">
                            <thead><tr><th>Name</th><th>Code</th><th>Working</th><th aria-label="Actions" /></tr></thead>
                            <tbody>
                                {other.map(r => (
                                    <tr key={r.key}>
                                        <td><input className="input" aria-label="Code name" placeholder="Annual leave" value={r.label} onChange={e => set(r.key, { label: e.target.value })} /></td>
                                        <td>{codeInput(r, 'AL')}</td>
                                        <td><Switch label={`${r.code || 'Code'} is a working shift`} checked={false} onChange={v => set(r.key, { is_working: v, start_time: r.start_time || '07:00', end_time: r.end_time || '15:00' })} /></td>
                                        <td>{actions(r)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
                <p className="ro-foot">Saved codes can’t be renamed. A code that rosters, attendance or templates use can’t be deleted.</p>
            </Card>

            <SaveBar dirty={dirty} saving={saving} onSave={() => void save()} onDiscard={() => setRows(saved)} />
        </div>
    );
}
