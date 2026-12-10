'use client';

import { useMemo, useState } from 'react';
import clsx from 'clsx';
import InfoTooltip from '@/components/info-tooltip';
import type { ActiveUsers, FeatureOverlap } from './usage-insights';
import './usage-insights.css';

const fmtInt = (n: number) => (Number.isFinite(n) ? Math.round(n).toLocaleString() : '0');
const fmtPct = (pct: number) => `${Math.round(pct)}%`;
const people = (n: number) => `${fmtInt(n)} ${n === 1 ? 'person' : 'people'}`;
/** Whole numbers as is, otherwise one decimal (13.5). */
const fmtNum = (n: number) => (Number.isInteger(n) ? fmtInt(n) : (Math.round(n * 10) / 10).toLocaleString());

/** The heaviest user's share of a feature's opens at or above this is flagged. */
const CONCENTRATED_PCT = 50;

/** Axis ticks from 0 to a round number at or above `max`, about four steps. */
export function niceTicks(max: number): number[] {
    const steps = [0.5, 1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000, 10000];
    const raw = Math.max(max, 1) / 4;
    const step = steps.find(s => s >= raw) ?? Math.ceil(raw);
    const top = Math.max(step, Math.ceil(max / step) * step);
    const out: number[] = [];
    for (let v = 0; v <= top + 1e-9; v += step) out.push(v);
    return out;
}

/* ── Headcounts (active_users) ──────────────────────────────── */

export type HeadcountKpi = { key: string; label: string; value: number | null; hint: string; info: string };

/** The four headcounts as KPI entries, for the page's KPI strip. */
export function headcountKpis(active: ActiveUsers, to: string): HeadcountKpi[] {
    const d = to ? new Date(to) : null;
    // `to` is an exclusive end; the window ends the day before.
    const endLabel = !d || Number.isNaN(d.getTime())
        ? 'the end of the period'
        : new Date(d.getTime() - 1).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    return [
        {
            key: 'mau', label: 'Monthly active', value: active.monthly_active_users, hint: `30 days to ${endLabel}`,
            info: 'Different people who opened or signed in to the mobile app in the 30 days ending on the last day you picked. Someone who opens it 40 times counts once. Web admin sign-ins don’t count.',
        },
        {
            key: 'wau', label: 'Weekly active', value: active.weekly_active_users, hint: `7 days to ${endLabel}`,
            info: 'Different people who opened or signed in to the mobile app in the 7 days ending on the last day you picked. Web admin sign-ins don’t count.',
        },
        {
            key: 'peak', label: 'Peak at once', value: active.peak_concurrent_users, hint: 'Busiest single hour',
            info: 'The most different people active in any one hour of the period: app opened, in the foreground, or a mobile sign-in.',
        },
        {
            key: 'clinical', label: 'Clinical tool users', value: active.clinical_tool_users, hint: 'In the selected period',
            info: 'Different people who opened at least one clinical tool: guidelines/STGs, medicines, calculators, converters, protocols, or asked Nexa.',
        },
    ];
}

/* ── Who uses what (feature_overlap) ───────────────────────── */

/** How many combinations the UpSet chart shows. */
const TOP_COMBOS = 10;

/** Tooltip lines, each a label and its value. */
type Tip = { x: number; y: number; rows: Array<[string, string]> };

