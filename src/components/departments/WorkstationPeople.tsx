'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { errorText, type Person } from '@/lib/roster-api';
import {
    allStaffPeople, appointSchedulers, formatDay, listMembers, loadPlaceSchedulers, makeManager, memberAsPerson,
    removeScheduler, setSchedulerEnd,
    type Member, type PlaceRef, type Scheduler,
} from '@/lib/workstation-schedulers';
import { Icon } from '@/components/scheduling/roster-ui';
import { AppointBox, AvatarStack, faceOf, PersonAvatar, SchedulerRow, type AppointRole } from '@/components/scheduling/scheduler-parts';
import '@/components/scheduling/roster.css';
import './workstation-people.css';

/**
 * The people of one unit or department, on its page in Departments: some of its team with their
 * photos, who schedules it, and adding a scheduler (anyone at the facility) or a manager (someone
 * who works there). Same look as Scheduling → Schedulers.
 */

/** How many of the team show before "Show all". */
const TEAM_PREVIEW = 8;

export default function WorkstationPeople({ unitId = '', departmentId = '', name, kind, hasRoster, managerWorkstationId, onNotify }: {
    unitId?: string;
    departmentId?: string;
    name: string;
    kind: 'unit' | 'department';
    /** False under Other Departments: no roster, so no one needs to schedule it. */
    hasRoster: boolean;
    /** The workstation a manager is set on: the unit, or a department that is itself a workstation. Left out: no manager option. */
    managerWorkstationId?: string;
    onNotify: (message: string) => void;
}) {
    const place = useMemo<PlaceRef>(() => ({ unit_id: unitId, department_id: unitId ? '' : departmentId, cubicle: '' }), [unitId, departmentId]);
    const where = kind === 'unit' ? 'workstation' : 'department';
    // Scheduling → Schedulers opens on this workstation, with a button back to this page.
    const schedulingHref = `/scheduling?${new URLSearchParams({ from: kind, id: unitId || departmentId, name })}#schedulers`;

    const [team, setTeam] = useState<Member[] | null>(null);
    const [teamError, setTeamError] = useState('');
    const [schedulers, setSchedulers] = useState<Scheduler[] | null>(null);
    const [schedError, setSchedError] = useState('');
    const [people, setPeople] = useState<Person[]>([]);
    const [showAll, setShowAll] = useState(false);
    const [busy, setBusy] = useState('');

    const loadSchedulers = useCallback(() => loadPlaceSchedulers(place).then(
        list => { setSchedulers(list); setSchedError(''); },
        err => { setSchedError(errorText(err)); },
    ), [place]);
    const loadTeam = useCallback(() => listMembers(place, { roster: hasRoster }).then(
        list => { setTeam(list); setTeamError(''); },
        err => { setTeamError(errorText(err)); },
    ), [place, hasRoster]);

    useEffect(() => {
        void loadSchedulers();
        void loadTeam();
        void allStaffPeople().then(setPeople, () => { /* the picker says no staff loaded */ });
    }, [loadSchedulers, loadTeam]);

    // A scheduler without a photo takes the one on the team list or their staff profile.
    const photoOf = useMemo(() => {
        const map = new Map<string, string>();
        for (const p of people) if (p.photo) map.set(p.id, p.photo);
        for (const m of team || []) if (m.photo_url) map.set(m.user_id, m.photo_url);
        return map;
    }, [people, team]);
    const all = useMemo(
        () => (schedulers || []).map(s => (s.photo_url || !photoOf.has(s.user_id) ? s : { ...s, photo_url: photoOf.get(s.user_id)! })),
        [schedulers, photoOf],
    );
    const own = all.filter(s => !s.cubicle);
    const rooms = useMemo(() => {
        const by = new Map<string, Scheduler[]>();
        for (const s of all) if (s.cubicle) by.set(s.cubicle, [...(by.get(s.cubicle) || []), s]);
        return [...by.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }));
    }, [all]);
    const schedulerKind = useMemo(() => new Map(own.map(s => [s.user_id, s.source])), [own]);

    // Schedulers first, then by name.
    const members = useMemo(() => {
        const rank = (m: Member) => (schedulerKind.get(m.user_id) === 'signup' ? 0 : schedulerKind.has(m.user_id) ? 1 : 2);
        return [...(team || [])].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
    }, [team, schedulerKind]);
    const shown = showAll ? members : members.slice(0, TEAM_PREVIEW);

    const nameOf = (id: string) => people.find(p => p.id === id)?.name || team?.find(m => m.user_id === id)?.name || 'Someone';

    const run = async (key: string, work: () => Promise<void>, done: string): Promise<boolean> => {
        setBusy(key);
        try {
            await work();
            await Promise.all([loadSchedulers(), loadTeam()]);
            onNotify(done);
            return true;
        } catch (err) {
            onNotify(errorText(err));
            return false;
        } finally {
            setBusy('');
        }
    };

    const appoint = (role: AppointRole, ids: string[], until: string | null) => {
        const names = ids.map(nameOf);
        if (role === 'manager') {
            return run('appoint', () => makeManager(managerWorkstationId || '', ids[0], names[0]), `${names[0]} is now the manager of ${name}`);
        }
        const who = names.length === 1 ? names[0] : `${names.length} people`;
        return run('appoint', () => appointSchedulers(place, ids, until, names[0]), `${who} can now schedule ${name}${until ? ` until ${formatDay(until)}` : ''}`);
    };

    const teamCount = team?.length ?? null;
    const loading = schedulers === null && !schedError;
    // Without a roster there is nothing to schedule: schedulers show only if some are set.
    const scheduling = hasRoster || own.length > 0 || rooms.length > 0;
    const canHaveManager = hasRoster && !!managerWorkstationId;

    return (
        <section className="sd-panel wp" aria-label={`People of ${name}`}>
            <header className="sd-panel__head">
                <span className="sd-panel__icon"><Icon name="groups" size={20} /></span>
                <div className="sd-panel__title">
                    <h3>People</h3>
                    <p>
                        {teamCount === null ? (teamError ? 'Staff unavailable' : 'Loading staff…') : teamCount === 1 ? '1 staff member' : `${teamCount} staff`}
                        {scheduling && (
                            <>
                                <span className="sd-sep">·</span>
                                {loading ? 'Loading schedulers…' : own.length === 0 ? 'No scheduler' : own.length === 1 ? '1 scheduler' : `${own.length} schedulers`}
                            </>
                        )}
                    </p>
                </div>
                <div className="sd-panel__status">
                    {members.length > 0 && <AvatarStack people={members.map(m => ({ id: m.user_id, name: m.name, photo: m.photo_url }))} size={30} max={4} />}
                    {scheduling && !loading && !schedError && (own.length > 0 ? (
                        <span className="sd-pill sd-pill--ok"><Icon name="check_circle" size={14} />Scheduler set</span>
                    ) : (
                        <span className="sd-pill sd-pill--warn"><Icon name="error_outline" size={14} />Needs a scheduler</span>
                    ))}
                </div>
            </header>

            <div className="sd-panel__body">
                {/* ── Team ── */}
                <div className="sd-block">
                    <div className="sd-block__head">
                        <h4>Team</h4>
                        {teamCount ? <span className="sd-count">{teamCount}</span> : null}
                        {members.length > TEAM_PREVIEW && (
                            <button type="button" className="ro-link sd-block__link" aria-expanded={showAll} onClick={() => setShowAll(v => !v)}>
                                {showAll ? 'Show fewer' : `Show all ${members.length}`}<Icon name={showAll ? 'expand_less' : 'expand_more'} size={15} />
                            </button>
                        )}
                    </div>
                    {team === null && !teamError ? (
                        <div className="wp-team" aria-busy="true" aria-label="Loading staff">
                            {[0, 1, 2, 3].map(i => <div key={i} className="wp-member wp-member--ghost"><span className="skeleton wp-ghost-avatar" /><span className="skeleton wp-ghost-line" /></div>)}
                        </div>
                    ) : team === null ? (
                        <div className="wp-quiet">
                            <Icon name="cloud_off" size={18} />
                            <span>{teamError}</span>
                            <button type="button" className="btn btn-ghost btn-xs" onClick={() => void loadTeam()}>Try again</button>
                        </div>
                    ) : members.length === 0 ? (
                        <div className="wp-quiet">
                            <Icon name="group_off" size={18} />
                            <span>No one works here yet. Staff join when they sign up, or when it’s set on their staff profile.</span>
                        </div>
                    ) : (
                        <ul className={`wp-team${showAll ? ' is-all' : ''}`}>
                            {shown.map(m => {
                                const role = schedulerKind.get(m.user_id);
                                return (
                                    <li key={m.user_id} className="wp-member" title={[m.name, m.job_title, m.cubicle].filter(Boolean).join(' · ')}>
                                        <span className="wp-member__face">
                                            <PersonAvatar id={m.user_id} name={m.name} photo={m.photo_url} size={36} />
                                            {role && (
                                                <span className={`wp-badge wp-badge--${role}`} title={role === 'signup' ? 'Manager' : 'Scheduler'}>
                                                    <Icon name={role === 'signup' ? 'verified_user' : 'event_available'} size={11} />
                                                </span>
                                            )}
                                        </span>
                                        <span className="wp-member__text">
                                            <span className="wp-member__name">{m.name}</span>
                                            <span className="wp-member__job">{m.job_title || (m.cubicle ? m.cubicle : 'Staff')}</span>
                                        </span>
                                    </li>
                                );
                            })}
                            {!showAll && members.length > shown.length && (
                                <li>
                                    <button type="button" className="wp-member wp-member--more" onClick={() => setShowAll(true)}>
                                        <span className="wp-more">+{members.length - shown.length}</span>
                                        <span className="wp-member__text"><span className="wp-member__name">more</span><span className="wp-member__job">Show everyone</span></span>
                                    </button>
                                </li>
                            )}
                        </ul>
                    )}
                </div>

                {/* ── Schedulers ── */}
                {!scheduling ? (
                    <div className="wp-quiet">
                        <Icon name="event_busy" size={18} />
                        <span>This {where} has no roster, so no one schedules it. Move it to Primary Work Stations to give it a roster and schedulers.</span>
                    </div>
                ) : (
                <div className="sd-block">
                    <div className="sd-block__head">
                        <h4>{canHaveManager ? 'Schedulers and manager' : 'Schedulers'}</h4>
                        {own.length > 0 && <span className="sd-count">{own.length}</span>}
                        <Link href={schedulingHref} className="ro-link sd-block__link">Open in Scheduling<Icon name="arrow_forward" size={14} /></Link>
                    </div>
                    {loading ? (
                        <div className="skeleton" style={{ height: 64, borderRadius: 10 }} aria-busy="true" aria-label="Loading schedulers" />
                    ) : schedError && schedulers === null ? (
                        <div className="wp-quiet">
                            <Icon name="cloud_off" size={18} />
                            <span>{schedError}</span>
                            <button type="button" className="btn btn-ghost btn-xs" onClick={() => void loadSchedulers()}>Try again</button>
                        </div>
                    ) : own.length === 0 ? (
                        <div className="sd-none">
                            <span className="sd-none__icon"><Icon name="person_off" size={20} /></span>
                            <div>
                                <div className="sd-none__title">No one schedules this {where}</div>
                                <div className="sd-none__text">Its roster can’t be built until someone does. {canHaveManager ? 'Add a scheduler or a manager below.' : 'Appoint a scheduler below.'}</div>
                            </div>
                        </div>
                    ) : (
                        <ul className="sd-people">
                            {own.map(s => (
                                <SchedulerRow
                                    key={s.user_id}
                                    s={s}
                                    where={where}
                                    busy={busy === s.user_id}
                                    onSetEnd={u => run(s.user_id, () => setSchedulerEnd(place, s.user_id, u), u ? `${s.name} schedules ${name} until ${formatDay(u)}` : `${s.name}’s appointment no longer ends`)}
                                    onRemove={() => run(s.user_id, () => removeScheduler(place, s.user_id), `${s.name} no longer schedules ${name}`)}
                                />
                            ))}
                        </ul>
                    )}

                    {rooms.length > 0 && (
                        <div className="wp-rooms">
                            <div className="wp-rooms__head">
                                <span>Rooms with their own scheduler</span>
                            </div>
                            {rooms.map(([room, list]) => (
                                <div key={room} className="wp-room">
                                    <Icon name="meeting_room" size={15} />
                                    <span className="wp-room__name">{room}</span>
                                    <span className="wp-room__who">{list.map(s => s.name).join(', ')}</span>
                                    <AvatarStack people={list.map(faceOf)} size={22} />
                                </div>
                            ))}
                        </div>
                    )}
                </div>
                )}

                {scheduling && !loading && !(schedError && schedulers === null) && (
                    <AppointBox
                        placeName={name}
                        where={where}
                        people={people}
                        taken={new Set(own.map(s => s.user_id))}
                        manager={canHaveManager ? {
                            current: own.find(s => s.source === 'signup')?.name || null,
                            loadTeam: () => (team ? Promise.resolve(team) : listMembers(place, { roster: hasRoster })).then(list => list.map(memberAsPerson)),
                        } : undefined}
                        busy={busy === 'appoint'}
                        onAppoint={appoint}
                    />
                )}
            </div>
        </section>
    );
}
