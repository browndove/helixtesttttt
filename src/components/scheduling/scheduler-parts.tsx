'use client';

import { useState } from 'react';
import DatePicker from '@/components/DatePicker';
import { errorText, initialsOf, type Person } from '@/lib/roster-api';
import { endLabel, formatDay, todayIso, type Scheduler } from '@/lib/workstation-schedulers';
import { Icon, PeoplePicker, Segmented } from './roster-ui';
import './schedulers.css';

/**
 * Pieces shared by Scheduling → Schedulers and the unit and department pages: avatars, one
 * scheduler's row, and the box that appoints a scheduler or makes someone the manager.
 *
 * Manager = schedule access on the workstation as their own workstation (source signup): one per
 * workstation, someone who works there. Scheduler = anyone at the facility, appointed for good
 * or until a day (source assigned).
 */

export type Where = 'room' | 'workstation' | 'department';
export type AppointRole = 'scheduler' | 'manager';

export const isTemporary = (s: Scheduler) => s.source === 'assigned' && !!s.until;

/* ── Avatars ──────────────────────────────────────────────────── */

const TONES = ['#1e3a5f', '#3a6b9f', '#3d7a6b', '#6b5b95', '#8a5a44', '#4a6fa5', '#5d6d7e'];
const toneOf = (key: string) => TONES[[...key].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % TONES.length];

/** Profile photo when there is one; initials on a colour of their own if not, or if the photo fails to load. */
export function PersonAvatar({ name, photo, id, size = 32, title }: { name: string; photo?: string; id: string; size?: number; title?: string }) {
    const [failed, setFailed] = useState(false);
    const style = { width: size, height: size, fontSize: Math.round(size * 0.36), background: toneOf(id || name) };
    if (photo && !failed) {
        // eslint-disable-next-line @next/next/no-img-element -- external S3 photo, no image optimisation set up for it
        return <img className="sd-avatar sd-avatar--photo" style={style} src={photo} alt="" title={title} loading="lazy" onError={() => setFailed(true)} />;
    }
    return <span className="sd-avatar" style={style} title={title} aria-hidden={title ? undefined : true}>{initialsOf(name)}</span>;
}

export type Face = { id: string; name: string; photo?: string };
export const faceOf = (s: Scheduler): Face => ({ id: s.user_id, name: s.name, photo: s.photo_url });

/** Overlapping avatars, then "+N" for the rest. `total` when the list given is only part of it. */
export function AvatarStack({ people, size = 24, max = 3, total }: { people: Face[]; size?: number; max?: number; total?: number }) {
    const shown = people.slice(0, max);
    const rest = (total ?? people.length) - shown.length;
    return (
        <span className="sd-stack" aria-label={people.map(p => p.name).join(', ')}>
            {shown.map(p => <PersonAvatar key={p.id} id={p.id} name={p.name} photo={p.photo} size={size} title={p.name} />)}
            {rest > 0 && (
                <span className="sd-avatar sd-avatar--more" style={{ width: size, height: size, fontSize: Math.round(size * 0.38) }}>+{rest}</span>
            )}
        </span>
    );
}

/** A ring filled to a percentage, with the number inside. */
export function ProgressRing({ pct, color }: { pct: number; color?: string }) {
    const r = 26;
    const c = 2 * Math.PI * r;
    const shown = Math.max(0, Math.min(100, pct));
    return (
        <svg className="sd-ring" viewBox="0 0 64 64" width="64" height="64" aria-hidden>
            <circle className="sd-ring__track" cx="32" cy="32" r={r} />
            <circle className="sd-ring__fill" cx="32" cy="32" r={r} strokeDasharray={`${(c * shown) / 100} ${c}`} transform="rotate(-90 32 32)" style={color ? { stroke: color } : undefined} />
            <text x="32" y="36.5" textAnchor="middle" className="sd-ring__text">{pct}%</text>
        </svg>
    );
}

/* ── One scheduler ────────────────────────────────────────────── */

