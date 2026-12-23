'use client';

import Link from 'next/link';
import { unitCapacityLabel, unitIsUnmapped, type CareUnit } from '@/lib/care-units';
import { Icon } from '@/components/scheduling/roster-ui';
import { ProgressRing } from '@/components/scheduling/scheduler-parts';
import './workstation-people.css';

/**
 * A unit's beds on its page in Departments: occupancy at a glance, then each room with one
 * mark per bed. Read-only; beds and rooms are changed in Bed management. Same look as the
 * people card beside it and Scheduling → Schedulers.
 */

type Tone = 'ok' | 'warn' | 'crit';
const TONE_COLOR: Record<Tone, string> = { ok: 'var(--helix-primary)', warn: 'var(--warning)', crit: 'var(--critical)' };

/** Past this many beds a room shows a bar instead of one mark per bed. */
const MAX_BED_MARKS = 28;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function BedMarks({ occupied, available, blocked }: { occupied: number; available: number; blocked: number }) {
    const total = occupied + available + blocked;
    const label = [`${occupied} occupied`, `${available} available`, blocked ? `${blocked} out of service` : ''].filter(Boolean).join(', ');
    if (total === 0) return null;
    if (total > MAX_BED_MARKS) {
        return (
            <span className="ub-bar" role="img" aria-label={label} title={label}>
                {occupied > 0 && <span className="ub-bar__occupied" style={{ flexGrow: occupied }} />}
                {available > 0 && <span className="ub-bar__available" style={{ flexGrow: available }} />}
                {blocked > 0 && <span className="ub-bar__blocked" style={{ flexGrow: blocked }} />}
            </span>
        );
    }
    return (
        <span className="ub-marks" role="img" aria-label={label} title={label}>
            {Array.from({ length: occupied }, (_, i) => <i key={`o${i}`} className="ub-mark ub-mark--occupied" />)}
            {Array.from({ length: available }, (_, i) => <i key={`a${i}`} className="ub-mark ub-mark--available" />)}
            {Array.from({ length: blocked }, (_, i) => <i key={`b${i}`} className="ub-mark ub-mark--blocked" />)}
        </span>
    );
}

