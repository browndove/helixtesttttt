'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { errorText, normalizeVisibility, sameJson, schedFetch, type Person, type RosterVisibility, type VisibilityMode } from '@/lib/roster-api';
import { Callout, Card, Empty, Icon, Loading, PeoplePicker, SaveBar, type Notify } from './roster-ui';

/**
 * Who sees other departments' rosters (GET/PUT /scheduling/roster-visibility). Facility admins
 * only. Viewers see every roster whatever the mode. For staff who aren't schedulers the mode
 * also limits assignments, on-duty, coverage and the shifts on staff profiles.
 */

const MODES: Array<{ value: VisibilityMode; icon: string; label: string; help: string }> = [
    { value: 'everyone', icon: 'public', label: 'Everyone sees every roster', help: 'Staff see the rosters of every department. This is the default.' },
    { value: 'own_department', icon: 'domain', label: 'Own department only', help: 'Staff see only the rosters of their own department.' },
    { value: 'counts_only', icon: 'tag', label: 'Head counts only', help: 'Staff see how many people are on each shift in other departments, without names.' },
];

export default function RosterVisibilityTab({ people, onNotify }: { people: Person[]; onNotify: Notify }) {
    const [saved, setSaved] = useState<RosterVisibility | null>(null);
    const [draft, setDraft] = useState<RosterVisibility | null>(null);
    const [viewers, setViewers] = useState<Person[]>([]);
    const [canEdit, setCanEdit] = useState(true);
    const [error, setError] = useState('');
    const [saving, setSaving] = useState(false);

    const apply = useCallback((raw: unknown) => {
        const v = normalizeVisibility(raw);
        const doc = { mode: v.mode, viewer_ids: v.viewer_ids };
        setSaved(doc);
        setDraft(doc);
        setViewers(v.viewers);
        setCanEdit(v.can_edit);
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

    // Viewers come back with names; keep them pickable even before the staff list loads.
    const pickable = useMemo(() => {
        const ids = new Set(people.map(p => p.id));
        return [...people, ...viewers.filter(v => !ids.has(v.id))];
    }, [people, viewers]);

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
    const dirty = !sameJson(saved, draft);

    const save = async () => {
        setSaving(true);
        try {
            apply(await schedFetch<unknown>('roster-visibility', { method: 'PUT', body: { mode: draft.mode, viewer_ids: draft.viewer_ids } }));
            onNotify('Roster visibility saved. Staff apps update within about 30 seconds.', 'success');
        } catch (err) {
            onNotify(errorText(err), 'error');
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="ro-page ro-stack">
            {!canEdit && (
                <Callout icon="lock">Only facility admins can change roster visibility.</Callout>
            )}

            <Card title="What staff see of other departments" icon="visibility" sub="Applies to the whole facility. Schedulers always see the rosters they manage." flush>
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
                <Card title="People who see every roster" icon="group" sub="For leadership: these people see every department, with names, whatever the setting above.">
                    <PeoplePicker label="People who see every roster" people={pickable} value={draft.viewer_ids} onChange={ids => set({ viewer_ids: ids })} disabled={!canEdit} />
                </Card>
            )}

            {canEdit && <SaveBar dirty={dirty} saving={saving} onSave={() => void save()} onDiscard={() => setDraft(saved)} />}
        </div>
    );
}
