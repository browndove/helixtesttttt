'use client';

import { useEffect, useMemo, useState } from 'react';
import CustomSelect from '@/components/CustomSelect';
import {
    WEEKDAYS,
    errorText,
    formatDate,
    listPeriods,
    listShiftTypes,
    newId,
    normalizeStaffRules,
    personFromStaff,
    sameJson,
    schedFetch,
    type Person,
    type RosterPeriod,
    type ShiftType,
    type StaffRule,
} from '@/lib/roster-api';
import { Avatar, Callout, Card, Empty, Icon, Loading, PeoplePicker, SaveBar, Segmented, ToggleChips, type Notify } from './roster-ui';
import { useProposedDoc } from './useProposedDoc';

const EMPTY: StaffRule[] = [];

const blankRule = (): StaffRule => ({
    id: newId(), staff_id: '', kind: 'cant_work', weekdays: [], shift_codes: [],
    duration: 'always', start_date: '', end_date: '', period_id: '', strictness: 'must',
});

/** "Can't work Mon, Tue · Night" style summary of when a rule applies. */
function whenText(rule: StaffRule, shifts: Map<string, ShiftType>): string {
    const days = rule.weekdays.length === 0 || rule.weekdays.length === 7 ? 'any day' : [...rule.weekdays].sort().map(d => WEEKDAYS[d]).join(', ');
    const codes = rule.shift_codes.length === 0 ? 'any shift' : rule.shift_codes.map(c => shifts.get(c)?.label || c).join(', ');
    return `${days} · ${codes}`;
}

function durationText(rule: StaffRule, periods: RosterPeriod[]): string {
    if (rule.duration === 'always') return 'Always';
    if (rule.duration === 'date_range') return `${formatDate(rule.start_date) || '…'} – ${formatDate(rule.end_date) || '…'}`;
    const p = periods.find(x => x.id === rule.period_id);
    return p ? `Roster ${formatDate(p.start_date)} – ${formatDate(p.end_date)}` : 'This roster only';
}

