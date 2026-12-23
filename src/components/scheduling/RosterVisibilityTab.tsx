'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { appendFacilityIdForProxy } from '@/lib/facility-client';
import {
    errorText, normalizeVisibility, sameJson, schedFetch,
    type Person, type RosterVisibility, type VisibilityGrant, type VisibilityMode,
} from '@/lib/roster-api';
import { Avatar, Callout, Card, Empty, Icon, Loading, PeoplePicker, SaveBar, ToggleChips, type Notify } from './roster-ui';

/**
 * Who sees other departments' rosters (GET/PUT /scheduling/roster-visibility). Facility admins
 * only. Everyone always sees their own departments with names; viewers see every roster; grants
 * add departments per person. Sending viewer_ids or grants replaces that whole list.
 * For staff who aren't schedulers this also limits assignments, on-duty, coverage, staff and
 * shift details.
 */

const MODES: Array<{ value: VisibilityMode; icon: string; label: string; help: string }> = [
    { value: 'everyone', icon: 'public', label: 'Everyone sees every roster', help: 'Staff see every department’s roster, with names. This is the default.' },
    { value: 'own_department', icon: 'domain', label: 'Staff see only their own department', help: 'Other departments’ rosters are hidden.' },
    { value: 'counts_only', icon: 'tag', label: 'Other departments show numbers only', help: 'Staff see how many people are on each shift elsewhere, without names.' },
];

type Dept = { id: string; name: string };

function parseDepartments(raw: unknown): Dept[] {
    const rec = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const list = Array.isArray(raw) ? raw : Array.isArray(rec.data) ? rec.data : Array.isArray(rec.departments) ? rec.departments : [];
    return (list as Array<Record<string, unknown>>)
        .map(d => ({ id: String(d?.id ?? ''), name: String(d?.name ?? '').trim() }))
        .filter(d => d.id && d.name)
        .sort((a, b) => a.name.localeCompare(b.name));
}

const sortGrants = (grants: VisibilityGrant[]) => grants
    .map(g => ({ user_id: g.user_id, can_see: [...g.can_see].sort() }))
    .sort((a, b) => a.user_id.localeCompare(b.user_id));

