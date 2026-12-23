'use client';

import { useState, type ReactNode } from 'react';
import { delayToSeconds, secondsToDelay } from '@/lib/escalation-delays';
import { ladderLevelReactKey, ladderRowShowsDelay } from '@/lib/escalation-policy-ladder';
import type { Person } from '@/lib/roster-api';
import { Icon, PeoplePicker } from '@/components/scheduling/roster-ui';
import { PersonAvatar } from '@/components/scheduling/scheduler-parts';
import { canEscalate, holderOf, isRestricted, priorityTone, sinceLabel, type RoleLevel, type RoleView } from './role-view';
import './roles.css';

/**
 * One role, beside the list: who is signed in (and signing someone in), who may sign in, its
 * settings, and its escalation chain. Editing and removing stay in the page's own dialogs.
 */

type Chain = { source: string; sourceId: string; levels: RoleLevel[] };

/** The role's own chain first, then the other chains that name it. */
function chainsFor(role: RoleView, roles: RoleView[]): Chain[] {
    const name = role.name.toLowerCase();
    const sorted = (levels: RoleLevel[]) => levels.slice().sort((a, b) => a.level - b.level);
    const chains: Chain[] = [];
    const seen = new Set<string>();
    for (const r of roles) {
        const levels = r.escalation_levels?.length ? r.escalation_levels : [];
        if (!levels.length) continue;
        if (r.id !== role.id && !levels.some(l => l.target.toLowerCase() === name)) continue;
        const key = levels.map(l => `${l.target}|${l.delay}`).join(';;');
        if (seen.has(key)) continue;
        seen.add(key);
        chains.push({ source: r.name, sourceId: r.id, levels: sorted(levels) });
    }
    const own = chains.findIndex(c => c.sourceId === role.id);
    return own > 0 ? [chains[own], ...chains.filter((_, i) => i !== own)] : chains;
}

/**
 * The chain as a timeline: each step is a role with whoever is signed in to it now (or a Vacant
 * flag), and between steps how long a message waits before it moves on. A step's delay is the
 * wait before the next step, so the last step has none.
 */
function Ladder({ levels, roleName, roles, peopleById, onOpenRole }: {
    levels: RoleLevel[];
    roleName: string;
    roles: RoleView[];
    peopleById: Map<string, Person>;
    onOpenRole: (id: string) => void;
}) {
    const byName = new Map(roles.map(r => [r.name.toLowerCase(), r]));
    return (
        <ol className="rl-ladder">
            {levels.map((lvl, i, arr) => {
                const current = lvl.target.toLowerCase() === roleName.toLowerCase();
                const wait = ladderRowShowsDelay(arr, i, (_, idx) => Boolean(arr[idx]?.target?.trim())) && lvl.delay ? lvl.delay : '';
                const target = byName.get(lvl.target.toLowerCase());
                const holder = target ? holderOf(target, peopleById) : null;
                return (
                    <li key={ladderLevelReactKey(lvl, i)} className={`rl-step${current ? ' is-current' : ''}${target?.enabled && !holder ? ' is-vacant' : ''}`}>
                        <span className="rl-step__rail"><span className="rl-step__num">{lvl.level}</span></span>
                        <div className="rl-step__card">
                            <div className="rl-step__top">
                                {target && !current ? (
                                    <button type="button" className="rl-step__name rl-step__name--link" title={`Open ${lvl.target}`} onClick={() => onOpenRole(target.id)}>{lvl.target}</button>
                                ) : (
                                    <span className="rl-step__name">{lvl.target}</span>
                                )}
                                {current && <span className="rl-step__here">This role</span>}
                            </div>
                            {target && (
                                <div className="rl-step__who">
                                    {!target.enabled ? (
                                        <span className="rl-step__none"><Icon name="block" size={13} />Disabled</span>
                                    ) : holder ? (
                                        <>
                                            <PersonAvatar id={holder.id} name={holder.name} photo={holder.photo} size={20} />
                                            <span className="rl-step__person">{holder.name}</span>
                                            {holder.job && <span className="rl-step__job">{holder.job}</span>}
                                        </>
                                    ) : (
                                        <span className="rl-step__vacant"><Icon name="person_off" size={13} />No one signed in</span>
                                    )}
                                </div>
                            )}
                        </div>
                        {wait && (
                            <div className="rl-step__wait">
                                <Icon name="schedule" size={13} />
                                <span>No reply in <strong>{wait}</strong>, then</span>
                            </div>
                        )}
                    </li>
                );
            })}
        </ol>
    );
}

