'use client';

import { Icon } from '@/components/scheduling/roster-ui';
import { ProgressRing } from '@/components/scheduling/scheduler-parts';
import type { RoleFilter, RoleStats } from './role-view';
import './roles.css';

/** The strip above the roles list: how many roles are covered, and the ones that need attention. Each tile filters the list. */
export default function RolesSummary({ stats, filter, onFilter }: { stats: RoleStats; filter: RoleFilter; onFilter: (f: RoleFilter) => void }) {
    const pct = stats.active ? Math.round((stats.covered / stats.active) * 100) : 0;
    const toggle = (f: RoleFilter) => onFilter(filter === f ? 'all' : f);
    const names = (list: string[]) => list.slice(0, 2).join(', ') + (list.length > 2 ? ` +${list.length - 2} more` : '');
    return (
        <section className="sd-kpis rl-kpis" aria-label="Roles summary">
            <div className="sd-kpis__row">
                <button type="button" className="sd-kpi sd-kpi--hero" onClick={() => onFilter('all')} title="Show all roles">
                    <ProgressRing pct={pct} color={pct === 100 ? 'var(--success)' : undefined} />
                    <span className="sd-kpi__body">
                        <span className="sd-kpi__label">Roles covered</span>
                        <span className="sd-kpi__value">{stats.covered}<small> of {stats.active}</small></span>
                        <span className="sd-kpi__note">
                            active roles have someone signed in{stats.disabled ? ` · ${stats.disabled} disabled` : ''}
                        </span>
                    </span>
                </button>

                <button type="button" className={`sd-kpi${stats.vacant.length ? ' sd-kpi--warn' : ' sd-kpi--ok'}${filter === 'vacant' ? ' is-on' : ''}`} onClick={() => toggle('vacant')} disabled={!stats.vacant.length}>
                    <span className="sd-kpi__label"><Icon name={stats.vacant.length ? 'person_off' : 'task_alt'} size={14} />Vacant</span>
                    <span className="sd-kpi__value">
                        {stats.vacant.length}
                        {stats.vacantCritical > 0 && <span className="sd-kpi__badge rl-badge--crit">{stats.vacantCritical} critical</span>}
                    </span>
                    <span className="sd-kpi__note" title={stats.vacant.join(', ')}>{stats.vacant.length ? names(stats.vacant) : 'Every active role is covered'}</span>
                    {stats.vacant.length > 0 && <span className="sd-kpi__cta">{filter === 'vacant' ? 'Showing them' : 'Show them'}<Icon name="arrow_forward" size={13} /></span>}
                </button>

                <button type="button" className={`sd-kpi rl-kpi--crit${filter === 'critical' ? ' is-on' : ''}`} onClick={() => toggle('critical')} disabled={!stats.critical}>
                    <span className="sd-kpi__label"><Icon name="priority_high" size={14} />Critical roles</span>
                    <span className="sd-kpi__value">{stats.critical}</span>
                    <span className="sd-kpi__note">
                        {!stats.critical ? 'None set' : stats.vacantCritical ? `${stats.vacantCritical} with no one signed in` : 'All have someone signed in'}
                    </span>
                </button>

                <button type="button" className={`sd-kpi sd-kpi--info${filter === 'nopolicy' ? ' is-on' : ''}`} onClick={() => toggle('nopolicy')} disabled={!stats.noPolicy.length}>
                    <span className="sd-kpi__label"><Icon name="link_off" size={14} />No escalation policy</span>
                    <span className="sd-kpi__value">{stats.noPolicy.length}</span>
                    <span className="sd-kpi__note" title={stats.noPolicy.join(', ')}>
                        {stats.noPolicy.length ? names(stats.noPolicy) : 'Critical and mandatory roles all have one'}
                    </span>
                </button>
            </div>
        </section>
    );
}
