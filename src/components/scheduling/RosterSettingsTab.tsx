'use client';

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import CustomSelect from '@/components/CustomSelect';
import { parseCareUnits, type CareUnit } from '@/lib/care-units';
import {
    PAIRS,
    SENIORITIES,
    SENIORITY_LABEL,
    errorText,
    isPlainTarget,
    listShiftTypes,
    normalizeDepartmentSettings,
    normalizeRosterSettings,
    normalizeTargets,
    sameJson,
    schedFetch,
    shiftHours,
    type ApprovalType,
    type DaysOffRule,
    type DepartmentSettings,
    type PairingValue,
    type Person,
    type RosterSettings,
    type Seniority,
    type ShiftTarget,
    type ShiftType,
} from '@/lib/roster-api';
import { Callout, Card, Chips, Empty, Icon, Loading, NumberInput, PeoplePicker, Row, SaveBar, Segmented, SoonTag, Switch, ToggleChips, type Notify } from './roster-ui';

type ShiftRow = ShiftType & { isNew?: boolean };

type Loaded = {
    roster: RosterSettings;
    dept: DepartmentSettings;
    shifts: ShiftRow[];
    targets: ShiftTarget[];
};

const PAIR_OPTIONS: Array<{ value: PairingValue; label: string }> = [
    { value: 'required', label: 'Required' },
    { value: 'allowed', label: 'Allowed' },
    { value: 'not_allowed', label: 'Not allowed' },
];

const APPROVAL_LABEL: Record<ApprovalType, { label: string; icon: string }> = {
    leave: { label: 'Leave approval', icon: 'beach_access' },
    swap: { label: 'Shift swap approval', icon: 'swap_horiz' },
    roster: { label: 'Roster approval', icon: 'event_available' },
};

type Group = 'general' | 'shifts' | 'staff' | 'rules' | 'approvals' | 'windows';

const GROUPS: Array<{ id: Group; icon: string; label: string; sub: string }> = [
    { id: 'general', icon: 'apartment', label: 'Workstation', sub: 'Where and how often' },
    { id: 'shifts', icon: 'schedule', label: 'Shifts & codes', sub: 'Shift times, staffing, codes' },
    { id: 'staff', icon: 'military_tech', label: 'Ranks & pairing', sub: 'Seniority and who works together' },
    { id: 'rules', icon: 'rule', label: 'Hours & rest', sub: 'Shift limits, rest and days off' },
    { id: 'approvals', icon: 'verified_user', label: 'Approvals', sub: 'Who approves requests' },
    { id: 'windows', icon: 'event_note', label: 'Deadlines', sub: 'Submission and review windows' },
];

const pairLabel = (key: string) => key.split('+').map(s => SENIORITY_LABEL[s as Seniority] || s).join(' + ');

/** Min staff per code from the plain (no role, no weekday) target rows. */
function minStaffMap(targets: ShiftTarget[]): Record<string, number> {
    const out: Record<string, number> = {};
    for (const t of targets) if (isPlainTarget(t)) out[t.code] = t.target;
    return out;
}