export function SchedulerRow({ s, where, readOnly, busy, onSetEnd, onRemove }: {
    s: Scheduler;
    where: Where;
    readOnly?: boolean;
    busy: boolean;
    onSetEnd: (until: string | null) => Promise<boolean>;
    onRemove: () => Promise<boolean>;
}) {
    const [mode, setMode] = useState<'view' | 'end' | 'remove'>('view');
    const [endKind, setEndKind] = useState<'none' | 'until'>(s.until ? 'until' : 'none');
    const [until, setUntil] = useState(s.until);
    const end = s.until ? endLabel(s.until) : null;

    return (
        <li className={`sd-person${mode !== 'view' ? ' is-open' : ''}`}>
            <div className="sd-person__main">
                <PersonAvatar id={s.user_id} name={s.name} photo={s.photo_url} size={38} />
                <div className="sd-person__text">
                    <div className="sd-person__name">{s.name}</div>
                    {s.job_title && <div className="sd-person__job">{s.job_title}</div>}
                    <div className="sd-person__meta">
                        {s.source === 'signup' ? (
                            <span className="sd-tag sd-tag--own" title="They work here and have schedule access on it as their own workstation.">
                                <Icon name="verified_user" size={13} />Manager
                            </span>
                        ) : (
                            <span className="sd-tag sd-tag--assigned" title="The manager or a facility admin appointed them to schedule it.">
                                <Icon name="how_to_reg" size={13} />Scheduler
                            </span>
                        )}
                        {s.source === 'assigned' && (s.assigned_by_name || s.assigned_at) && (
                            <span className="sd-meta">
                                {s.assigned_by_name ? `by ${s.assigned_by_name}` : ''}
                                {s.assigned_by_name && s.assigned_at ? ' · ' : ''}
                                {s.assigned_at ? formatDay(s.assigned_at) : ''}
                            </span>
                        )}
                        {end ? (
                            <span className={`sd-tag${end.soon ? ' sd-tag--soon' : ' sd-tag--temp'}`}><Icon name="event" size={13} />{end.text}</span>
                        ) : s.source === 'assigned' ? (
                            <span className="sd-tag sd-tag--plain"><Icon name="all_inclusive" size={13} />No end date</span>
                        ) : null}
                    </div>
                </div>
                {!readOnly && mode === 'view' && (
                    <div className="sd-person__actions">
                        {s.source === 'assigned' && (
                            <button type="button" className="btn btn-ghost btn-xs" disabled={busy} onClick={() => { setEndKind(s.until ? 'until' : 'none'); setUntil(s.until); setMode('end'); }}>
                                <Icon name="edit_calendar" size={15} />End date
                            </button>
                        )}
                        <button type="button" className="btn btn-ghost btn-xs ro-icon-btn sd-remove" aria-label={`Remove ${s.name}`} title="Remove" disabled={busy} onClick={() => setMode('remove')}>
                            <Icon name="person_remove" size={17} />
                        </button>
                    </div>
                )}
            </div>

            {mode === 'end' && (
                <div className="sd-inline">
                    <div className="sd-inline__row">
                        <Segmented
                            label={`How long ${s.name} schedules this ${where}`}
                            value={endKind}
                            onChange={setEndKind}
                            options={[{ value: 'none', label: 'No end date' }, { value: 'until', label: 'Until a day' }]}
                        />
                        {endKind === 'until' && (
                            <div className="sd-date"><DatePicker value={until} onChange={setUntil} minDate={todayIso()} placeholder="Last day" /></div>
                        )}
                    </div>
                    <p className="sd-inline__hint">
                        {endKind === 'until'
                            ? until ? `Their access ends by itself after ${formatDay(until)}.` : 'Pick their last day.'
                            : 'They schedule it until someone takes it away.'}
                    </p>
                    <div className="sd-inline__foot">
                        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setMode('view')}>Cancel</button>
                        <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={busy || (endKind === 'until' && !until)}
                            onClick={async () => { if (await onSetEnd(endKind === 'until' ? until : null)) setMode('view'); }}
                        >
                            {busy ? 'Saving…' : 'Save'}
                        </button>
                    </div>
                </div>
            )}

            {mode === 'remove' && (
                <div className="sd-inline sd-inline--danger">
                    <p className="sd-inline__text">
                        {s.source === 'signup'
                            ? <>Remove <strong>{s.name}</strong> as manager? They keep working here but lose schedule access on this {where}.</>
                            : <>Remove <strong>{s.name}</strong> as a scheduler of this {where}? They can no longer build or change its roster.</>}
                    </p>
                    <div className="sd-inline__foot">
                        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setMode('view')}>Cancel</button>
                        <button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={async () => { if (!(await onRemove())) setMode('view'); }}>
                            {busy ? 'Removing…' : 'Remove'}
                        </button>
                    </div>
                </div>
            )}
        </li>
    );
}

/* ── Appoint a scheduler, or make someone the manager ─────────── */

export type ManagerChoice = {
    /** The current manager's name; a workstation has one. */
    current: string | null;
    /** The people who work here: only they can be its manager. */
    loadTeam: () => Promise<Person[]>;
};