export default function StaffRulesTab({ departmentId, departmentName, people, onNotify }: {
    departmentId: string;
    departmentName: string;
    people: Person[];
    onNotify: Notify;
}) {
    const query = useMemo(() => ({ department_id: departmentId }), [departmentId]);
    const doc = useProposedDoc({ path: 'staff-rules', query, key: departmentId, normalize: normalizeStaffRules, fallback: EMPTY });
    const [shifts, setShifts] = useState<ShiftType[]>([]);
    const [periods, setPeriods] = useState<RosterPeriod[]>([]);
    const [members, setMembers] = useState<Person[]>([]);
    const [editing, setEditing] = useState<StaffRule | null>(null);

    useEffect(() => {
        let alive = true;
        schedFetch<unknown>('shift-types').then(r => alive && setShifts(listShiftTypes(r))).catch(() => {});
        schedFetch<unknown>('periods', { query: { department_id: departmentId } }).then(r => alive && setPeriods(listPeriods(r))).catch(() => {});
        // Department roster members first; fall back to all facility staff.
        schedFetch<{ members?: unknown[] }>('roster', { query: { department_id: departmentId } })
            .then(r => alive && setMembers((r?.members || []).map(personFromStaff).filter((p): p is Person => !!p)))
            .catch(() => {});
        return () => { alive = false; };
    }, [departmentId]);

    const shiftMap = useMemo(() => new Map(shifts.map(s => [s.code, s])), [shifts]);
    const pickable = members.length ? members : people;
    const nameOf = useMemo(() => {
        const m = new Map<string, string>();
        for (const p of [...people, ...members]) m.set(p.id, p.name);
        return (id: string) => m.get(id) || 'Unknown person';
    }, [people, members]);

    const rules = doc.draft;
    if (doc.loading && !rules) return <div className="ro-page"><Loading /></div>;
    if (doc.error && !rules) {
        return (
            <div className="ro-page">
                <section className="settings-section">
                    <Empty icon="cloud_off" title="Couldn’t load staff rules" text={doc.error} action={<button type="button" className="btn btn-secondary btn-sm" onClick={() => void doc.reload()}><Icon name="refresh" size={15} />Try again</button>} />
                </section>
            </div>
        );
    }
    if (!rules) return null;

    const locked = doc.unavailable;
    const dirty = !!doc.saved && !sameJson(doc.saved, rules);
    const openPeriods = periods.filter(p => p.status !== 'published');

    const commit = () => {
        if (!editing) return;
        if (!editing.staff_id) { onNotify('Choose who the rule is for.', 'error'); return; }
        if (editing.duration === 'date_range' && (!editing.start_date || !editing.end_date || editing.end_date < editing.start_date)) {
            onNotify('Set a start and end date (end on or after start).', 'error');
            return;
        }
        if (editing.duration === 'this_roster' && !editing.period_id) { onNotify('Choose which roster.', 'error'); return; }
        const exists = rules.some(r => r.id === editing.id);
        doc.setDraft(exists ? rules.map(r => (r.id === editing.id ? editing : r)) : [...rules, editing]);
        setEditing(null);
    };

    const save = async () => {
        try {
            await doc.save({ department_id: departmentId, rules });
            onNotify(`Staff rules saved for ${departmentName}`, 'success');
        } catch (err) {
            onNotify(errorText(err), 'error');
        }
    };

    const e = editing;
    const setE = (patch: Partial<StaffRule>) => setEditing(prev => (prev ? { ...prev, ...patch } : prev));
    const working = shifts.filter(s => s.is_working);

    return (
        <div className="ro-page ro-stack">
            {locked && (
                <Callout tone="warn" icon="info">
                    <strong>UI only.</strong> This is a preview. Rules aren’t saved or used by rosters yet.
                </Callout>
            )}

            {e && (
                <Card title={rules.some(r => r.id === e.id) ? 'Edit rule' : 'New staff rule'} sub="Must follow blocks a roster that breaks the rule. Try to follow only flags it." flush>
                    <div className="ro-body ro-form">
                        <div className="ro-field">
                            <span className="label">Who?</span>
                            <PeoplePicker label="Staff member" people={pickable} value={e.staff_id ? [e.staff_id] : []} multiple={false} placeholder="Search staff…" onChange={ids => setE({ staff_id: ids[0] || '' })} />
                        </div>
                        <div className="ro-field">
                            <span className="label">What?</span>
                            <Segmented label="Rule type" value={e.kind} options={[{ value: 'only_works', label: 'Only works' }, { value: 'cant_work', label: 'Can’t work' }]} onChange={v => setE({ kind: v })} />
                        </div>
                        <div className="ro-field ro-field--wide">
                            <span className="label">When? <span className="ro-hint">Leave empty for any day or any shift</span></span>
                            <div className="ro-when">
                                <ToggleChips label="Days" options={WEEKDAYS.map((d, i) => ({ value: i, label: d }))} values={e.weekdays} onChange={v => setE({ weekdays: v })} />
                                {working.length > 0 && <span className="ro-when__sep" aria-hidden />}
                                {working.length > 0 && (
                                    <ToggleChips label="Shifts" options={working.map(s => ({ value: s.code, label: s.label || s.code }))} values={e.shift_codes} onChange={v => setE({ shift_codes: v })} />
                                )}
                            </div>
                        </div>
                        <div className="ro-field">
                            <span className="label">How long?</span>
                            <Segmented
                                label="How long"
                                value={e.duration}
                                options={[{ value: 'always', label: 'Always' }, { value: 'date_range', label: 'Date range' }, { value: 'this_roster', label: 'One roster' }]}
                                onChange={v => setE({ duration: v })}
                            />
                            {e.duration === 'date_range' && (
                                <div className="ro-dates">
                                    <input className="input" type="date" aria-label="Start date" value={e.start_date} onChange={ev => setE({ start_date: ev.target.value })} />
                                    <span className="ro-muted">to</span>
                                    <input className="input" type="date" aria-label="End date" value={e.end_date} min={e.start_date || undefined} onChange={ev => setE({ end_date: ev.target.value })} />
                                </div>
                            )}
                            {e.duration === 'this_roster' && (
                                openPeriods.length ? (
                                    <div className="ro-dates">
                                        <CustomSelect
                                            value={e.period_id}
                                            onChange={v => setE({ period_id: v })}
                                            placeholder="Choose a roster…"
                                            options={openPeriods.map(p => ({ value: p.id, label: `${formatDate(p.start_date)} – ${formatDate(p.end_date)} (${p.status || 'draft'})` }))}
                                        />
                                    </div>
                                ) : <span className="ro-hint ro-dates">No draft rosters for this department yet.</span>
                            )}
                        </div>
                        <div className="ro-field">
                            <span className="label">Strict level</span>
                            <Segmented label="Strict level" value={e.strictness} options={[{ value: 'must', label: 'Must follow' }, { value: 'try', label: 'Try to follow' }]} onChange={v => setE({ strictness: v })} />
                        </div>
                    </div>
                    <div className="ro-formfoot">
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditing(null)}>Cancel</button>
                        <button type="button" className="btn btn-primary btn-sm" onClick={commit}>{rules.some(r => r.id === e.id) ? 'Update rule' : 'Add rule'}</button>
                    </div>
                </Card>
            )}

            <Card
                title="Specific staff rules"
                sub={`Rules for people in ${departmentName}, applied when a roster is made.`}
                actions={!e && <button type="button" className="btn btn-primary btn-sm" onClick={() => setEditing(blankRule())}><Icon name="add" size={15} />Add rule</button>}
                flush
            >
                {rules.length === 0 ? (
                    <Empty icon="person_pin_circle" title="No staff rules" text="e.g. “Ama can’t work night shifts” or “Kofi only works Mondays and Tuesdays”." />
                ) : (
                    <div className="ro-table-wrap">
                        <table className="ro-table">
                            <thead><tr><th>Staff</th><th>Rule</th><th>When</th><th>How long</th><th>Strict level</th><th aria-label="Actions" /></tr></thead>
                            <tbody>
                                {rules.map(rule => (
                                    <tr key={rule.id}>
                                        <td><span className="ro-inline"><Avatar name={nameOf(rule.staff_id)} /><span className="ro-strong">{nameOf(rule.staff_id)}</span></span></td>
                                        <td><span className={`badge ${rule.kind === 'cant_work' ? 'badge-error' : 'badge-success'}`}>{rule.kind === 'cant_work' ? 'Can’t work' : 'Only works'}</span></td>
                                        <td>{whenText(rule, shiftMap)}</td>
                                        <td className="ro-muted">{durationText(rule, periods)}</td>
                                        <td><span className={`badge ${rule.strictness === 'must' ? 'badge-info' : 'badge-neutral'}`}>{rule.strictness === 'must' ? 'Must follow' : 'Try to follow'}</span></td>
                                        <td className="ro-rowactions">
                                            <button type="button" className="btn btn-ghost ro-icon-btn" aria-label="Edit rule" title="Edit" onClick={() => setEditing(rule)}><Icon name="edit" size={17} /></button>
                                            <button type="button" className="btn btn-ghost ro-icon-btn" aria-label="Delete rule" title="Delete" onClick={() => doc.setDraft(rules.filter(r => r.id !== rule.id))}><Icon name="delete_outline" size={18} /></button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </Card>

            {!locked && <SaveBar dirty={dirty} saving={doc.saving} onSave={() => void save()} onDiscard={doc.discard} />}
        </div>
    );
}
