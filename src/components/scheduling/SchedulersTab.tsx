'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { errorText, type Person } from '@/lib/roster-api';
import {
    appointSchedulers, endLabel, formatDay, listMembers, listWorkstations, makeManager, memberAsPerson, removeScheduler, setSchedulerEnd,
    type Scheduler, type Workstation,
} from '@/lib/workstation-schedulers';
import { Empty, Icon, Loading, Segmented, type Notify } from './roster-ui';
import { AppointBox, AvatarStack, faceOf, isTemporary, ProgressRing, SchedulerRow, type AppointRole } from './scheduler-parts';
import './schedulers.css';

/**
 * Who schedules each workstation, and appointing schedulers for any of them (facility admins).
 * A workstation and each of its rooms are separate rosters with their own schedulers; a room
 * also lists the people who schedule its whole workstation. Being a facility admin does not
 * make the admin a scheduler.
 */

type Filter = 'all' | 'none' | 'temporary';

/** The unit or department page that linked here (/scheduling?from=unit&id=…&name=…#schedulers). */
type CameFrom = { kind: 'unit' | 'department'; id: string; name: string };
function readCameFrom(): CameFrom | null {
    if (typeof window === 'undefined') return null;
    const query = new URLSearchParams(window.location.search);
    const kind = query.get('from');
    const id = query.get('id') || '';
    return id && (kind === 'unit' || kind === 'department') ? { kind, id, name: query.get('name') || '' } : null;
}
type Group = { id: string; name: string; head: Workstation | null; rooms: Workstation[] };

const FILTERS: Array<{ value: Filter; label: string }> = [
    { value: 'all', label: 'All' },
    { value: 'none', label: 'No scheduler' },
    { value: 'temporary', label: 'Temporary' },
];

const KIND_ICON: Record<Workstation['kind'], string> = { ward: 'local_hospital', department: 'domain', cubicle: 'meeting_room' };

const roomName = (ws: Workstation) => ws.cubicle || ws.name;