export default function RosterVisibilityTab({ people, onNotify }: { people: Person[]; onNotify: Notify }) {
    const [saved, setSaved] = useState<RosterVisibility | null>(null);
    const [draft, setDraft] = useState<RosterVisibility | null>(null);
    const [known, setKnown] = useState<Person[]>([]);
    const [departments, setDepartments] = useState<Dept[]>([]);
    const [canEdit, setCanEdit] = useState(true);
    const [error, setError] = useState('');
    const [saving, setSaving] = useState(false);
    /** The grant being edited (user id), or 'new' while adding one. */
    const [editing, setEditing] = useState<string | null>(null);
    const [newPerson, setNewPerson] = useState<string[]>([]);

    const apply = useCallback((raw: unknown) => {
        const v = normalizeVisibility(raw);
        const doc: RosterVisibility = { mode: v.mode, viewer_ids: v.viewer_ids, grants: v.grants };
        setSaved(doc);
        setDraft(doc);
        setKnown([...v.viewers, ...v.grantPeople]);
        setCanEdit(v.can_edit);
        setEditing(null);
    }, []);

    const load = useCallback(async () => {
        setError('');
        try {
            apply(await schedFetch<unknown>('roster-visibility'));
        } catch (err) {
            setError(errorText(err));
        }
    }, [apply]);
    useEffect(() => { void load(); }, [load]);

    useEffect(() => {
        void (async () => {
            try {
                const res = await fetch(await appendFacilityIdForProxy('/api/proxy/departments'), { credentials: 'include' });
                if (res.ok) setDepartments(parseDepartments(await res.json()));
            } catch { /* department names fall back to "Unknown department" */ }
        })();
    }, []);

    // People named in the saved setting stay pickable even before the staff list loads.
    const pickable = useMemo(() => {
        const ids = new Set(people.map(p => p.id));
        const extra = known.filter((p, i) => !ids.has(p.id) && known.findIndex(k => k.id === p.id) === i);
        return [...people, ...extra];
    }, [people, known]);
    const personById = useMemo(() => new Map(pickable.map(p => [p.id, p])), [pickable]);
    const deptName = useMemo(() => new Map(departments.map(d => [d.id, d.name])), [departments]);

    if (!draft && !error) return <div className="ro-page"><Loading /></div>;
    if (!draft || !saved) {
        return (
            <div className="ro-page">
                <section className="settings-section">
                    <Empty icon="cloud_off" title="Couldn’t load roster visibility" text={error} action={<button type="button" className="btn btn-secondary btn-sm" onClick={() => void load()}><Icon name="refresh" size={15} />Try again</button>} />
                </section>
            </div>
        );
    }

    const set = (patch: Partial<RosterVisibility>) => setDraft(d => (d ? { ...d, ...patch } : d));
    const setGrant = (userId: string, canSee: string[]) => set({
        grants: draft.grants.some(g => g.user_id === userId)
            ? draft.grants.map(g => (g.user_id === userId ? { ...g, can_see: canSee } : g))
            : [...draft.grants, { user_id: userId, can_see: canSee }],
    });
    const removeGrant = (userId: string) => set({ grants: draft.grants.filter(g => g.user_id !== userId) });

    const dirty = saved.mode !== draft.mode
        || !sameJson([...saved.viewer_ids].sort(), [...draft.viewer_ids].sort())
        || !sameJson(sortGrants(saved.grants), sortGrants(draft.grants));

    const save = async () => {
        setSaving(true);
        try {
            const grants = draft.grants.filter(g => g.can_see.length > 0);
            apply(await schedFetch<unknown>('roster-visibility', {
                method: 'PUT',
                body: { mode: draft.mode, viewer_ids: draft.viewer_ids, grants },
            }));
            onNotify('Roster visibility saved. Staff apps update within about 30 seconds.', 'success');
        } catch (err) {
            onNotify(errorText(err), 'error');
        } finally {
            setSaving(false);
        }
    };

    const deptOptions = departments.map(d => ({ value: d.id, label: d.name }));
    const grantedIds = new Set(draft.grants.map(g => g.user_id));

    return (
        <div className="ro-page ro-stack">
            {!canEdit && (
                <Callout icon="lock">Only facility admins can change roster visibility.</Callout>
            )}

            <Card title="What staff see of other departments" icon="visibility" sub="Everyone always sees their own departments with names. Schedulers always see the rosters they manage." flush>
                <div role="radiogroup" aria-label="Roster visibility">
                    {MODES.map(m => (
                        <label key={m.value} className={`settings-row ro-option${!canEdit ? ' ro-disabled' : ''}${draft.mode === m.value ? ' is-on' : ''}`}>
                            <span className="ro-option__icon"><Icon name={m.icon} size={18} /></span>
                            <div className="ro-row__text">
                                <div className="settings-row__label">{m.label}</div>
                                <div className="settings-row__desc">{m.help}</div>
                            </div>
                            <input type="radio" className="ro-radio" name="roster-visibility" checked={draft.mode === m.value} disabled={!canEdit} onChange={() => set({ mode: m.value })} />
                        </label>
                    ))}
                </div>
            </Card>

            {draft.mode !== 'everyone' && (
                <>
                    <Card title="Always see every roster" icon="group" sub="For leadership, such as matrons or the nursing director: every department, with names, whatever the setting above.">
                        <PeoplePicker label="People who always see every roster" people={pickable} value={draft.viewer_ids} onChange={ids => set({ viewer_ids: ids })} disabled={!canEdit} />
                    </Card>

                    <Card
                        title="Extra departments per person"
                        icon="person_add"
                        sub="Let someone see a few other departments with names, on top of the setting above."
                        actions={canEdit && editing !== 'new' ? (
                            <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setNewPerson([]); setEditing('new'); }}>
                                <Icon name="add" size={15} />Add person
                            </button>
                        ) : undefined}
                        flush
                    >
                        {editing === 'new' && (
                            <div className="settings-row settings-row--wrap rv-add">
                                <div className="rv-add__person">
                                    <PeoplePicker
                                        label="Person"
                                        people={pickable.filter(p => !grantedIds.has(p.id))}
                                        value={newPerson}
                                        multiple={false}
                                        placeholder="Choose a person…"
                                        onChange={ids => setNewPerson(ids.slice(-1))}
                                    />
                                </div>
                                {newPerson[0] && (
                                    <>
                                        <div className="ro-muted">Departments they can also see:</div>
                                        <ToggleChips label="Departments" options={deptOptions} values={[]} onChange={ids => { setGrant(newPerson[0], ids); setEditing(newPerson[0]); }} />
                                    </>
                                )}
                                <div><button type="button" className="btn btn-ghost btn-xs" onClick={() => setEditing(null)}>Cancel</button></div>
                            </div>
                        )}

                        {draft.grants.length === 0 && editing !== 'new' ? (
                            <Empty icon="person_add" title="No one yet" text="Everyone sees only what the setting above allows." />
                        ) : draft.grants.length > 0 && (
                            <div className="ro-table-wrap">
                                <table className="ro-table rv-table">
                                    <thead>
                                        <tr><th>Name</th><th>Job title</th><th>Can also see</th><th aria-label="Actions" /></tr>
                                    </thead>
                                    <tbody>
                                        {draft.grants.map(g => {
                                            const person = personById.get(g.user_id);
                                            const isEditing = editing === g.user_id;
                                            return (
                                                <tr key={g.user_id}>
                                                    <td>
                                                        <span className="rv-person"><Avatar name={person?.name || '?'} photo={person?.photo} />{person?.name || 'Unknown person'}</span>
                                                    </td>
                                                    <td className="ro-muted">{person?.sub || '—'}</td>
                                                    <td>
                                                        {isEditing ? (
                                                            <ToggleChips label={`Departments ${person?.name || ''} can see`} options={deptOptions} values={g.can_see} onChange={ids => setGrant(g.user_id, ids)} />
                                                        ) : g.can_see.length ? (
                                                            <span className="rv-chips">
                                                                {g.can_see.map(id => <span key={id} className="rv-chip">{deptName.get(id) || 'Unknown department'}</span>)}
                                                            </span>
                                                        ) : (
                                                            <span className="ro-muted">None chosen (won’t be saved)</span>
                                                        )}
                                                    </td>
                                                    <td>
                                                        {canEdit && (
                                                            <span className="st-actions">
                                                                <button type="button" className="btn btn-ghost btn-xs" onClick={() => setEditing(isEditing ? null : g.user_id)}>
                                                                    {isEditing ? 'Done' : 'Edit'}
                                                                </button>
                                                                <button type="button" className="btn btn-ghost btn-xs ro-icon-btn" aria-label={`Remove ${person?.name || 'person'}`} onClick={() => removeGrant(g.user_id)}>
                                                                    <Icon name="delete_outline" size={17} />
                                                                </button>
                                                            </span>
                                                        )}
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </Card>
                </>
            )}

            {canEdit && <SaveBar dirty={dirty} saving={saving} onSave={() => void save()} onDiscard={() => { setDraft(saved); setEditing(null); }} />}
        </div>
    );
}