export default function RosterSettingsTab({ departmentId, departmentName, people, onNotify }: {
    departmentId: string;
    departmentName: string;
    people: Person[];
    onNotify: Notify;
}) {
    const [saved, setSaved] = useState<Loaded | null>(null);
    const [draft, setDraft] = useState<Loaded | null>(null);
    const [minStaff, setMinStaff] = useState<Record<string, number>>({});
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [units, setUnits] = useState<CareUnit[] | null>(null);
    const [group, setGroup] = useState<Group>('general');

    const load = useCallback(async () => {
        setLoading(true);
        setError('');
        const q = { department_id: departmentId };
        try {
            const [r, d, s, t] = await Promise.all([
                schedFetch<unknown>('roster-settings', { query: q }),
                schedFetch<unknown>('settings', { query: q }),
                schedFetch<unknown>('shift-types'),
                schedFetch<unknown>('targets', { query: q }),
            ]);
            const doc: Loaded = {
                roster: normalizeRosterSettings(r),
                dept: normalizeDepartmentSettings(d),
                shifts: listShiftTypes(s),
                targets: normalizeTargets(t),
            };
            setSaved(doc);
            setDraft(doc);
            setMinStaff(minStaffMap(doc.targets));
        } catch (err) {
            setError(errorText(err));
        } finally {
            setLoading(false);
        }
    }, [departmentId]);

    useEffect(() => { void load(); }, [load]);

    // Workstations are the facility's care units (wards/units), same list as Add staff.
    useEffect(() => {
        let alive = true;
        fetch('/api/proxy/units', { credentials: 'include' })
            .then(res => (res.ok ? res.json() : []))
            .then(data => { if (alive) setUnits(parseCareUnits(data)); })
            .catch(() => { if (alive) setUnits([]); });
        return () => { alive = false; };
    }, []);

    const savedMin = useMemo(() => (saved ? minStaffMap(saved.targets) : {}), [saved]);
    const dirty = !!saved && !!draft && (!sameJson(saved, draft) || !sameJson(savedMin, minStaff));

    // Warn before leaving the page with unsaved edits.
    useEffect(() => {
        if (!dirty) return;
        const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
        window.addEventListener('beforeunload', warn);
        return () => window.removeEventListener('beforeunload', warn);
    }, [dirty]);

    if (loading && !draft) return <Loading />;
    if (error && !draft) {
        return (
            <section className="settings-section">
                <Empty icon="cloud_off" title="Couldn’t load roster settings" text={error} action={<button type="button" className="btn btn-secondary btn-sm" onClick={() => void load()}><Icon name="refresh" size={15} />Try again</button>} />
            </section>
        );
    }
    if (!draft || !saved) return null;

    const r = draft.roster;
    const setRoster = (fn: (p: RosterSettings) => RosterSettings) => setDraft(prev => (prev ? { ...prev, roster: fn(prev.roster) } : prev));
    const setDept = (fn: (p: DepartmentSettings) => DepartmentSettings) => setDraft(prev => (prev ? { ...prev, dept: fn(prev.dept) } : prev));
    const setShifts = (fn: (p: ShiftRow[]) => ShiftRow[]) => setDraft(prev => (prev ? { ...prev, shifts: fn(prev.shifts) } : prev));
    const setRest = <K extends keyof RosterSettings['rest']>(k: K, v: RosterSettings['rest'][K]) => setRoster(p => ({ ...p, rest: { ...p.rest, [k]: v } }));
    const setSub = <K extends keyof RosterSettings['submission']>(k: K, v: number) => setRoster(p => ({ ...p, submission: { ...p.submission, [k]: v } }));
    const setReview = <K extends keyof RosterSettings['staff_review']>(k: K, v: RosterSettings['staff_review'][K]) => setRoster(p => ({ ...p, staff_review: { ...p.staff_review, [k]: v } }));
    const setRule = (i: number, patch: Partial<DaysOffRule>) => setRest('days_off_rules', r.rest.days_off_rules.map((x, j) => (j === i ? { ...x, ...patch } : x)));
    const setShift = (code: string, isNew: boolean | undefined, idx: number, patch: Partial<ShiftRow>) =>
        setShifts(list => list.map((s, j) => (j === idx && s.code === code && !!s.isNew === !!isNew ? { ...s, ...patch } : s)));

    const indexed = draft.shifts.map((s, idx) => ({ s, idx }));
    const workingShifts = indexed.filter(x => x.s.is_working);
    const rosterCodes = indexed.filter(x => !x.s.is_working);
    const codeOptions = draft.shifts.filter(s => s.is_working && s.code).map(s => ({ value: s.code, label: s.code }));

    const addShift = (is_working: boolean) => setShifts(list => [...list, {
        code: '', label: '', start_time: is_working ? '07:00' : '', end_time: is_working ? '15:00' : '', hours: 0, is_working,
        sort_order: list.length ? Math.max(...list.map(s => s.sort_order)) + 1 : 1, isNew: true,
    }]);

    const validate = (): string | null => {
        const codes = new Set<string>();
        for (const s of draft.shifts) {
            const what = s.is_working ? 'shift' : 'roster code';
            if (!s.code.trim()) return `Give every ${what} a code.`;
            if (codes.has(s.code)) return `The code “${s.code}” is used twice.`;
            codes.add(s.code);
            if (!s.label.trim()) return `Give “${s.code}” a ${s.is_working ? 'name' : 'meaning'}.`;
            if (s.is_working && (!s.start_time || !s.end_time)) return `Set the start and end time for “${s.code}”.`;
        }
        if (r.ranks.some(k => !k.name.trim())) return 'Give every rank a name.';
        if (r.rest.max_days_off && r.rest.min_days_off > r.rest.max_days_off) return 'Minimum days off can’t be more than the maximum.';
        return null;
    };

    const codeSet = new Set(draft.shifts.map(s => s.code));

    const save = async () => {
        const problem = validate();
        if (problem) { onNotify(problem, 'error'); return; }
        setSaving(true);
        const q = { department_id: departmentId };
        try {
            // 1. Shift codes (facility-wide): upsert new and changed rows only.
            const before = new Map(saved.shifts.map(s => [s.code, s]));
            for (const s of draft.shifts) {
                const row: ShiftType = { code: s.code, label: s.label, start_time: s.start_time, end_time: s.end_time, hours: s.hours, is_working: s.is_working, sort_order: s.sort_order };
                const body = { ...row, hours: row.is_working ? shiftHours(row.start_time, row.end_time) : 0 };
                const old = before.get(s.code);
                if (old && sameJson({ ...old, hours: 0 }, { ...body, hours: 0 }) && !s.isNew) continue;
                await schedFetch('shift-types', { method: 'PUT', body });
            }
            // 2. Roster settings document (replaces the whole document).
            if (!sameJson(saved.roster, draft.roster)) {
                await schedFetch('roster-settings', { method: 'PUT', query: q, body: { ...draft.roster, department_id: departmentId } });
            }
            // 3. Department settings: hours per week and cubicles.
            if (!sameJson(saved.dept, draft.dept)) {
                const dept = { ...draft.dept, department_id: departmentId };
                if (dept.work_areas.length && dept.work_area_kind === 'none') dept.work_area_kind = 'places';
                await schedFetch('settings', { method: 'PUT', query: q, body: dept });
            }
            // 4. Min staff per shift: replace only the plain per-code targets, keep role/weekday rows.
            if (!sameJson(savedMin, minStaff)) {
                const kept = draft.targets.filter(t => !isPlainTarget(t));
                const plain = Object.entries(minStaff).filter(([code, n]) => n > 0 && codeSet.has(code)).map(([code, target]) => ({ code, target }));
                await schedFetch('targets', { method: 'PUT', body: { department_id: departmentId, targets: [...kept, ...plain] } });
            }
            onNotify(`Roster settings saved for ${departmentName}`, 'success');
            await load();
        } catch (err) {
            onNotify(errorText(err), 'error');
            // Part of the save may have gone through; reload so the screen matches the server.
            await load();
        } finally {
            setSaving(false);
        }
    };
    const discard = () => { setDraft(saved); setMinStaff(savedMin); };

    const rankedForSenior = r.ranks.filter(k => k.id);

    // The backend stores the workstation as names (building, ward_unit); match the unit back by name.
    const allUnits = [...(units || [])].sort((a, b) => a.name.localeCompare(b.name));
    const deptUnits = allUnits.filter(u => u.department_id === departmentId);
    const offered = deptUnits.length ? deptUnits : allUnits;
    const current = allUnits.find(u => u.name === r.workstation.ward_unit);
    const unitOptions = [
        ...offered.map(u => ({ value: u.id, label: !deptUnits.length && u.department_name ? `${u.name} · ${u.department_name}` : u.name, triggerLabel: u.name })),
        ...(current && !offered.includes(current) ? [{ value: current.id, label: `${current.name} · ${current.department_name || 'other department'}`, triggerLabel: current.name }] : []),
        // A saved name that no longer matches a unit (renamed or removed) stays visible.
        ...(!current && r.workstation.ward_unit ? [{ value: `name:${r.workstation.ward_unit}`, label: `${r.workstation.ward_unit} (not found)` }] : []),
    ];
    const unitValue = current?.id || (r.workstation.ward_unit ? `name:${r.workstation.ward_unit}` : '');
    const pickUnit = (id: string) => {
        if (id.startsWith('name:')) return;
        const u = allUnits.find(x => x.id === id);
        setRoster(p => ({ ...p, workstation: { ward_unit: u?.name || '', building: u?.block_name || '' } }));
    };
    const setRank = (i: number, patch: Partial<RosterSettings['ranks'][number]>) => setRoster(p => ({ ...p, ranks: p.ranks.map((x, j) => (j === i ? { ...x, ...patch } : x)) }));
    const removeBtn = (label: string, onClick: () => void) => (
        <button type="button" className="btn btn-ghost ro-icon-btn" aria-label={label} title={label} onClick={onClick}><Icon name="delete_outline" size={18} /></button>
    );

    const sections: Record<Group, ReactNode> = {
        general: (
            <>
                <Card title="Default workstation" sub={<>The ward or unit {departmentName} rosters are worked in. Workstations are managed under Beds.</>} flush>
                    <div className="ro-body ro-grid2">
                        <div className="ro-field">
                            <span className="label">Ward / unit</span>
                            <CustomSelect
                                value={unitValue}
                                onChange={pickUnit}
                                options={unitOptions}
                                placeholder={units === null ? 'Loading workstations…' : unitOptions.length ? 'Choose a workstation' : 'No workstations yet'}
                                disabled={units === null || !unitOptions.length}
                                allowClear
                                clearLabel="No default workstation"
                                searchPlaceholder="Search wards and units…"
                            />
                        </div>
                        <div className="ro-field">
                            <span className="label">Building</span>
                            <input className="input" value={r.workstation.building || '—'} readOnly aria-readonly aria-label="Building (from the workstation)" />
                        </div>
                    </div>
                    <Row label="Cubicles" help="Type a name and press Enter, e.g. TRIAGE, RED, BAY 1." stack>
                        <Chips label="Cubicles" values={draft.dept.work_areas} onChange={v => setDept(p => ({ ...p, work_areas: v }))} placeholder="Add a cubicle…" upper />
                    </Row>
                </Card>
                <Card title="Roster preparation period" sub="How often a new roster is made." flush>
                    <Row label="Make a roster">
                        <Segmented
                            label="Preparation period"
                            value={r.preparation_period}
                            options={[{ value: 'monthly', label: 'Every month' }, { value: 'weekly', label: 'Every week' }, { value: 'daily', label: 'Every day' }]}
                            onChange={v => setRoster(p => ({ ...p, preparation_period: v }))}
                        />
                    </Row>
                </Card>
            </>
        ),
        shifts: (
            <>
                <Card
                    title="Default shifts"
                    sub={<>Shift codes are shared by the whole facility. Min. staff is set for {departmentName}.</>}
                    actions={<button type="button" className="btn btn-secondary btn-sm" onClick={() => addShift(true)}><Icon name="add" size={15} />Add shift</button>}
                    flush
                >
                    {workingShifts.length === 0 ? (
                        <Empty icon="schedule" title="No shifts yet" text="Add the shifts this facility works, e.g. Morning 07:00–15:00." />
                    ) : (
                        <div className="ro-table-wrap">
                            <table className="ro-table">
                                <thead>
                                    <tr>
                                        <th>Shift name</th><th>Code</th><th>Start</th><th>End</th><th className="is-num">Hours</th>
                                        <th className="is-num">Min. staff</th><th className="is-num">Max. staff</th><th aria-label="Actions" />
                                    </tr>
                                </thead>
                                <tbody>
                                    {workingShifts.map(({ s, idx }) => (
                                        <tr key={`${idx}-${s.isNew ? 'new' : s.code}`}>
                                            <td><input className="input" aria-label="Shift name" placeholder="Morning" value={s.label} onChange={e => setShift(s.code, s.isNew, idx, { label: e.target.value })} /></td>
                                            <td>
                                                <input
                                                    className="input ro-code"
                                                    aria-label="Shift code"
                                                    placeholder="M"
                                                    maxLength={6}
                                                    value={s.code}
                                                    readOnly={!s.isNew}
                                                    title={s.isNew ? undefined : 'Saved codes can’t be renamed'}
                                                    onChange={e => setShift(s.code, s.isNew, idx, { code: e.target.value.toUpperCase().replace(/\s/g, '') })}
                                                />
                                            </td>
                                            <td><input className="input ro-time" type="time" aria-label="Start time" value={s.start_time} onChange={e => setShift(s.code, s.isNew, idx, { start_time: e.target.value })} /></td>
                                            <td><input className="input ro-time" type="time" aria-label="End time" value={s.end_time} onChange={e => setShift(s.code, s.isNew, idx, { end_time: e.target.value })} /></td>
                                            <td className="is-num ro-muted">{s.start_time && s.end_time ? `${shiftHours(s.start_time, s.end_time)}h` : '—'}</td>
                                            <td className="is-num">
                                                <NumberInput label={`Minimum staff for ${s.code || 'this shift'}`} value={minStaff[s.code] || 0} onChange={n => setMinStaff(m => ({ ...m, [s.code]: n }))} />
                                            </td>
                                            <td className="is-num"><NumberInput label="Maximum staff (not saved yet)" value={0} onChange={() => {}} disabled /></td>
                                            <td>{s.isNew && removeBtn('Remove shift', () => setShifts(list => list.filter((_, j) => j !== idx)))}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                    <p className="ro-foot">
                        <SoonTag /> Max. staff isn’t stored by the backend yet. Saved shift codes can’t be deleted or renamed here.
                    </p>
                </Card>
                <Card
                    title="Additional roster codes"
                    sub="Non-working codes such as AL (annual leave) or OFF. Shared by the whole facility."
                    actions={<button type="button" className="btn btn-secondary btn-sm" onClick={() => addShift(false)}><Icon name="add" size={15} />Add code</button>}
                    flush
                >
                    {rosterCodes.length === 0 ? (
                        <Empty icon="label" title="No extra codes yet" />
                    ) : (
                        <div className="ro-table-wrap">
                            <table className="ro-table">
                                <thead><tr><th>Code</th><th>Code meaning</th><th>Assign every shift?</th><th aria-label="Actions" /></tr></thead>
                                <tbody>
                                    {rosterCodes.map(({ s, idx }) => (
                                        <tr key={`${idx}-${s.isNew ? 'new' : s.code}`}>
                                            <td>
                                                <input className="input ro-code" aria-label="Code" placeholder="AL" maxLength={6} value={s.code} readOnly={!s.isNew}
                                                    onChange={e => setShift(s.code, s.isNew, idx, { code: e.target.value.toUpperCase().replace(/\s/g, '') })} />
                                            </td>
                                            <td><input className="input" aria-label="Code meaning" placeholder="Annual leave" value={s.label} onChange={e => setShift(s.code, s.isNew, idx, { label: e.target.value })} /></td>
                                            <td><Switch label="Assign every shift (not saved yet)" checked={false} onChange={() => {}} disabled /></td>
                                            <td>{s.isNew && removeBtn('Remove code', () => setShifts(list => list.filter((_, j) => j !== idx)))}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                    <p className="ro-foot"><SoonTag /> “Assign every shift” isn’t stored by the backend yet.</p>
                </Card>
            </>
        ),
        staff: (
            <>
                <Card
                    title="Staff ranks"
                    sub="Each rank has a seniority level. A rank that staff still hold can’t be removed."
                    actions={<button type="button" className="btn btn-secondary btn-sm" onClick={() => setRoster(p => ({ ...p, ranks: [...p.ranks, { id: '', name: '', seniority: 'mid' }] }))}><Icon name="add" size={15} />Add rank</button>}
                    flush
                >
                    {r.ranks.length === 0 ? (
                        <Empty icon="military_tech" title="No ranks yet" text="e.g. Consultant (Senior), Medical Officer (Mid-level), House Officer (Junior)." />
                    ) : (
                        <div className="ro-table-wrap">
                            <table className="ro-table">
                                <thead><tr><th>Rank name</th><th>Seniority level</th><th aria-label="Actions" /></tr></thead>
                                <tbody>
                                    {r.ranks.map((k, i) => (
                                        <tr key={k.id || `new-${i}`}>
                                            <td><input className="input" aria-label="Rank name" placeholder="e.g. Senior Nursing Officer" value={k.name} onChange={e => setRank(i, { name: e.target.value })} /></td>
                                            <td style={{ width: 220 }}>
                                                <CustomSelect
                                                    value={k.seniority}
                                                    onChange={v => setRank(i, { seniority: v as Seniority })}
                                                    options={SENIORITIES.map(s => ({ value: s, label: SENIORITY_LABEL[s] }))}
                                                />
                                            </td>
                                            <td>{removeBtn(`Remove ${k.name || 'rank'}`, () => setRoster(p => ({
                                                ...p,
                                                ranks: p.ranks.filter((_, j) => j !== i),
                                                require_senior_rank_id: p.require_senior_rank_id === k.id ? null : p.require_senior_rank_id,
                                            })))}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </Card>
                <Card title="Staff pairing requirements" sub="Which seniority levels can work the same shift together." flush>
                    <div className="ro-table-wrap">
                        <table className="ro-table ro-table--matrix">
                            <thead><tr><th>Pairing</th>{PAIR_OPTIONS.map(o => <th key={o.value} className="is-center">{o.label}</th>)}</tr></thead>
                            <tbody>
                                {PAIRS.map(key => (
                                    <tr key={key}>
                                        <td className="ro-strong">{pairLabel(key)}</td>
                                        {PAIR_OPTIONS.map(o => (
                                            <td key={o.value} className="is-center">
                                                <input
                                                    type="radio"
                                                    className="ro-radio"
                                                    name={`pair-${key}`}
                                                    aria-label={`${pairLabel(key)}: ${o.label}`}
                                                    checked={(r.pairing[key] || 'allowed') === o.value}
                                                    onChange={() => setRoster(p => ({ ...p, pairing: { ...p.pairing, [key]: o.value } }))}
                                                />
                                            </td>
                                        ))}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </Card>
            </>
        ),
        rules: (
            <>
                <Card title="Shift rules" flush>
                    <Row label="Require a senior on every shift" help={r.ranks.some(k => !k.id) ? 'Save new ranks first to pick them here.' : 'Every working shift needs someone at this rank’s seniority or higher.'}>
                        <div className="ro-select">
                            <CustomSelect
                                value={r.require_senior_rank_id || ''}
                                onChange={v => setRoster(p => ({ ...p, require_senior_rank_id: v || null }))}
                                options={[{ value: '', label: 'No' }, ...rankedForSenior.map(k => ({ value: k.id, label: `${k.name} (${SENIORITY_LABEL[k.seniority]})` }))]}
                            />
                        </div>
                    </Row>
                    <Row label="Preferred max hours per week">
                        <NumberInput label="Preferred max hours per week" value={draft.dept.hours_per_week} suffix="hrs" max={168} onChange={n => setDept(p => ({ ...p, hours_per_week: n }))} />
                    </Row>
                    <Row label="Preferred max hours per shift">
                        <NumberInput label="Preferred max hours per shift" value={r.max_hours_per_shift} suffix="hrs" max={24} step={0.5} onChange={n => setRoster(p => ({ ...p, max_hours_per_shift: n }))} />
                    </Row>
                    <Row label="Excess hours adjustment" help="Hours worked above the maximum are taken off later rosters.">
                        <Switch label="Enable excess hours adjustment" checked={r.excess_hours.enabled} onChange={v => setRoster(p => ({ ...p, excess_hours: { ...p.excess_hours, enabled: v } }))} />
                    </Row>
                    {r.excess_hours.enabled && (
                        <Row label="Adjustment method" help={r.excess_hours.method === 'spread' ? 'Spread the adjustment across several rosters.' : 'Apply only to the next roster’s allocated hours.'}>
                            <Segmented
                                label="Adjustment method"
                                value={r.excess_hours.method}
                                options={[{ value: 'carry_forward', label: 'Carry forward' }, { value: 'spread', label: 'Spread' }]}
                                onChange={v => setRoster(p => ({ ...p, excess_hours: { ...p.excess_hours, method: v } }))}
                            />
                        </Row>
                    )}
                </Card>
                <Card title="Rest & day-off rules" flush>
                    <Row label="Minimum rest between shifts">
                        <NumberInput label="Minimum rest between shifts" value={r.rest.min_rest_hours} suffix="hrs" max={72} onChange={n => setRest('min_rest_hours', n)} />
                    </Row>
                    <Row label="Maximum days worked in a row">
                        <NumberInput label="Maximum uninterrupted working days" value={r.rest.max_consecutive_days} suffix="days" max={31} onChange={n => setRest('max_consecutive_days', n)} />
                    </Row>
                    <Row label="At least one weekend day off" help="For each staff member, every roster.">
                        <Switch label="At least one weekend day off" checked={r.rest.weekend_day_off} onChange={v => setRest('weekend_day_off', v)} />
                    </Row>
                    <Row label="Days off per roster" help="Minimum and maximum.">
                        <span className="ro-range">
                            <NumberInput label="Minimum days off per roster" value={r.rest.min_days_off} suffix="min" max={31} onChange={n => setRest('min_days_off', n)} />
                            <span className="ro-muted">to</span>
                            <NumberInput label="Maximum days off per roster" value={r.rest.max_days_off} suffix="max" max={31} onChange={n => setRest('max_days_off', n)} />
                        </span>
                    </Row>
                </Card>
                <Card
                    title="Days-off rules"
                    sub="Rest days owed after a run of shifts, e.g. 4 nights in a row → 3 rest days."
                    actions={<button type="button" className="btn btn-secondary btn-sm" onClick={() => setRest('days_off_rules', [...r.rest.days_off_rules, { consecutive_shifts: 4, rest_days_after: 2, shift_codes: [] }])}><Icon name="add" size={15} />Add rule</button>}
                    flush
                >
                    {r.rest.days_off_rules.length === 0 ? (
                        <Empty icon="bedtime" title="No days-off rules" />
                    ) : (
                        <div className="ro-table-wrap">
                            <table className="ro-table">
                                <thead><tr><th>Shift type</th><th className="is-num">Shifts in a row</th><th className="is-num">Rest days after</th><th aria-label="Actions" /></tr></thead>
                                <tbody>
                                    {r.rest.days_off_rules.map((rule, i) => (
                                        <tr key={i}>
                                            <td>{codeOptions.length ? <ToggleChips label="Shift codes this rule counts" options={codeOptions} values={rule.shift_codes} onChange={v => setRule(i, { shift_codes: v })} /> : <span className="ro-muted">Add shifts first</span>}</td>
                                            <td className="is-num"><NumberInput label="Number of consecutive shifts" value={rule.consecutive_shifts} min={1} max={31} onChange={n => setRule(i, { consecutive_shifts: n })} /></td>
                                            <td className="is-num"><NumberInput label="Rest days after" value={rule.rest_days_after} max={14} onChange={n => setRule(i, { rest_days_after: n })} /></td>
                                            <td>{removeBtn('Remove rule', () => setRest('days_off_rules', r.rest.days_off_rules.filter((_, j) => j !== i)))}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </Card>
            </>
        ),
        approvals: (
            <>
                <Card title="Approvals" sub="Who approves each request, and whether all of them or any one must approve." flush>
                    {r.approvals.map(a => (
                        <Row key={a.type} label={<span className="ro-inline"><Icon name={APPROVAL_LABEL[a.type].icon} size={17} />{APPROVAL_LABEL[a.type].label}</span>} stack>
                            <div className="ro-approval">
                                <PeoplePicker
                                    label={`${APPROVAL_LABEL[a.type].label}: staff responsible`}
                                    people={people}
                                    value={a.approvers}
                                    placeholder="Add an approver…"
                                    onChange={ids => setRoster(p => ({ ...p, approvals: p.approvals.map(x => (x.type === a.type ? { ...x, approvers: ids } : x)) }))}
                                />
                                <Segmented
                                    label={`${APPROVAL_LABEL[a.type].label}: all or any`}
                                    value={a.mode}
                                    options={[{ value: 'any', label: 'Any one' }, { value: 'all', label: 'All' }]}
                                    onChange={v => setRoster(p => ({ ...p, approvals: p.approvals.map(x => (x.type === a.type ? { ...x, mode: v } : x)) }))}
                                />
                            </div>
                        </Row>
                    ))}
                </Card>
                <Card title={<>Staff availability approvals <SoonTag /></>} sub="How staff requests for days and shifts are granted. The backend doesn’t store this yet." flush>
                    {([
                        ['manager', 'Manager decides', 'Default. The manager approves each request.'],
                        ['fcfs', 'First come, first served', 'Requests are granted in the order they arrive.'],
                        ['combined', 'Combined', 'First come, first served on normal days; the manager decides on sensitive days.'],
                    ] as const).map(([value, label, help]) => (
                        <label key={value} className="settings-row ro-option ro-disabled">
                            <div className="ro-row__text">
                                <div className="settings-row__label">{label}</div>
                                <div className="settings-row__desc">{help}</div>
                            </div>
                            <input type="radio" className="ro-radio" name="availability-mode" checked={value === 'manager'} disabled readOnly />
                        </label>
                    ))}
                </Card>
            </>
        ),
        windows: (
            <>
                <Card title="Submission windows" sub="When staff can send annual leave and availability." flush>
                    <Row label="Annual leave" help="Opens and closes this many days before the year ends.">
                        <span className="ro-range">
                            <NumberInput label="Annual leave submission opens" value={r.submission.annual_leave_opens_days_before_year_end} suffix="opens" max={365} onChange={n => setSub('annual_leave_opens_days_before_year_end', n)} />
                            <NumberInput label="Annual leave submission deadline" value={r.submission.annual_leave_deadline_days_before_year_end} suffix="closes" max={365} onChange={n => setSub('annual_leave_deadline_days_before_year_end', n)} />
                        </span>
                    </Row>
                    <Row label="Staff availability" help="Opens and closes this many days before the roster period starts.">
                        <span className="ro-range">
                            <NumberInput label="Staff availability submission opens" value={r.submission.availability_opens_days_before} suffix="opens" max={120} onChange={n => setSub('availability_opens_days_before', n)} />
                            <NumberInput label="Staff availability submission deadline" value={r.submission.availability_deadline_days_before} suffix="closes" max={120} onChange={n => setSub('availability_deadline_days_before', n)} />
                        </span>
                    </Row>
                </Card>
                <Card title="Staff review" sub="Let staff check the roster before it’s published." flush>
                    <Row label="Allow staff to review the roster before publishing">
                        <Switch label="Let staff review the roster before publishing" checked={r.staff_review.enabled} onChange={v => setReview('enabled', v)} />
                    </Row>
                    {r.staff_review.enabled && (
                        <Row label="Review window" help="Opens and closes this many days before the roster period starts.">
                            <span className="ro-range">
                                <NumberInput label="Staff roster review opens" value={r.staff_review.opens_days_before} suffix="opens" max={120} onChange={n => setReview('opens_days_before', n)} />
                                <NumberInput label="Staff roster review deadline" value={r.staff_review.deadline_days_before} suffix="closes" max={120} onChange={n => setReview('deadline_days_before', n)} />
                            </span>
                        </Row>
                    )}
                </Card>
            </>
        ),
    };

    const active = GROUPS.find(g => g.id === group)!;

    return (
        <div className="ro-split">
            <nav className="ro-nav" aria-label="Roster settings sections">
                <p className="section-title ro-nav__title">Roster settings</p>
                {GROUPS.map(g => (
                    <button key={g.id} type="button" className={`ro-nav__item${group === g.id ? ' is-on' : ''}`} aria-current={group === g.id ? 'page' : undefined} onClick={() => setGroup(g.id)}>
                        <Icon name={g.icon} size={18} />
                        <span className="ro-nav__text">
                            <span className="ro-nav__label">{g.label}</span>
                            <span className="ro-nav__sub">{g.sub}</span>
                        </span>
                    </button>
                ))}
                <p className="ro-nav__note">These defaults apply to every new {departmentName} roster. A manager can change them when creating one.</p>
            </nav>
            <div className="ro-stack">
                <div className="ro-pagehead">
                    <h2>{active.label}</h2>
                    <p>{active.sub}</p>
                </div>
                {sections[group]}
                {error && <Callout tone="warn" icon="cloud_off">{error}</Callout>}
                <SaveBar dirty={dirty} saving={saving} onSave={() => void save()} onDiscard={discard} />
            </div>
        </div>
    );
}