function groupsOf(places: Workstation[]): Group[] {
    const map = new Map<string, Group>();
    for (const ws of places) {
        const g = map.get(ws.group_id) || { id: ws.group_id, name: ws.group_name || ws.name, head: null, rooms: [] };
        if (ws.kind === 'cubicle') g.rooms.push(ws);
        else g.head = ws;
        map.set(ws.group_id, g);
    }
    for (const g of map.values()) g.rooms.sort((a, b) => roomName(a).localeCompare(roomName(b), undefined, { numeric: true }));
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/* ── Summary ──────────────────────────────────────────────────── */

type Stats = {
    total: number;
    covered: number;
    uncovered: string[];
    people: number;
    own: number;
    appointed: number;
    temporary: number;
    soon: number;
    next: Scheduler | null;
};

function statsOf(places: Workstation[]): Stats {
    const mine = places.flatMap(p => p.schedulers.filter(s => s.cubicle === p.cubicle));
    const temp = mine.filter(isTemporary).sort((a, b) => a.until.localeCompare(b.until));
    const uncovered = places.filter(p => p.schedulers.length === 0);
    return {
        total: places.length,
        covered: places.length - uncovered.length,
        uncovered: uncovered.map(p => p.name),
        people: new Set(mine.map(s => s.user_id)).size,
        own: mine.filter(s => s.source === 'signup').length,
        appointed: mine.filter(s => s.source === 'assigned').length,
        temporary: temp.length,
        soon: temp.filter(s => endLabel(s.until).soon).length,
        next: temp[0] || null,
    };
}

function Kpis({ stats, filter, onFilter }: { stats: Stats; filter: Filter; onFilter: (f: Filter) => void }) {
    const pct = stats.total ? Math.round((stats.covered / stats.total) * 100) : 0;
    const split = stats.own + stats.appointed;
    const toggle = (f: Filter) => onFilter(filter === f ? 'all' : f);
    const names = stats.uncovered.slice(0, 2).join(', ') + (stats.uncovered.length > 2 ? ` +${stats.uncovered.length - 2} more` : '');
    return (
        <section className="sd-kpis" aria-label="Scheduler summary">
            <div className="sd-kpis__row">
                <button type="button" className="sd-kpi sd-kpi--hero" onClick={() => onFilter('all')} title="Show all workstations">
                    <ProgressRing pct={pct} color={pct === 100 ? 'var(--success)' : undefined} />
                    <span className="sd-kpi__body">
                        <span className="sd-kpi__label">Scheduler coverage</span>
                        <span className="sd-kpi__value">{stats.covered}<small> of {stats.total}</small></span>
                        <span className="sd-kpi__note">
                            {stats.covered === stats.total ? 'Every workstation and room has a scheduler' : 'workstations and rooms have a scheduler'}
                        </span>
                    </span>
                </button>

                <button type="button" className={`sd-kpi${stats.uncovered.length ? ' sd-kpi--warn' : ' sd-kpi--ok'}${filter === 'none' ? ' is-on' : ''}`} onClick={() => toggle('none')} disabled={!stats.uncovered.length}>
                    <span className="sd-kpi__label"><Icon name={stats.uncovered.length ? 'person_off' : 'task_alt'} size={14} />Needs a scheduler</span>
                    <span className="sd-kpi__value">{stats.uncovered.length}</span>
                    <span className="sd-kpi__note" title={stats.uncovered.join(', ')}>{stats.uncovered.length ? names : 'None: all covered'}</span>
                    {stats.uncovered.length > 0 && <span className="sd-kpi__cta">{filter === 'none' ? 'Showing them' : 'Show them'}<Icon name="arrow_forward" size={13} /></span>}
                </button>

                <div className="sd-kpi sd-kpi--static">
                    <span className="sd-kpi__label"><Icon name="groups" size={14} />Schedulers</span>
                    <span className="sd-kpi__value">{stats.people}<small> {stats.people === 1 ? 'person' : 'people'}</small></span>
                    {split > 0 ? (
                        <>
                            <span className="sd-split" aria-hidden>
                                <span className="sd-split__own" style={{ width: `${(stats.own / split) * 100}%` }} />
                                <span className="sd-split__assigned" style={{ width: `${(stats.appointed / split) * 100}%` }} />
                            </span>
                            <span className="sd-kpi__legend">
                                <span><i className="sd-key sd-key--own" />{stats.own} {stats.own === 1 ? 'manager' : 'managers'}</span>
                                <span><i className="sd-key sd-key--assigned" />{stats.appointed} appointed</span>
                            </span>
                        </>
                    ) : <span className="sd-kpi__note">No one yet</span>}
                </div>

                <button type="button" className={`sd-kpi sd-kpi--info${filter === 'temporary' ? ' is-on' : ''}`} onClick={() => toggle('temporary')} disabled={!stats.temporary}>
                    <span className="sd-kpi__label"><Icon name="event" size={14} />Temporary</span>
                    <span className="sd-kpi__value">
                        {stats.temporary}
                        {stats.soon > 0 && <span className="sd-kpi__badge">{stats.soon} ending this week</span>}
                    </span>
                    <span className="sd-kpi__note">
                        {stats.next ? `Next to end: ${stats.next.name}, ${formatDay(stats.next.until)}` : 'Every appointment has no end date'}
                    </span>
                </button>
            </div>
            <p className="sd-kpis__foot">
                <Icon name="info" size={14} />
                Schedulers build and change a workstation’s roster. Being a facility admin doesn’t make you one, so appoint someone for every workstation.
            </p>
        </section>
    );
}

/* ── Workstation list ─────────────────────────────────────────── */

function PlaceRow({ ws, selected, dim, nested, rooms = 0, within, onSelect }: {
    ws: Workstation;
    selected: boolean;
    dim?: boolean;
    nested?: boolean;
    /** How many rooms the workstation has (shown after its scheduler). */
    rooms?: number;
    /** The selected room is inside this workstation, folded away. */
    within?: boolean;
    onSelect: () => void;
}) {
    const count = ws.schedulers.length;
    const ending = ws.schedulers.some(s => isTemporary(s) && endLabel(s.until).soon);
    return (
        <button
            type="button"
            className={`sd-place${selected ? ' is-on' : ''}${dim ? ' is-dim' : ''}${nested ? ' sd-place--room' : ''}${within ? ' is-within' : ''}`}
            aria-current={selected ? 'true' : undefined}
            onClick={onSelect}
        >
            <span className="sd-place__icon"><Icon name={KIND_ICON[ws.kind]} size={nested ? 15 : 17} /></span>
            <span className="sd-place__text">
                <span className="sd-place__name">{nested ? roomName(ws) : ws.name}</span>
                <span className="sd-place__sub">
                    {count === 0 ? 'No scheduler' : count === 1 ? ws.schedulers[0].name : `${count} schedulers`}
                    {rooms > 0 && ` · ${rooms} ${rooms === 1 ? 'room' : 'rooms'}`}
                </span>
            </span>
            {count === 0 ? (
                <span className="sd-flag sd-flag--warn"><Icon name="error_outline" size={14} />None</span>
            ) : (
                <span className="sd-place__right">
                    {ending && <span className="sd-dot" title="An appointment ends within a week" />}
                    <AvatarStack people={ws.schedulers.map(faceOf)} />
                </span>
            )}
        </button>
    );
}

/* ── The selected workstation ─────────────────────────────────── */

function WorkstationPanel({ ws, parent, people, onChanged, onNotify, onOpen }: {
    ws: Workstation;
    parent: Workstation | null;
    people: Person[];
    onChanged: () => Promise<void>;
    onNotify: Notify;
    onOpen: (key: string) => void;
}) {
    const [busy, setBusy] = useState('');

    const own = ws.schedulers.filter(s => s.cubicle === ws.cubicle);
    const through = ws.cubicle ? ws.schedulers.filter(s => !s.cubicle) : [];
    const nameOf = (id: string) => people.find(p => p.id === id)?.name || 'Someone';
    const where = ws.kind === 'cubicle' ? 'room' : 'workstation';

    const run = async (key: string, work: () => Promise<void>, done: string): Promise<boolean> => {
        setBusy(key);
        try {
            await work();
            await onChanged();
            onNotify(done, 'success');
            return true;
        } catch (err) {
            onNotify(errorText(err), 'error');
            return false;
        } finally {
            setBusy('');
        }
    };

    const appoint = (role: AppointRole, ids: string[], until: string | null) => {
        const names = ids.map(nameOf);
        if (role === 'manager') {
            return run('appoint', () => makeManager(ws.unit_id, ids[0], names[0]), `${names[0]} is now the manager of ${ws.name}.`);
        }
        const who = names.length === 1 ? names[0] : `${names.length} people`;
        return run(
            'appoint',
            () => appointSchedulers(ws, ids, until, names[0]),
            `${who} can now schedule ${ws.name}${until ? ` until ${formatDay(until)}` : ''}.`,
        );
    };

    return (
        <section className="sd-panel" aria-label={`Schedulers of ${ws.name}`}>
            <header className="sd-panel__head">
                <span className="sd-panel__icon"><Icon name={KIND_ICON[ws.kind]} size={20} /></span>
                <div className="sd-panel__title">
                    <h3>{ws.name}</h3>
                    <p>
                        {ws.kind === 'cubicle' ? `Room in ${ws.group_name}` : ws.kind === 'department' ? 'Department workstation' : 'Whole workstation'}
                        <span className="sd-sep">·</span>
                        {ws.schedulers.length === 0 ? 'No scheduler' : ws.schedulers.length === 1 ? '1 scheduler' : `${ws.schedulers.length} schedulers`}
                    </p>
                </div>
                <div className="sd-panel__status">
                    {ws.schedulers.length > 0 && <AvatarStack people={ws.schedulers.map(faceOf)} size={30} />}
                    {own.length > 0 ? (
                        <span className="sd-pill sd-pill--ok"><Icon name="check_circle" size={14} />Covered</span>
                    ) : through.length > 0 ? (
                        <span className="sd-pill sd-pill--info"><Icon name="subdirectory_arrow_right" size={14} />Covered by {ws.group_name}</span>
                    ) : (
                        <span className="sd-pill sd-pill--warn"><Icon name="error_outline" size={14} />Needs a scheduler</span>
                    )}
                </div>
            </header>

            <div className="sd-panel__body">
                <div className="sd-block">
                    <div className="sd-block__head">
                        <h4>{ws.kind === 'cubicle' ? 'Schedule this room' : 'Schedulers'}</h4>
                        {own.length > 0 && <span className="sd-count">{own.length}</span>}
                    </div>
                    {own.length === 0 ? (
                        <div className={`sd-none${through.length ? ' sd-none--covered' : ''}`}>
                            <span className="sd-none__icon"><Icon name={through.length ? 'subdirectory_arrow_right' : 'person_off'} size={20} /></span>
                            <div>
                                <div className="sd-none__title">
                                    {through.length ? `No one is appointed for this room alone` : `No one schedules this ${where}`}
                                </div>
                                <div className="sd-none__text">
                                    {through.length
                                        ? `The people who schedule all of ${ws.group_name} cover it. Appoint someone below to give the room its own scheduler.`
                                        : 'Its roster can’t be built until someone schedules it. Appoint someone below.'}
                                </div>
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
                                    onSetEnd={u => run(s.user_id, () => setSchedulerEnd(ws, s.user_id, u), u ? `${s.name} schedules ${ws.name} until ${formatDay(u)}.` : `${s.name}’s appointment no longer ends.`)}
                                    onRemove={() => run(s.user_id, () => removeScheduler(ws, s.user_id), `${s.name} no longer schedules ${ws.name}.`)}
                                />
                            ))}
                        </ul>
                    )}
                </div>

                {through.length > 0 && (
                    <div className="sd-block">
                        <div className="sd-block__head">
                            <h4>Through all of {ws.group_name}</h4>
                            <span className="sd-count">{through.length}</span>
                            {parent && (
                                <button type="button" className="ro-link sd-block__link" onClick={() => onOpen(parent.key)}>
                                    Manage on {parent.name}<Icon name="arrow_forward" size={14} />
                                </button>
                            )}
                        </div>
                        <ul className="sd-people sd-people--muted">
                            {through.map(s => (
                                <SchedulerRow key={s.user_id} s={s} where={where} readOnly busy={false} onSetEnd={async () => false} onRemove={async () => false} />
                            ))}
                        </ul>
                    </div>
                )}

                <AppointBox
                    placeName={ws.name}
                    where={where}
                    people={people}
                    taken={new Set(own.map(s => s.user_id))}
                    // A whole unit can have a manager: someone who works there.
                    manager={ws.unit_id && !ws.cubicle ? {
                        current: own.find(s => s.source === 'signup')?.name || null,
                        loadTeam: () => listMembers(ws).then(list => list.map(memberAsPerson)),
                    } : undefined}
                    busy={busy === 'appoint'}
                    onAppoint={appoint}
                />
            </div>
        </section>
    );
}