export default function UnitBedsPanel({ unit }: { unit: CareUnit }) {
    const unmapped = unitIsUnmapped(unit);
    const total = unit.bed_count || 0;
    const available = unit.available_count || 0;
    const occupied = unit.occupied_count || 0;
    const blocked = unit.blocked_count || 0;
    const rooms = unit.rooms || [];
    const pct = typeof unit.occupancy_percent === 'number' && Number.isFinite(unit.occupancy_percent)
        ? Math.round(unit.occupancy_percent)
        : total ? Math.round((occupied / total) * 100) : 0;
    const tone: Tone = pct >= 95 ? 'crit' : pct >= 80 ? 'warn' : 'ok';
    const capacity = unitCapacityLabel(unit);
    const hasPatients = typeof unit.patient_count === 'number';

    return (
        <section className="sd-panel ub" aria-label={`Beds and rooms of ${unit.name}`}>
            <header className="sd-panel__head">
                <span className="sd-panel__icon"><Icon name="bed" size={20} /></span>
                <div className="sd-panel__title">
                    <h3>Beds and rooms</h3>
                    <p>
                        {unmapped ? 'Nothing mapped yet' : (
                            <>
                                {plural(rooms.length || unit.room_count || 0, 'room')}
                                <span className="sd-sep">·</span>
                                {plural(total, 'bed')}
                            </>
                        )}
                    </p>
                </div>
                <div className="sd-panel__status">
                    {unmapped ? (
                        <span className="sd-pill sd-pill--plain"><Icon name="grid_off" size={14} />Unmapped</span>
                    ) : (
                        <span className={`sd-pill sd-pill--${tone}`}>
                            <Icon name={tone === 'crit' ? 'priority_high' : tone === 'warn' ? 'error_outline' : 'check_circle'} size={14} />
                            {capacity || `${pct}% occupied`}
                        </span>
                    )}
                    <Link href="/beds" className="ro-link ub-link">Bed management<Icon name="arrow_forward" size={14} /></Link>
                </div>
            </header>

            {unmapped ? (
                <div className="sd-panel__body">
                    <div className="wp-quiet">
                        <Icon name="grid_off" size={18} />
                        <span>No rooms or beds are mapped to this unit yet. Add them in Bed management.</span>
                    </div>
                </div>
            ) : (
                <>
                    <div className="ub-kpis" style={{ ['--ub-n' as string]: hasPatients ? 4 : 3 }}>
                        <div className="sd-kpi sd-kpi--hero sd-kpi--static">
                            <ProgressRing pct={pct} color={TONE_COLOR[tone]} />
                            <span className="sd-kpi__body">
                                <span className="sd-kpi__label">Occupancy</span>
                                <span className="sd-kpi__value">{occupied}<small> of {total}</small></span>
                                <span className="sd-kpi__note">{total === 1 ? 'bed occupied' : 'beds occupied'}</span>
                            </span>
                        </div>
                        <div className={`sd-kpi sd-kpi--static ${available > 0 ? 'sd-kpi--ok' : 'ub-kpi--none'}`}>
                            <span className="sd-kpi__label"><i className="ub-key ub-key--available" />Available</span>
                            <span className="sd-kpi__value">{available}</span>
                            <span className="sd-kpi__note">{available > 0 ? 'free to admit to' : 'no free beds'}</span>
                        </div>
                        <div className="sd-kpi sd-kpi--static sd-kpi--info">
                            <span className="sd-kpi__label"><i className="ub-key ub-key--occupied" />Occupied</span>
                            <span className="sd-kpi__value">{occupied}</span>
                            <span className="sd-kpi__note">with a patient</span>
                        </div>
                        <div className="sd-kpi sd-kpi--static">
                            <span className="sd-kpi__label"><i className="ub-key ub-key--blocked" />Out of service</span>
                            <span className="sd-kpi__value">{blocked}</span>
                            <span className="sd-kpi__note">{blocked > 0 ? 'can’t be used now' : 'all beds usable'}</span>
                        </div>
                        {hasPatients && (
                            <div className="sd-kpi sd-kpi--static">
                                <span className="sd-kpi__label"><Icon name="personal_injury" size={14} />Patients</span>
                                <span className="sd-kpi__value">{unit.patient_count}</span>
                                <span className="sd-kpi__note">on this unit</span>
                            </div>
                        )}
                    </div>

                    {rooms.length > 0 && (
                        <div className="ub-body">
                            <div className="sd-block__head">
                                <h4>Rooms</h4>
                                <span className="sd-count">{rooms.length}</span>
                                <span className="ub-legend" aria-hidden>
                                    <span><i className="ub-key ub-key--occupied" />Occupied</span>
                                    <span><i className="ub-key ub-key--available" />Available</span>
                                    <span><i className="ub-key ub-key--blocked" />Out of service</span>
                                </span>
                            </div>
                            <ul className="ub-rooms">
                                {rooms.map(room => {
                                    const free = room.available_count || 0;
                                    const out = room.blocked_count || 0;
                                    const taken = room.occupied_count || 0;
                                    return (
                                        <li key={room.id} className="ub-room">
                                            <span className="sd-place__icon"><Icon name="meeting_room" size={17} /></span>
                                            <span className="ub-room__text">
                                                <span className="ub-room__name">Room {room.number}{room.name ? ` · ${room.name}` : ''}</span>
                                                <span className="ub-room__sub">{plural(room.bed_count || 0, 'bed')}{taken ? ` · ${taken} occupied` : ''}</span>
                                            </span>
                                            <BedMarks occupied={taken} available={free} blocked={out} />
                                            <span className="ub-room__tags">
                                                {out > 0 && <span className="sd-tag sd-tag--temp">{out} out of service</span>}
                                                {(room.bed_count || 0) === 0 ? (
                                                    <span className="sd-tag sd-tag--plain">No beds</span>
                                                ) : free > 0 ? (
                                                    <span className="sd-tag sd-tag--own">{free} free</span>
                                                ) : (
                                                    <span className="sd-tag sd-tag--full">Full</span>
                                                )}
                                            </span>
                                        </li>
                                    );
                                })}
                            </ul>
                        </div>
                    )}
                </>
            )}
        </section>
    );
}