export function AppointBox({ placeName, where, people, taken, manager, busy, onAppoint }: {
    placeName: string;
    where: Where;
    /** Everyone at the facility. */
    people: Person[];
    /** Ids of the people who already schedule this place. */
    taken: Set<string>;
    /** Left out where a manager can't be set (a room, or a department that isn't a workstation). */
    manager?: ManagerChoice;
    busy: boolean;
    onAppoint: (role: AppointRole, ids: string[], until: string | null) => Promise<boolean>;
}) {
    const [role, setRole] = useState<AppointRole>('scheduler');
    const [chosen, setChosen] = useState<string[]>([]);
    const [endKind, setEndKind] = useState<'none' | 'until'>('none');
    const [until, setUntil] = useState('');
    const [team, setTeam] = useState<Person[] | null>(null);
    const [teamError, setTeamError] = useState('');

    const asManager = role === 'manager' && !!manager;
    const pickRole = (next: AppointRole) => {
        setRole(next);
        setChosen([]);
        if (next === 'manager' && manager && team === null) {
            setTeamError('');
            manager.loadTeam().then(setTeam, err => setTeamError(errorText(err)));
        }
    };

    const source = asManager ? team || [] : people;
    // Someone already appointed as a scheduler can still be made the manager.
    const pickable = asManager ? source : source.filter(p => !taken.has(p.id));
    const nameOf = (id: string) => source.find(p => p.id === id)?.name || people.find(p => p.id === id)?.name || 'Someone';
    const names = chosen.map(nameOf);
    const who = names.length === 1 ? names[0] : names.length === 2 ? `${names[0]} and ${names[1]}` : `${names[0]} and ${names.length - 1} others`;
    const blocked = asManager && !!manager?.current;

    const summary = blocked ? '' : chosen.length === 0
        ? asManager ? 'Pick someone who works here.' : 'Pick one or more people.'
        : asManager
            ? `${who} will manage this ${where}: they schedule it as their own, and can appoint schedulers.`
            : `${who} will be able to build and change this ${where}’s roster${endKind === 'until' ? (until ? `, until ${formatDay(until)}` : '') : ', with no end date'}.`;

    const submit = async () => {
        const ok = await onAppoint(asManager ? 'manager' : 'scheduler', chosen, !asManager && endKind === 'until' ? until : null);
        if (ok) { setChosen([]); setEndKind('none'); setUntil(''); }
    };

    return (
        <div className="sd-appoint">
            <div className="sd-appoint__head">
                <span className="ro-card-icon"><Icon name="person_add" size={16} /></span>
                <div>
                    <h4>{manager ? 'Add a scheduler or manager' : 'Appoint schedulers'}</h4>
                    <p>They can build and change this {where}’s roster.</p>
                </div>
            </div>

            {manager && (
                <div className="sd-roles" role="radiogroup" aria-label="Add as">
                    <button type="button" role="radio" aria-checked={!asManager} className={`sd-role${!asManager ? ' is-on' : ''}`} disabled={busy} onClick={() => pickRole('scheduler')}>
                        <span className="sd-role__icon"><Icon name="how_to_reg" size={17} /></span>
                        <span className="sd-role__text">
                            <strong>Scheduler</strong>
                            <span>Anyone at the facility, for good or until a day.</span>
                        </span>
                    </button>
                    <button type="button" role="radio" aria-checked={asManager} className={`sd-role${asManager ? ' is-on' : ''}`} disabled={busy} onClick={() => pickRole('manager')}>
                        <span className="sd-role__icon"><Icon name="verified_user" size={17} /></span>
                        <span className="sd-role__text">
                            <strong>Manager</strong>
                            <span>Someone who works here. One per {where}.</span>
                        </span>
                    </button>
                </div>
            )}

            {blocked ? (
                <p className="sd-appoint__note">
                    <Icon name="info" size={15} />
                    <span><strong>{manager?.current}</strong> is the manager. A {where} has one: remove them above to choose someone else.</span>
                </p>
            ) : asManager && teamError ? (
                <p className="sd-appoint__note sd-appoint__note--warn"><Icon name="cloud_off" size={15} /><span>{teamError}</span></p>
            ) : asManager && team && team.length === 0 ? (
                <p className="sd-appoint__note">
                    <Icon name="info" size={15} />
                    <span>No one works at this {where} yet. Only its own staff can be its manager; add a scheduler instead.</span>
                </p>
            ) : (
                <PeoplePicker
                    key={role}
                    label={`People to add for ${placeName}`}
                    people={pickable}
                    value={chosen}
                    onChange={setChosen}
                    multiple={!asManager}
                    placeholder={asManager ? (team ? 'Search this team…' : 'Loading the team…') : 'Search staff by name or job title…'}
                    disabled={busy || (asManager && !team)}
                />
            )}

            {!asManager && (
                <div className="sd-appoint__row">
                    <span className="sd-appoint__label">How long</span>
                    <Segmented
                        label="How long they schedule it"
                        value={endKind}
                        onChange={setEndKind}
                        options={[{ value: 'none', label: 'No end date' }, { value: 'until', label: 'Until a day' }]}
                    />
                    {endKind === 'until' && (
                        <div className="sd-date"><DatePicker value={until} onChange={setUntil} minDate={todayIso()} placeholder="Last day" /></div>
                    )}
                </div>
            )}

            {!blocked && (
                <div className="sd-appoint__foot">
                    <p className="sd-appoint__summary">{summary}</p>
                    <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={chosen.length === 0 || busy || (!asManager && endKind === 'until' && !until)}
                        onClick={() => void submit()}
                    >
                        <Icon name={asManager ? 'verified_user' : 'how_to_reg'} size={16} />
                        {busy ? 'Saving…' : asManager ? 'Make manager' : chosen.length > 1 ? `Appoint ${chosen.length}` : 'Appoint'}
                    </button>
                </div>
            )}
        </div>
    );
}