/* ── The tab ──────────────────────────────────────────────────── */

export default function SchedulersTab({ people, onNotify }: { people: Person[]; onNotify: Notify }) {
    const [places, setPlaces] = useState<Workstation[] | null>(null);
    const [error, setError] = useState('');
    // Opened from a unit's or department's page: start on that workstation, and offer the way back.
    const [cameFrom] = useState(readCameFrom);
    const [selected, setSelected] = useState(() => (cameFrom ? `${cameFrom.kind === 'unit' ? cameFrom.id : `d:${cameFrom.id}`}|` : ''));
    const [query, setQuery] = useState('');
    const [filter, setFilter] = useState<Filter>('all');
    /** Workstations whose rooms were opened or folded by hand. The rest are folded, except the one holding the selected room. */
    const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});

    /** False on a server that doesn't report schedulers yet: everything would wrongly read as "no scheduler". */
    const [reported, setReported] = useState(true);
    const load = useCallback(() => listWorkstations().then(
        list => { setPlaces(list.places); setReported(list.reported); setError(''); },
        err => { setError(errorText(err)); },
    ), []);
    useEffect(() => { void load(); }, [load]);

    // A scheduler without a photo on the place takes the one on their staff profile, or from another place.
    const withPhotos = useMemo(() => {
        if (!places) return null;
        const photoOf = new Map(people.filter(p => p.photo).map(p => [p.id, p.photo as string]));
        for (const p of places) for (const s of p.schedulers) if (s.photo_url && !photoOf.has(s.user_id)) photoOf.set(s.user_id, s.photo_url);
        return places.map(p => ({
            ...p,
            schedulers: p.schedulers.map(s => (s.photo_url || !photoOf.has(s.user_id) ? s : { ...s, photo_url: photoOf.get(s.user_id)! })),
        }));
    }, [places, people]);

    const groups = useMemo(() => groupsOf(withPhotos || []), [withPhotos]);
    const byKey = useMemo(() => new Map((withPhotos || []).map(p => [p.key, p])), [withPhotos]);

    // Until one is picked: the first workstation that needs a scheduler, else the first one.
    const fallback = useMemo(() => (withPhotos || []).find(p => p.schedulers.length === 0) || groups[0]?.head || withPhotos?.[0] || null, [withPhotos, groups]);

    const stats = useMemo(() => statsOf(withPhotos || []), [withPhotos]);

    const matches = useCallback((ws: Workstation) => {
        const s = query.trim().toLowerCase();
        if (s && !ws.name.toLowerCase().includes(s) && !ws.schedulers.some(p => p.name.toLowerCase().includes(s))) return false;
        if (filter === 'none') return ws.schedulers.length === 0;
        if (filter === 'temporary') return ws.schedulers.some(isTemporary);
        return true;
    }, [query, filter]);

    if (!places && !error) return <div className="ro-page sd-page"><Loading /></div>;
    if (!places) {
        return (
            <div className="ro-page sd-page">
                <section className="settings-section">
                    <Empty
                        icon="cloud_off"
                        title="Couldn’t load workstations"
                        text={error}
                        action={<button type="button" className="btn btn-secondary btn-sm" onClick={() => void load()}><Icon name="refresh" size={15} />Try again</button>}
                    />
                </section>
            </div>
        );
    }

    if (!reported) {
        return (
            <div className="ro-page sd-page">
                <section className="settings-section">
                    <Empty icon="update" title="Schedulers aren’t available on this server yet" text="This Helix server doesn’t report who schedules each workstation yet. They’ll show here once it’s updated; nothing is wrong with your workstations." />
                </section>
            </div>
        );
    }

    if (places.length === 0) {
        return (
            <div className="ro-page sd-page">
                <section className="settings-section">
                    <Empty icon="domain_disabled" title="No workstations yet" text="Workstations are set up in Departments. Once there are some, you can choose who schedules each one here." />
                </section>
            </div>
        );
    }

    const current = byKey.get(selected) || fallback;
    const parentOf = (ws: Workstation) => (ws.kind === 'cubicle' ? groups.find(g => g.id === ws.group_id)?.head || null : null);
    const visible = groups
        .map(g => ({ ...g, rooms: g.rooms.filter(matches), roomTotal: g.rooms.length, headMatches: !!g.head && matches(g.head) }))
        .filter(g => g.headMatches || g.rooms.length > 0);

    // A search or filter shows its matching rooms, so everything is open while one is on.
    const narrowing = query.trim() !== '' || filter !== 'all';
    const holdsSelection = (g: Group) => g.rooms.some(r => r.key === current?.key);
    const isOpen = (g: Group) => narrowing || (openGroups[g.id] ?? holdsSelection(g));
    const foldable = groups.filter(g => g.rooms.length > 0);
    const allOpen = foldable.length > 0 && foldable.every(isOpen);
    const roomCount = groups.reduce((n, g) => n + g.rooms.length, 0);

    return (
        <div className="ro-page sd-page">
            {cameFrom && (
                <Link href={`/departments?${cameFrom.kind}=${encodeURIComponent(cameFrom.id)}`} className="sd-back">
                    <Icon name="arrow_back" size={18} />
                    Back to {cameFrom.name || (cameFrom.kind === 'unit' ? 'the unit' : 'the department')}
                </Link>
            )}
            <Kpis stats={stats} filter={filter} onFilter={setFilter} />

            <div className="sd-layout">
                <aside className="sd-list" aria-label="Workstations">
                    <div className="sd-list__tools">
                        <div className="sd-search">
                            <Icon name="search" size={16} />
                            <input className="input" type="search" placeholder="Search workstations or people" aria-label="Search workstations or people" value={query} onChange={e => setQuery(e.target.value)} />
                        </div>
                        <Segmented label="Show" value={filter} onChange={setFilter} options={FILTERS} />
                    </div>
                    {(foldable.length > 0 || narrowing) && (
                        <div className="sd-list__bar">
                            <span>
                                {narrowing
                                    ? 'Showing matches'
                                    : `${groups.length} ${groups.length === 1 ? 'workstation' : 'workstations'} · ${roomCount} ${roomCount === 1 ? 'room' : 'rooms'}`}
                            </span>
                            {foldable.length > 0 && !narrowing && (
                                <button type="button" className="sd-list__fold" onClick={() => setOpenGroups(Object.fromEntries(foldable.map(g => [g.id, !allOpen])))}>
                                    <Icon name={allOpen ? 'unfold_less' : 'unfold_more'} size={15} />
                                    {allOpen ? 'Collapse all' : 'Expand all'}
                                </button>
                            )}
                        </div>
                    )}
                    <div className="sd-list__scroll">
                        {visible.length === 0 ? (
                            <div className="sd-list__empty">
                                <Icon name="search_off" size={22} />
                                <span>{filter === 'none' && !query ? 'Every workstation has a scheduler.' : 'Nothing matches.'}</span>
                            </div>
                        ) : visible.map(g => {
                            const hasRooms = g.rooms.length > 0;
                            const open = hasRooms && isOpen(g);
                            return (
                            <div key={g.id} className={`sd-group${open ? ' is-open' : ''}`}>
                                <div className="sd-group__head">
                                    {hasRooms ? (
                                        <button
                                            type="button"
                                            className="sd-twist"
                                            aria-expanded={open}
                                            aria-label={`${open ? 'Hide' : 'Show'} the rooms of ${g.name}`}
                                            title={narrowing ? 'Rooms that match are shown' : open ? 'Hide rooms' : 'Show rooms'}
                                            disabled={narrowing}
                                            onClick={() => setOpenGroups(prev => ({ ...prev, [g.id]: !open }))}
                                        >
                                            <Icon name="chevron_right" size={18} />
                                        </button>
                                    ) : (
                                        <span className="sd-twist sd-twist--none" aria-hidden />
                                    )}
                                    {g.head ? (
                                        <PlaceRow
                                            ws={g.head}
                                            selected={current?.key === g.head.key}
                                            dim={!g.headMatches}
                                            rooms={g.roomTotal}
                                            within={!open && holdsSelection(g)}
                                            onSelect={() => setSelected(g.head!.key)}
                                        />
                                    ) : (
                                        <div className="sd-group__label">{g.name}</div>
                                    )}
                                </div>
                                {open && (
                                    <div className="sd-group__rooms">
                                        {g.rooms.map(r => <PlaceRow key={r.key} ws={r} nested selected={current?.key === r.key} onSelect={() => setSelected(r.key)} />)}
                                    </div>
                                )}
                            </div>
                            );
                        })}
                    </div>
                </aside>

                {current ? (
                    <WorkstationPanel key={current.key} ws={current} parent={parentOf(current)} people={people} onChanged={load} onNotify={onNotify} onOpen={setSelected} />
                ) : (
                    <section className="sd-panel sd-panel--empty">
                        <Empty icon="touch_app" title="Choose a workstation" text="See who schedules it and appoint someone." />
                    </section>
                )}
            </div>
        </div>
    );
}