/** How long a message takes to reach the last step: the waits added up. '' when there is one step or a wait is unknown. */
function timeToLastStep(levels: RoleLevel[]): string {
    if (levels.length < 2) return '';
    let total = 0;
    for (let i = 0; i < levels.length - 1; i += 1) {
        const seconds = delayToSeconds(levels[i].delay || '');
        if (!seconds) return '';
        total += seconds;
    }
    return secondsToDelay(total);
}

export default function RoleDetail({
    role, roles, people, peopleById, externalEnabled, signingIn, showOtherChains,
    onSignIn, onEdit, onDelete, onSelectRole, onToggleOtherChains, onClose, peopleNote,
}: {
    role: RoleView;
    /** Every role, to find the chains this one is part of. */
    roles: RoleView[];
    people: Person[];
    peopleById: Map<string, Person>;
    /** External communication is on for the facility. */
    externalEnabled: boolean;
    signingIn: boolean;
    showOtherChains: boolean;
    /** Signs that person in to this role (replacing whoever is). Resolves true when it worked. */
    onSignIn: (userId: string, name: string) => Promise<boolean>;
    onEdit: () => void;
    onDelete: () => void;
    onSelectRole: (id: string) => void;
    onToggleOtherChains: () => void;
    /** Closes the panel; the list takes the full width again. */
    onClose: () => void;
    /** Shown in place of the staff picker while the staff list isn't loaded (with a way to load it). */
    peopleNote?: ReactNode;
}) {
    const [chosen, setChosen] = useState<string[]>([]);

    const holder = holderOf(role, peopleById);
    const restricted = isRestricted(role);
    const allowedIds = role.sign_in_allowed_user_ids || [];
    const allowed = allowedIds.map(id => peopleById.get(id) || { id, name: 'Unknown person', sub: '' });
    const candidates = (restricted ? allowed.filter(p => peopleById.has(p.id)) : people).filter(p => p.id !== holder?.id);
    const tone = priorityTone(role.priority);
    const chains = canEscalate(role) ? chainsFor(role, roles) : [];
    const own = chains[0];
    const others = chains.slice(1);
    const pick = chosen[0] ? candidates.find(p => p.id === chosen[0]) : undefined;
    const since = holder ? sinceLabel(holder.since) : '';

    const settings: Array<{ icon: string; label: string; value: string; on?: boolean }> = [
        { icon: 'flag', label: 'Priority', value: role.priority || 'Standard' },
        { icon: role.enabled ? 'check_circle' : 'cancel', label: 'Status', value: role.enabled ? 'Active' : 'Disabled', on: role.enabled },
        { icon: 'verified', label: 'Mandatory', value: role.mandatory ? 'Required' : 'Optional', on: role.mandatory },
        { icon: 'security', label: 'Sign-in', value: restricted ? 'Restricted' : 'Open', on: restricted },
        { icon: 'forum', label: 'External comm', value: externalEnabled && role.external_messaging ? 'Enabled' : 'Disabled', on: externalEnabled && !!role.external_messaging },
        { icon: 'swap_horiz', label: 'Transfer', value: role.is_transfer_role ? 'Yes' : 'No', on: !!role.is_transfer_role },
    ];

    return (
        <section
            className="sd-panel rl-detail"
            aria-label={`Role ${role.name}`}
            // Escape closes the panel, unless a picker or field inside is using the key.
            onKeyDown={e => { if (e.key === 'Escape' && !e.defaultPrevented && !(e.target instanceof HTMLInputElement)) onClose(); }}
        >
            <header className="sd-panel__head rl-detail__head">
                <span className="sd-panel__icon"><Icon name={role.priority === 'Critical' ? 'emergency' : 'badge'} size={20} /></span>
                <div className="sd-panel__title">
                    <h3>{role.name}</h3>
                    <p>{role.department || 'No department'}</p>
                </div>
                <div className="rl-detail__top">
                    <button type="button" className="btn btn-secondary btn-xs rl-detail__edit" onClick={onEdit}><Icon name="edit" size={14} />Edit</button>
                    <button type="button" className="btn btn-ghost btn-xs ro-icon-btn rl-detail__close" aria-label="Close role details" title="Close" onClick={onClose}>
                        <Icon name="close" size={18} />
                    </button>
                </div>
                <div className="rl-detail__tags">
                    {!role.enabled ? (
                        <span className="sd-pill sd-pill--plain"><Icon name="block" size={14} />Disabled</span>
                    ) : holder ? (
                        <span className="sd-pill sd-pill--ok"><Icon name="check_circle" size={14} />Covered</span>
                    ) : (
                        <span className="sd-pill sd-pill--warn"><Icon name="person_off" size={14} />Vacant</span>
                    )}
                    <span className={`sd-tag rl-pri rl-pri--${tone}`}>{role.priority || 'Standard'}</span>
                    {role.mandatory && <span className="sd-tag sd-tag--assigned">Mandatory</span>}
                    {restricted && <span className="sd-tag sd-tag--soon">Restricted sign-in</span>}
                    {chains.length > 1 && <span className="sd-tag sd-tag--temp"><Icon name="device_hub" size={13} />{chains.length} chains</span>}
                </div>
                {role.description && <p className="rl-detail__desc">{role.description}</p>}
            </header>

            <div className="sd-panel__body">
                {/* ── Who is signed in ── */}
                <div className="sd-block">
                    <div className="sd-block__head"><h4>Signed in now</h4></div>
                    {holder ? (
                        <ul className="sd-people">
                            <li className="sd-person">
                                <div className="sd-person__main">
                                    <PersonAvatar id={holder.id} name={holder.name} photo={holder.photo} size={38} />
                                    <div className="sd-person__text">
                                        <div className="sd-person__name">{holder.name}</div>
                                        {holder.job && <div className="sd-person__job">{holder.job}</div>}
                                        <div className="sd-person__meta">
                                            <span className="sd-tag sd-tag--own"><Icon name="login" size={13} />Signed in</span>
                                            {since && <span className="sd-meta">{since}</span>}
                                        </div>
                                    </div>
                                </div>
                            </li>
                        </ul>
                    ) : (
                        <div className={`sd-none${role.enabled ? '' : ' rl-none--off'}`}>
                            <span className="sd-none__icon"><Icon name={role.enabled ? 'person_off' : 'block'} size={20} /></span>
                            <div>
                                <div className="sd-none__title">{role.enabled ? 'No one is signed in' : 'This role is disabled'}</div>
                                <div className="sd-none__text">{role.enabled ? 'The role is vacant until someone signs in. You can sign a staff member in below.' : 'Turn it on in Edit before anyone signs in.'}</div>
                            </div>
                        </div>
                    )}
                </div>

                {/* ── Sign someone in ── */}
                {role.enabled && (
                    <div className="sd-appoint">
                        <div className="sd-appoint__head">
                            <span className="ro-card-icon"><Icon name="login" size={16} /></span>
                            <div>
                                <h4>{holder ? 'Sign in someone else' : 'Sign in staff'}</h4>
                                <p>{restricted ? 'Only the allowed staff can hold this role.' : 'Any staff member can be signed in.'}</p>
                            </div>
                        </div>
                        {peopleNote ? peopleNote : restricted && candidates.length === 0 ? (
                            <p className="sd-appoint__note"><Icon name="info" size={15} /><span>{allowedIds.length ? 'No other allowed staff to sign in.' : 'No allowed staff are set. Add them in Edit.'}</span></p>
                        ) : (
                            <>
                                <PeoplePicker
                                    key={role.id}
                                    label={`Staff to sign in to ${role.name}`}
                                    people={candidates}
                                    value={chosen}
                                    onChange={setChosen}
                                    multiple={false}
                                    placeholder={restricted ? 'Search allowed staff…' : 'Search staff by name or job title…'}
                                    disabled={signingIn}
                                />
                                <div className="sd-appoint__foot">
                                    <p className="sd-appoint__summary">
                                        {pick
                                            ? holder ? `${pick.name} will replace ${holder.name} in this role.` : `${pick.name} will be signed in to this role.`
                                            : holder ? `Signing someone in replaces ${holder.name}.` : 'Pick a staff member.'}
                                    </p>
                                    <button
                                        type="button"
                                        className="btn btn-primary btn-sm"
                                        disabled={!pick || signingIn}
                                        onClick={async () => { if (pick && await onSignIn(pick.id, pick.name)) setChosen([]); }}
                                    >
                                        <Icon name="login" size={16} />{signingIn ? 'Signing in…' : holder ? 'Replace' : 'Sign in'}
                                    </button>
                                </div>
                            </>
                        )}
                    </div>
                )}

                {/* ── Who may sign in ── */}
                <div className="sd-block">
                    <div className="sd-block__head">
                        <h4>Allowed staff</h4>
                        {restricted && allowed.length > 0 && <span className="sd-count">{allowed.length}</span>}
                    </div>
                    {restricted && allowed.length > 0 && peopleNote ? (
                        <div className="wp-quiet"><Icon name="lock" size={18} /><span>{allowed.length} staff allowed. Their names show once the staff list loads.</span></div>
                    ) : restricted && allowed.length > 0 ? (
                        <ul className="wp-team">
                            {allowed.map(p => (
                                <li key={p.id} className="wp-member" title={[p.name, p.sub].filter(Boolean).join(' · ')}>
                                    <span className="wp-member__face"><PersonAvatar id={p.id} name={p.name} photo={p.photo} size={32} /></span>
                                    <span className="wp-member__text">
                                        <span className="wp-member__name">{p.name}</span>
                                        <span className="wp-member__job">{p.id === holder?.id ? 'Signed in now' : p.sub || 'Staff'}</span>
                                    </span>
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <div className="wp-quiet">
                            <Icon name={restricted ? 'lock' : 'lock_open'} size={18} />
                            <span>{restricted ? 'Sign-in is restricted, but no staff are allowed yet.' : 'Open: any eligible staff member can sign in.'}</span>
                        </div>
                    )}
                </div>

                {/* ── Settings ── */}
                <div className="sd-block">
                    <div className="sd-block__head"><h4>Configuration</h4></div>
                    <dl className="rl-kv">
                        {settings.map(row => (
                            <div key={row.label} className="rl-kv__item">
                                <dt><Icon name={row.icon} size={15} />{row.label}</dt>
                                <dd className={row.on === false ? 'is-off' : undefined}>{row.value}</dd>
                            </div>
                        ))}
                    </dl>
                </div>

                {/* ── Escalation ── */}
                <div className="sd-block">
                    <div className="sd-block__head">
                        <h4>Escalation chain</h4>
                        {own && <span className="sd-count">{own.levels.length}</span>}
                        {own && timeToLastStep(own.levels) && (
                            <span className="rl-chain__total" title="The waits between steps, added up"><Icon name="timer" size={13} />{timeToLastStep(own.levels)} to the last step</span>
                        )}
                    </div>
                    {!canEscalate(role) ? (
                        <div className="wp-quiet"><Icon name="notifications_off" size={18} /><span>Escalation is off. Only critical or mandatory roles have an escalation chain.</span></div>
                    ) : !own ? (
                        <div className="sd-none">
                            <span className="sd-none__icon"><Icon name="link_off" size={20} /></span>
                            <div>
                                <div className="sd-none__title">No escalation policy</div>
                                <div className="sd-none__text">Set one up in Escalation Config, or in Edit.</div>
                            </div>
                        </div>
                    ) : (
                        <>
                            {chains.length > 1 && <p className="rl-chain__label"><Icon name="device_hub" size={14} />{own.source} chain<em>current</em></p>}
                            <Ladder levels={own.levels} roleName={role.name} roles={roles} peopleById={peopleById} onOpenRole={onSelectRole} />
                            {others.length > 0 && (
                                <div className="rl-others">
                                    <button type="button" className="rl-others__toggle" aria-expanded={showOtherChains} onClick={onToggleOtherChains}>
                                        <Icon name="device_hub" size={15} />
                                        <span>Also in {others.length} other {others.length === 1 ? 'chain' : 'chains'}</span>
                                        <Icon name={showOtherChains ? 'expand_less' : 'expand_more'} size={18} />
                                    </button>
                                    {showOtherChains && others.map(chain => (
                                        <div key={chain.sourceId} className="rl-others__chain">
                                            <button type="button" className="ro-link rl-others__open" onClick={() => onSelectRole(chain.sourceId)}>
                                                {chain.source} chain<Icon name="arrow_forward" size={13} />
                                            </button>
                                            <Ladder levels={chain.levels} roleName={role.name} roles={roles} peopleById={peopleById} onOpenRole={onSelectRole} />
                                        </div>
                                    ))}
                                </div>
                            )}
                        </>
                    )}
                </div>

                <div className="rl-detail__actions">
                    <button type="button" className="btn btn-secondary btn-sm" onClick={onEdit}><Icon name="edit" size={15} />Edit role</button>
                    <button type="button" className="btn btn-danger btn-sm" onClick={onDelete}><Icon name="delete_outline" size={15} />Remove role</button>
                </div>
            </div>
        </section>
    );
}
