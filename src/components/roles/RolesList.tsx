'use client';

import type { Person } from '@/lib/roster-api';
import { Icon, Segmented } from '@/components/scheduling/roster-ui';
import { PersonAvatar } from '@/components/scheduling/scheduler-parts';
import { canEscalate, holderOf, priorityTone, type RoleFilter, type RoleView } from './role-view';
import './roles.css';

/**
 * The roles, one row each: the role and where it belongs, who is signed in (with their photo)
 * or a Vacant flag, its priority and escalation steps. Filters match the summary strip.
 */

export default function RolesList<R extends RoleView>({
    roles, shownFrom, matching, total, selectedId, people, chainCount, filter, counts, searching,
    onFilter, onSelect, onEdit, onDelete, onShowChains, page, pageCount, onPage,
}: {
    /** The roles on this page. */
    roles: R[];
    /** Index of the first one among those that match (for "Showing 1–25 of 60"). */
    shownFrom: number;
    matching: number;
    total: number;
    selectedId: string | null;
    people: Map<string, Person>;
    /** How many escalation chains the role is part of. */
    chainCount: (role: R) => number;
    filter: RoleFilter;
    counts: { vacant: number; noPolicy: number };
    searching: boolean;
    onFilter: (f: RoleFilter) => void;
    onSelect: (role: R) => void;
    onEdit: (role: R) => void;
    onDelete: (role: R) => void;
    onShowChains: (role: R) => void;
    page: number;
    pageCount: number;
    onPage: (page: number) => void;
}) {
    return (
        <section className="rl-list" aria-label="Roles">
            <header className="rl-list__head">
                <h3>Roles</h3>
                <span className="sd-count">{total}</span>
                <div className="rl-list__filters">
                    <Segmented
                        label="Show"
                        value={filter}
                        onChange={onFilter}
                        options={[
                            { value: 'all', label: 'All' },
                            { value: 'vacant', label: counts.vacant ? `Vacant · ${counts.vacant}` : 'Vacant' },
                            { value: 'critical', label: 'Critical' },
                            { value: 'nopolicy', label: counts.noPolicy ? `No policy · ${counts.noPolicy}` : 'No policy' },
                        ]}
                    />
                </div>
            </header>

            <div className="rl-list__scroll">
                {roles.length === 0 ? (
                    <div className="rl-empty">
                        <Icon name={total === 0 ? 'badge' : 'search_off'} size={26} />
                        <p className="rl-empty__title">
                            {total === 0 ? 'No roles yet' : filter === 'vacant' && !searching ? 'Every active role is covered' : 'No roles match'}
                        </p>
                        <p className="rl-empty__text">
                            {total === 0 ? 'Use Add Role to create the first one.' : filter !== 'all' || searching ? 'Try another filter or clear the search.' : ''}
                        </p>
                        {filter !== 'all' && total > 0 && <button type="button" className="btn btn-secondary btn-sm" onClick={() => onFilter('all')}>Show all roles</button>}
                    </div>
                ) : roles.map(role => {
                    const holder = holderOf(role, people);
                    const selected = selectedId === role.id;
                    const chains = chainCount(role);
                    const steps = role.escalation_levels?.length || 0;
                    const tone = priorityTone(role.priority);
                    const vacant = role.enabled && !holder;
                    return (
                        <div
                            key={role.id}
                            role="button"
                            tabIndex={0}
                            aria-current={selected ? 'true' : undefined}
                            className={`rl-row${selected ? ' is-on' : ''}${role.enabled ? '' : ' is-off'}${vacant ? ' is-vacant' : ''}`}
                            onClick={() => onSelect(role)}
                            onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onSelect(role); } }}
                        >
                            <div className="rl-row__main">
                                <span className="sd-place__icon rl-row__icon"><Icon name={role.priority === 'Critical' ? 'emergency' : 'badge'} size={17} /></span>
                                <div className="rl-row__text">
                                    <div className="rl-row__name" title={role.name}>{role.name}</div>
                                    <div className="rl-row__sub">{role.department || 'No department'}</div>
                                </div>
                            </div>

                            <div className="rl-row__holder">
                                {!role.enabled ? (
                                    <span className="sd-tag sd-tag--plain"><Icon name="block" size={13} />Disabled</span>
                                ) : holder ? (
                                    <>
                                        <PersonAvatar id={holder.id} name={holder.name} photo={holder.photo} size={28} />
                                        <span className="rl-row__who">
                                            <span className="rl-row__whoname">{holder.name}</span>
                                            {holder.job && <span className="rl-row__whojob">{holder.job}</span>}
                                        </span>
                                    </>
                                ) : (
                                    <span className="sd-flag sd-flag--warn"><Icon name="person_off" size={14} />Vacant</span>
                                )}
                            </div>

                            <div className="rl-row__end">
                                {chains > 1 && (
                                    <button type="button" className="sd-tag sd-tag--assigned rl-chains" title={`Used in ${chains} escalation chains`} onClick={e => { e.stopPropagation(); onShowChains(role); }}>
                                        <Icon name="device_hub" size={13} />{chains}
                                    </button>
                                )}
                                {canEscalate(role) && (steps > 0 ? (
                                    <span className="sd-tag sd-tag--temp" title="Escalation steps">{steps} {steps === 1 ? 'step' : 'steps'}</span>
                                ) : role.enabled ? (
                                    <span className="sd-tag sd-tag--soon" title="This role has no escalation policy">No policy</span>
                                ) : null)}
                                <span className={`sd-tag rl-pri rl-pri--${tone}`}>{role.priority || 'Standard'}</span>
                                <span className="rl-row__actions">
                                    <button type="button" className="btn btn-ghost btn-xs ro-icon-btn" aria-label={`Edit ${role.name}`} title="Edit" onClick={e => { e.stopPropagation(); onEdit(role); }}>
                                        <Icon name="edit" size={16} />
                                    </button>
                                    <button type="button" className="btn btn-ghost btn-xs ro-icon-btn sd-remove" aria-label={`Remove ${role.name}`} title="Remove" onClick={e => { e.stopPropagation(); onDelete(role); }}>
                                        <Icon name="delete_outline" size={17} />
                                    </button>
                                </span>
                            </div>
                        </div>
                    );
                })}
            </div>

            {matching > 0 && (
                <footer className="rl-list__foot">
                    <span>
                        Showing {shownFrom + 1}–{shownFrom + roles.length} of {matching} {matching === 1 ? 'role' : 'roles'}
                        {matching !== total && ` (of ${total})`}
                    </span>
                    {pageCount > 1 && (
                        <span className="rl-pager">
                            <button type="button" className="btn btn-secondary btn-xs" onClick={() => onPage(Math.max(page - 1, 1))} disabled={page <= 1}>Previous</button>
                            <span>Page {page} of {pageCount}</span>
                            <button type="button" className="btn btn-secondary btn-xs" onClick={() => onPage(Math.min(page + 1, pageCount))} disabled={page >= pageCount}>Next</button>
                        </span>
                    )}
                </footer>
            )}
        </section>
    );
}
