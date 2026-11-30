'use client';

import { errorText, normalizeVisibility, sameJson, type Person, type RosterVisibility, type VisibilityMode } from '@/lib/roster-api';
import { Callout, Card, Empty, Icon, Loading, PeoplePicker, SaveBar, type Notify } from './roster-ui';
import { useProposedDoc } from './useProposedDoc';

const FALLBACK: RosterVisibility = { mode: 'everyone', see_all_user_ids: [] };

const MODES: Array<{ value: VisibilityMode; icon: string; label: string; help: string }> = [
    { value: 'everyone', icon: 'public', label: 'Everyone sees everything', help: 'Staff see the rosters of every department, unit and cubicle. This is the default.' },
    { value: 'own_department', icon: 'domain', label: 'Own department only', help: 'Staff see only the rosters of their own department and units.' },
    { value: 'counts_only', icon: 'tag', label: 'Counts only', help: 'Staff see how many people are on each shift, without names.' },
];

/** What staff get in the app's Other Rosters tab (from the Nov 29 roster spec). */
const APP_FEATURES: Array<[string, string, string]> = [
    ['visibility', 'Read-only', 'Find and contact who’s on shift in other departments. Managers see the same view; managing stays in Manage Roster.'],
    ['publish', 'Published only', 'Drafts never appear here.'],
    ['filter_alt', 'Filters', 'Department, ward/unit and cubicle — only the rosters the person may see.'],
    ['calendar_view_month', 'Views', 'Daily (default), weekly and monthly, as a calendar or grid. Pick any date; today is highlighted.'],
    ['groups', 'Monthly calendar', 'A head count per day, with a blue dot on the viewer’s own shift days. Tap a day for names by shift.'],
    ['person_search', 'Search', 'Find a person and see which shift they’re on today; tap them for their profile.'],
    ['ios_share', 'Share', 'Share and export the roster.'],
];

export default function OtherRostersTab({ people, onNotify }: { people: Person[]; onNotify: Notify }) {
    const doc = useProposedDoc({ path: 'roster-visibility', key: 'facility', normalize: normalizeVisibility, fallback: FALLBACK });
    const d = doc.draft;

    if (doc.loading && !d) return <div className="ro-page"><Loading /></div>;
    if (doc.error && !d) {
        return (
            <div className="ro-page">
                <section className="settings-section">
                    <Empty icon="cloud_off" title="Couldn’t load roster visibility" text={doc.error} action={<button type="button" className="btn btn-secondary btn-sm" onClick={() => void doc.reload()}><Icon name="refresh" size={15} />Try again</button>} />
                </section>
            </div>
        );
    }
    if (!d) return null;

    const locked = doc.unavailable;
    const set = (patch: Partial<RosterVisibility>) => doc.setDraft(p => (p ? { ...p, ...patch } : p));
    const dirty = !!doc.saved && !sameJson(doc.saved, d);

    const save = async () => {
        try {
            await doc.save({ ...d, see_all_user_ids: d.mode === 'everyone' ? [] : d.see_all_user_ids });
            onNotify('Roster visibility saved', 'success');
        } catch (err) {
            onNotify(errorText(err), 'error');
        }
    };

    return (
        <div className="ro-page ro-stack">
            {locked && (
                <Callout tone="warn" icon="info">
                    <strong>UI only.</strong> This is a preview and can’t be changed yet. Staff currently see every roster.
                </Callout>
            )}

            <Card title="Who can see what" sub="What staff see in the app’s Other Rosters tab. Applies to the whole facility." flush>
                <div role="radiogroup" aria-label="Roster visibility">
                    {MODES.map(m => (
                        <label key={m.value} className={`settings-row ro-option${locked ? ' ro-disabled' : ''}${d.mode === m.value ? ' is-on' : ''}`}>
                            <span className="ro-option__icon"><Icon name={m.icon} size={18} /></span>
                            <div className="ro-row__text">
                                <div className="settings-row__label">{m.label}</div>
                                <div className="settings-row__desc">{m.help}</div>
                            </div>
                            <input type="radio" className="ro-radio" name="roster-visibility" checked={d.mode === m.value} disabled={locked} onChange={() => set({ mode: m.value })} />
                        </label>
                    ))}
                </div>
            </Card>

            {d.mode !== 'everyone' && (
                <Card title="People who can still see every roster" sub="For leadership: these people see every department, with names, whatever the setting above.">
                    <PeoplePicker label="People who can see every roster" people={people} value={d.see_all_user_ids} onChange={ids => set({ see_all_user_ids: ids })} disabled={locked} />
                </Card>
            )}

            <Card title="In the staff app" sub="How the Other Rosters tab works for staff." flush>
                <ul className="ro-features">
                    {APP_FEATURES.map(([icon, label, text]) => (
                        <li key={icon}>
                            <Icon name={icon} size={17} />
                            <span><strong>{label}.</strong> {text}</span>
                        </li>
                    ))}
                </ul>
            </Card>

            {!locked && <SaveBar dirty={dirty} saving={doc.saving} onSave={() => void save()} onDiscard={doc.discard} />}
        </div>
    );
}