export function WhoUsesWhatPanel({ overlap, colorFor }: { overlap: FeatureOverlap; colorFor: (id: string) => string }) {
    const [tip, setTip] = useState<Tip | null>(null);
    const showTip = (el: HTMLElement, rows: Array<[string, string]>) => {
        const r = el.getBoundingClientRect();
        setTip({ x: r.left + r.width / 2, y: r.top, rows });
    };

    const total = overlap.users_with_any_feature;
    const reach = useMemo(
        () => [...overlap.by_feature].filter(f => f.users > 0).sort((x, y) => y.users - x.users || x.label.localeCompare(y.label)),
        [overlap.by_feature],
    );
    const maxReach = Math.max(1, ...reach.map(f => f.users));
    const reachTicks = niceTicks(maxReach);
    const reachTop = reachTicks[reachTicks.length - 1];

    const combos = useMemo(
        () => [...overlap.combinations].sort((x, y) => y.users - x.users).slice(0, TOP_COMBOS),
        [overlap.combinations],
    );
    const maxCombo = Math.max(1, ...combos.map(c => c.users));
    // Matrix rows: features that appear in the shown combinations, most-used first.
    const matrixRows = useMemo(() => {
        const inCombos = new Set(combos.flatMap(c => c.features));
        const labelOf = new Map<string, string>();
        for (const c of combos) c.features.forEach((id, i) => labelOf.set(id, c.labels[i]));
        const order = new Map(reach.map((f, i) => [f.id, i]));
        return [...inCombos]
            .map(id => ({ id, label: reach.find(f => f.id === id)?.label || labelOf.get(id) || id }))
            .sort((x, y) => (order.get(x.id) ?? 999) - (order.get(y.id) ?? 999));
    }, [combos, reach]);

    // Every count from 1 to the highest seen, so gaps in the distribution read as gaps.
    const perUser = useMemo(() => {
        const byCount = new Map(overlap.features_per_user.map(r => [r.features, r.users]));
        const top = Math.max(0, ...overlap.features_per_user.map(r => r.features));
        return Array.from({ length: top }, (_, i) => ({ features: i + 1, users: byCount.get(i + 1) ?? 0 }));
    }, [overlap.features_per_user]);
    const maxPerUser = Math.max(1, ...perUser.map(r => r.users));

    const comboName = (c: { labels: string[] }) => c.labels.join(' + ');

    const hasEngagement = reach.some(f => f.opens !== null);
    // "Also uses": rows and columns are the features people used, most-used first.
    const hasAlsoUses = reach.some(f => f.also_uses.length > 0);
    const alsoPct = useMemo(() => new Map(reach.map(f => [f.id, new Map(f.also_uses.map(a => [a.id, a]))])), [reach]);
    const breadthTotal = overlap.breadth.reduce((sum, b) => sum + b.users, 0);
    const maxBreadth = Math.max(1, ...overlap.breadth.map(b => b.users));

    const dash = '–';
    const headline: Array<{ label: string; value: string; sub?: string; info: string }> = [
        { label: 'People using features', value: fmtInt(total), info: 'Different people who used at least one Helix feature in this period. Each person counts once.' },
        { label: 'Using 2 or more', value: fmtPct(overlap.multi_feature_pct), sub: people(overlap.multi_feature_users), info: 'People who used two or more different features, as a share of everyone who used one.' },
        { label: 'Features per person', value: overlap.median_features_per_user === null ? dash : fmtNum(overlap.median_features_per_user), sub: 'median', info: 'Different features used by the middle person. Half used this many or fewer.' },
        { label: 'Opens per person', value: overlap.median_opens_per_user === null ? dash : fmtNum(overlap.median_opens_per_user), sub: 'median', info: 'Feature opens by the middle person. One heavy user doesn’t move it. For Ask Nexa, each question counts as an open.' },
        { label: 'Opens per person', value: overlap.opens_per_user === null ? dash : fmtNum(overlap.opens_per_user), sub: 'average', info: 'All feature opens divided by the people who used a feature. A few heavy users pull this up.' },
    ];

    return (
        <section className="fx-panel fx-span-12 ui-who" aria-label="Who uses what" onMouseLeave={() => setTip(null)}>
            <header className="fx-panel__head">
                <div className="fx-panel__titles">
                    <h2>
                        Who uses what
                        <InfoTooltip text="Counts different people, across all features at once. Feature user counts can’t be added up, because the same person can use several features." />
                    </h2>
                    <p>How many people used Helix features, and how many different ones each person used.</p>
                </div>
            </header>

            {total > 0 && (
                <dl className="ui-heads">
                    {headline.map(h => (
                        <div key={h.label}>
                            <dt>{h.label}<InfoTooltip text={h.info} /></dt>
                            <dd>{h.value}{h.sub && <small>{h.sub}</small>}</dd>
                        </div>
                    ))}
                </dl>
            )}

            {total === 0 ? (
                <div className="fx-panel__body"><p className="fx-empty">No one used a feature in this period.</p></div>
            ) : (
                <div className="ui-who__grid">
                    {/* 1. Per feature: only this vs also others */}
                    <div className="ui-who__block ui-who__reach">
                        <div className="ui-who__block-head">
                            <h3>Each feature’s users</h3>
                            <span className="ui-who__legend">
                                <i className="is-only" /> Only this feature
                                <i className="is-also" /> Also used others
                            </span>
                        </div>
                        <ul className="ui-reach">
                            {reach.map(f => {
                                const value = `${fmtInt(f.also_others)} of ${fmtInt(f.users)} ${f.label} users (${fmtPct(f.also_others_pct)}) also used other features`;
                                const title = f.only_this > 0 ? `${people(f.only_this)} used only ${f.label}` : `No one used only ${f.label}`;
                                const rows: Array<[string, string]> = [
                                    ['Feature', f.label],
                                    ['People', fmtInt(f.users)],
                                    ['Also used others', `${fmtInt(f.also_others)} (${fmtPct(f.also_others_pct)})`],
                                    ['Only this feature', fmtInt(f.only_this)],
                                ];
                                return (
                                    <li
                                        key={f.id}
                                        tabIndex={0}
                                        aria-label={`${value}. ${title}.`}
                                        onMouseEnter={e => showTip(e.currentTarget.querySelector('.fx-hbar__plot') as HTMLElement || e.currentTarget, rows)}
                                        onFocus={e => showTip(e.currentTarget, rows)}
                                        onBlur={() => setTip(null)}
                                    >
                                        <span className="ui-reach__name"><i className="fx-dot" style={{ background: colorFor(f.id) }} aria-hidden /><span>{f.label}</span></span>
                                        <span className="fx-hbar">
                                            <span className="fx-hbar__plot has-grid" style={{ ['--fx-ticks' as string]: reachTicks.length - 1 }}>
                                                <span className="fx-hbar__mark ui-reach__bar" style={{ width: `${(f.users / reachTop) * 100}%`, ['--ui-feature' as string]: colorFor(f.id) }}>
                                                    {f.only_this > 0 && <span className="is-only" style={{ flexGrow: f.only_this }} />}
                                                    {f.also_others > 0 && <span className="is-also" style={{ flexGrow: f.also_others }} />}
                                                </span>
                                                <span className="fx-hbar__val">{fmtInt(f.users)}</span>
                                            </span>
                                        </span>
                                    </li>
                                );
                            })}
                            <li className="ui-reach__axis" aria-hidden>
                                <span />
                                <span className="fx-hbar">
                                    <span className="fx-haxis">
                                        {reachTicks.map(t => <i key={t} style={{ left: `${(t / reachTop) * 100}%` }}>{fmtInt(t)}</i>)}
                                        <em>People</em>
                                    </span>
                                </span>
                            </li>
                        </ul>
                    </div>

                    {/* 4. Features per person: breadth bands */}
                    {(breadthTotal > 0 || perUser.length > 0) && (
                        <div className="ui-who__block ui-who__perperson">
                            <div className="ui-who__block-head">
                                <h3>How many features people use</h3>
                            </div>
                            {breadthTotal > 0 ? (
                                <>
                                    <div className="ui-hist ui-hist--bands" role="list" style={{ ['--ui-hist-n' as string]: overlap.breadth.length }}>
                                        {overlap.breadth.map(b => {
                                            const name = `${b.label} feature${b.max === 1 ? '' : 's'}`;
                                            const rows: Array<[string, string]> = [['Used', name], ['People', `${fmtInt(b.users)} (${fmtPct(b.pct)})`]];
                                            return (
                                                <div
                                                    key={b.label}
                                                    className="ui-hist__col"
                                                    role="listitem"
                                                    tabIndex={0}
                                                    aria-label={`${people(b.users)} (${fmtPct(b.pct)}) used ${name}`}
                                                    onMouseEnter={e => showTip(e.currentTarget.querySelector('.ui-hist__bar') as HTMLElement || e.currentTarget, rows)}
                                                    onFocus={e => showTip(e.currentTarget, rows)}
                                                    onBlur={() => setTip(null)}
                                                >
                                                    <span className="ui-hist__plot">
                                                        <span className="ui-hist__value">{fmtInt(b.users)}<small>{fmtPct(b.pct)}</small></span>
                                                        <span className={clsx('ui-hist__bar', b.users === 0 && 'is-zero')} style={{ height: `${(b.users / maxBreadth) * 100}%` }} />
                                                    </span>
                                                    <span className="ui-hist__label">{b.label}</span>
                                                </div>
                                            );
                                        })}
                                    </div>
                                    <p className="ui-hist__axis">Different features used</p>
                                </>
                            ) : (
                                <>
                                    <div className="ui-hist" role="list" style={{ ['--ui-hist-n' as string]: perUser.length }}>
                                        {perUser.map(row => (
                                            <div
                                                key={row.features}
                                                className="ui-hist__col"
                                                role="listitem"
                                                title={`${people(row.users)} used ${row.features} feature${row.features === 1 ? '' : 's'}`}
                                            >
                                                <span className="ui-hist__plot">
                                                    <span className="ui-hist__value">{row.users > 0 ? fmtInt(row.users) : ''}</span>
                                                    <span className={clsx('ui-hist__bar', row.users === 0 && 'is-zero')} style={{ height: `${(row.users / maxPerUser) * 100}%` }} />
                                                </span>
                                                <span className="ui-hist__label">{row.features}</span>
                                            </div>
                                        ))}
                                    </div>
                                    <p className="ui-hist__axis">Features used</p>
                                </>
                            )}
                        </div>
                    )}

                    {/* 2. How deeply each feature is used */}
                    {hasEngagement && (
                        <div className="ui-who__block ui-who__wide">
                            <div className="ui-who__block-head">
                                <h3>How each feature is used</h3>
                                <span className="ui-who__note">The median is the middle person, so one heavy user doesn’t move it.</span>
                            </div>
                            <div className="ui-engage-wrap">
                                <table className="fx-table ui-engage">
                                    <thead>
                                        <tr>
                                            <th scope="col" className="ui-engage__feature">Feature</th>
                                            <th scope="col" className="is-num">People</th>
                                            <th scope="col" className="is-num">Opens</th>
                                            <th scope="col" className="is-num">
                                                <span className="ui-engage__th">Median per person<InfoTooltip text="Opens by the middle user of this feature. For Ask Nexa, questions." /></span>
                                            </th>
                                            <th scope="col" className="is-num">
                                                <span className="ui-engage__th">Heaviest user<InfoTooltip text="Opens by the single heaviest user, and their share of all this feature’s opens. Flagged when one person makes up half or more." /></span>
                                            </th>
                                            <th scope="col" className="ui-engage__back">
                                                <span className="ui-engage__th">Came back<InfoTooltip text="People who used it on 2 or more different days, as a share of its users." /></span>
                                            </th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {reach.map(f => {
                                            const concentrated = (f.top_user_share_pct ?? 0) >= CONCENTRATED_PCT && f.users > 1;
                                            return (
                                                <tr key={f.id}>
                                                    <th scope="row" title={f.label}>
                                                        <i className="fx-dot" style={{ background: colorFor(f.id) }} aria-hidden />
                                                        <span>{f.label}</span>
                                                    </th>
                                                    <td className="is-num">{fmtInt(f.users)}</td>
                                                    <td className="is-num">{f.opens === null ? '–' : fmtInt(f.opens)}</td>
                                                    <td className="is-num">{f.median_opens === null ? '–' : fmtNum(f.median_opens)}</td>
                                                    <td className="is-num">
                                                        {f.top_user_opens === null ? '–' : (
                                                            <span className={clsx('ui-engage__top', concentrated && 'is-flag')} title={concentrated ? `One person made ${fmtPct(f.top_user_share_pct ?? 0)} of all ${f.label} opens` : undefined}>
                                                                {concentrated && <span className="material-icons-round" aria-hidden>error_outline</span>}
                                                                {fmtInt(f.top_user_opens)}
                                                                {f.top_user_share_pct !== null && <small>{fmtPct(f.top_user_share_pct)}</small>}
                                                            </span>
                                                        )}
                                                    </td>
                                                    <td>
                                                        {f.repeat_users_pct === null ? '–' : (
                                                            <span className="ui-engage__back-cell" title={`${people(f.repeat_users ?? 0)} of ${fmtInt(f.users)} used it on 2+ days`}>
                                                                <span className="ui-engage__meter"><span style={{ width: `${Math.min(100, f.repeat_users_pct)}%`, background: colorFor(f.id) }} /></span>
                                                                <b>{fmtPct(f.repeat_users_pct)}</b>
                                                            </span>
                                                        )}
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    )}

                    {/* 3. Top combinations as an UpSet chart */}
                    {combos.length > 0 && (
                        <div className="ui-who__block ui-who__combos">
                            <div className="ui-who__block-head">
                                <h3>Most common combinations</h3>
                                <span className="ui-who__note">Each person is counted once, in the exact set of features they used.</span>
                            </div>
                            <div className="ui-upset-scroll">
                                <div className="ui-upset" style={{ ['--ui-upset-cols' as string]: combos.length }}>
                                    {/* bars */}
                                    <div className="ui-upset__corner" />
                                    {combos.map((c, i) => (
                                        <div
                                            key={`bar-${i}`}
                                            className="ui-upset__bar-cell"
                                            tabIndex={0}
                                            aria-label={`${comboName(c)}: ${people(c.users)} (${fmtPct(c.pct)})`}
                                            onMouseEnter={e => showTip(e.currentTarget, [['Combination', comboName(c)], ['People', `${fmtInt(c.users)} (${fmtPct(c.pct)})`]])}
                                            onFocus={e => showTip(e.currentTarget, [['Combination', comboName(c)], ['People', `${fmtInt(c.users)} (${fmtPct(c.pct)})`]])}
                                            onBlur={() => setTip(null)}
                                        >
                                            <span className="ui-upset__count">{fmtInt(c.users)}</span>
                                            <span className="ui-upset__bar" style={{ height: `${(c.users / maxCombo) * 100}%` }} />
                                        </div>
                                    ))}
                                    {/* matrix */}
                                    {matrixRows.map((row, r) => (
                                        <div key={row.id} className="ui-upset__row" style={{ gridRow: r + 2 }}>
                                            <span className="ui-upset__label" title={row.label}><i className="fx-dot" style={{ background: colorFor(row.id) }} aria-hidden />{row.label}</span>
                                            {combos.map((c, i) => {
                                                const on = c.features.includes(row.id);
                                                const idx = matrixRows.findIndex(m => c.features.includes(m.id));
                                                const last = matrixRows.length - 1 - [...matrixRows].reverse().findIndex(m => c.features.includes(m.id));
                                                return (
                                                    <span
                                                        key={i}
                                                        className={clsx('ui-upset__cell', on && 'is-on', r > idx && r <= last && 'has-line-up', r >= idx && r < last && 'has-line-down')}
                                                    >
                                                        <i style={on ? { background: colorFor(row.id) } : undefined} />
                                                    </span>
                                                );
                                            })}
                                        </div>
                                    ))}
                                </div>
                            </div>
                        </div>
                    )}
                </div>
            )}

            {total > 0 && hasAlsoUses && (
                <div className="ui-who__block ui-who__also">
                    <div className="ui-who__block-head">
                        <h3>Users of one feature who also use another</h3>
                        <span className="ui-who__note">Read across: of each row’s users, the share who also used the column. Not symmetric.</span>
                    </div>
                    <div className="ui-also-scroll">
                        <table className="ui-also">
                            <thead>
                                <tr>
                                    <th scope="col" className="ui-also__corner"><span>Users of ↓ also use →</span></th>
                                    {reach.map(col => (
                                        <th key={col.id} scope="col" className="ui-also__col" title={col.label}>
                                            <span><i className="fx-dot" style={{ background: colorFor(col.id) }} aria-hidden />{col.label}</span>
                                        </th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                {reach.map(row => (
                                    <tr key={row.id}>
                                        <th scope="row" className="ui-also__row" title={`${row.label}: ${people(row.users)}`}>
                                            <i className="fx-dot" style={{ background: colorFor(row.id) }} aria-hidden />
                                            <span>{row.label}</span>
                                            <small>{fmtInt(row.users)}</small>
                                        </th>
                                        {reach.map(col => {
                                            // also_uses never lists a feature with itself: the diagonal is all of its users.
                                            const self = col.id === row.id;
                                            const pair = self ? null : alsoPct.get(row.id)?.get(col.id);
                                            const pct = self ? 100 : pair?.pct ?? 0;
                                            const n = self ? row.users : pair?.users ?? 0;
                                            const rows: Array<[string, string]> = self
                                                ? [['Feature', row.label], ['People', `${fmtInt(n)} (100%)`]]
                                                : [
                                                    ['Of', `${people(row.users)} using ${row.label}`],
                                                    ['Also use ' + col.label, `${fmtInt(n)} (${fmtPct(pct)})`],
                                                ];
                                            return (
                                                <td
                                                    key={col.id}
                                                    className={clsx('ui-also__cell', pct >= 55 && 'is-dark', n === 0 && 'is-zero', self && 'is-self')}
                                                    style={{ ['--ui-also' as string]: (pct / 100).toFixed(3) }}
                                                    tabIndex={0}
                                                    aria-label={self ? `${row.label}: ${people(n)}, 100%` : `Of ${people(row.users)} using ${row.label}, ${fmtInt(n)} (${fmtPct(pct)}) also use ${col.label}`}
                                                    onMouseEnter={e => showTip(e.currentTarget, rows)}
                                                    onFocus={e => showTip(e.currentTarget, rows)}
                                                    onBlur={() => setTip(null)}
                                                >
                                                    {fmtPct(pct)}
                                                </td>
                                            );
                                        })}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    <div className="ui-also__legend" aria-hidden>
                        <span>0%</span><i /><span>100%</span>
                    </div>
                </div>
            )}

            {tip && (
                <div className="fx-tip is-fixed" role="tooltip" style={{ left: tip.x, top: tip.y - 8 }}>
                    {tip.rows.map(([label, value]) => (
                        <span key={label} className="fx-tip__row"><span>{label}:</span><b>{value}</b></span>
                    ))}
                </div>
            )}
        </section>
    );
}
