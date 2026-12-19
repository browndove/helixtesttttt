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

/** Tooltip lines, each a label and its value. */
type Tip = { x: number; y: number; rows: Array<[string, string]> };

/** 92.3%, 75%: one decimal unless it's a whole number. */
const fmtPct1 = (pct: number) => {
    const r = Math.round(pct * 10) / 10;
    return `${Number.isInteger(r) ? r : r.toFixed(1)}%`;
};

/**
 * Who uses what, from GET /feature-usage-metrics → feature_overlap:
 * 1. headline cards, 2. how many features people use (breadth[] bands),
 * 3. features used together (by_feature[].also_uses; the diagonal is the feature's own users),
 * 4. per-feature depth table. Rows keep the order by_feature[] is returned in.
 */
export function WhoUsesWhatPanel({ overlap, colorFor }: { overlap: FeatureOverlap; colorFor: (id: string) => string }) {
    const [tip, setTip] = useState<Tip | null>(null);
    const showTip = (el: HTMLElement, rows: Array<[string, string]>) => {
        const r = el.getBoundingClientRect();
        setTip({ x: r.left + r.width / 2, y: r.top, rows });
    };

    const total = overlap.users_with_any_feature;
    // Features someone used, in the order the backend returns them (a fixed order).
    const features = useMemo(() => overlap.by_feature.filter(f => f.users > 0), [overlap.by_feature]);
    const alsoBy = useMemo(() => new Map(features.map(f => [f.id, new Map(f.also_uses.map(a => [a.id, a]))])), [features]);
    const maxBreadth = Math.max(1, ...overlap.breadth.map(b => b.users));
    const hasDepth = features.some(f => f.opens !== null);
    const combos = useMemo(() => [...overlap.combinations].sort((x, y) => y.users - x.users), [overlap.combinations]);

    const dash = '–';
    const opensSub = [
        overlap.median_opens_per_user !== null ? 'median' : '',
        overlap.opens_per_user !== null ? `${fmtNum(overlap.opens_per_user)} average` : '',
    ].filter(Boolean).join(' · ');
    const headline: Array<{ label: string; value: string; sub?: string; info: string }> = [
        { label: 'People using features', value: fmtInt(total), info: 'Different people who used at least one Helix feature in this period. Each person counts once, so this isn’t the sum of each feature’s users.' },
        { label: 'Use 2+ features', value: fmtPct1(overlap.multi_feature_pct), sub: `(${people(overlap.multi_feature_users)})`, info: 'People who used two or more different features, as a share of everyone who used one.' },
        { label: 'Features per person', value: overlap.median_features_per_user === null ? dash : fmtNum(overlap.median_features_per_user), sub: '(median)', info: 'Different features used by the middle person. Half used this many or fewer.' },
        {
            label: 'Opens per person',
            value: overlap.median_opens_per_user === null ? (overlap.opens_per_user === null ? dash : fmtNum(overlap.opens_per_user)) : fmtNum(overlap.median_opens_per_user),
            sub: opensSub || undefined,
            info: 'Feature opens by the middle person; the average is pulled up by a few heavy users. For Ask Nexa, each question counts as an open.',
        },
    ];

    return (
        <section className="fx-panel fx-span-12 ui-who" aria-label="Who uses what" onMouseLeave={() => setTip(null)}>
            <header className="fx-panel__head">
                <div className="fx-panel__titles">
                    <h2>
                        Who uses what
                        <InfoTooltip text="Counts different people, across all features at once. Feature user counts can’t be added up, because the same person can use several features." />
                    </h2>
                    <p>How many people used Helix features, how many each person used, and which features go together.</p>
                </div>
            </header>

            {total === 0 || features.length === 0 ? (
                <div className="fx-panel__body"><p className="fx-empty">No one used a feature in this period.</p></div>
            ) : (
                <>
                    {/* 1. Headline cards */}
                    <dl className="ui-heads">
                        {headline.map(h => (
                            <div key={h.label}>
                                <dt>{h.label}<InfoTooltip text={h.info} /></dt>
                                <dd>{h.value}{h.sub && <small>{h.sub}</small>}</dd>
                            </div>
                        ))}
                    </dl>

                    <div className="ui-who__grid">
                        {/* 4. Per-feature depth */}
                        <div className="ui-who__block">
                            <div className="ui-who__block-head">
                                <h3>How each feature is used</h3>
                                <span className="ui-who__note">Medians use the middle person, so one heavy user doesn’t move them.</span>
                            </div>
                            {hasDepth ? (
                                <div className="ui-engage-wrap">
                                    <table className="fx-table ui-engage">
                                        <thead>
                                            <tr>
                                                <th scope="col" className="ui-engage__feature">Feature</th>
                                                <th scope="col" className="is-num">People</th>
                                                <th scope="col" className="is-num">
                                                    <span className="ui-engage__th">Opens<InfoTooltip text="Times the feature was opened. For Ask Nexa, questions asked." /></span>
                                                </th>
                                                <th scope="col" className="is-num">Median opens per user</th>
                                                <th scope="col" className="is-num">
                                                    <span className="ui-engage__th">Heaviest user’s share<InfoTooltip text="The share of this feature’s opens made by its single heaviest user. Flagged over 50%: one person drives most of its use." /></span>
                                                </th>
                                                <th scope="col" className="ui-engage__back">
                                                    <span className="ui-engage__th">Came back (2+ days)<InfoTooltip text="Users who used it on 2 or more different days, as a share of its users." /></span>
                                                </th>
                                                <th scope="col" className="is-num">Only uses this</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {features.map(f => {
                                                const share = f.top_user_share_pct;
                                                const concentrated = share !== null && share > CONCENTRATED_PCT && f.users > 1;
                                                return (
                                                    <tr key={f.id}>
                                                        <th scope="row" title={f.label}>
                                                            <i className="fx-dot" style={{ background: colorFor(f.id) }} aria-hidden />
                                                            <span>{f.label}</span>
                                                        </th>
                                                        <td className="is-num">{fmtInt(f.users)}</td>
                                                        <td className="is-num">{f.opens === null ? dash : fmtInt(f.opens)}</td>
                                                        <td className="is-num">{f.median_opens === null ? dash : fmtNum(f.median_opens)}</td>
                                                        <td className="is-num">
                                                            {share === null ? dash : (
                                                                <span
                                                                    className={clsx('ui-engage__top', concentrated && 'is-flag')}
                                                                    title={f.top_user_opens !== null ? `Their heaviest user opened it ${fmtInt(f.top_user_opens)} times` : undefined}
                                                                >
                                                                    {concentrated && <span className="material-icons-round" aria-hidden>error_outline</span>}
                                                                    {fmtPct1(share)}
                                                                </span>
                                                            )}
                                                        </td>
                                                        <td>
                                                            {f.repeat_users_pct === null ? dash : (
                                                                <span className="ui-engage__back-cell" title={`${people(f.repeat_users ?? 0)} of ${fmtInt(f.users)} used it on 2+ days`}>
                                                                    <span className="ui-engage__meter"><span style={{ width: `${Math.min(100, f.repeat_users_pct)}%`, background: colorFor(f.id) }} /></span>
                                                                    <b>{fmtPct1(f.repeat_users_pct)}</b>
                                                                </span>
                                                            )}
                                                        </td>
                                                        <td className="is-num">{fmtInt(f.only_this)}</td>
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                            ) : (
                                <p className="fx-empty">Depth figures aren’t available for this period.</p>
                            )}
                        </div>

                        {/* 2. How many features people use */}
                        <div className="ui-who__block ui-who__perperson">
                            <div className="ui-who__block-head">
                                <h3>How many features people use</h3>
                            </div>
                            {overlap.breadth.length > 0 ? (
                                <>
                                    <div className="ui-hist ui-hist--bands" role="list" style={{ ['--ui-hist-n' as string]: overlap.breadth.length }}>
                                        {overlap.breadth.map(b => {
                                            const name = `${b.label} feature${b.max === 1 ? '' : 's'}`;
                                            const rows: Array<[string, string]> = [['Used', name], ['People', `${fmtInt(b.users)} (${fmtPct1(b.pct)})`]];
                                            return (
                                                <div
                                                    key={b.label}
                                                    className="ui-hist__col"
                                                    role="listitem"
                                                    tabIndex={0}
                                                    aria-label={`${people(b.users)} (${fmtPct1(b.pct)}) used ${name}`}
                                                    onMouseEnter={e => showTip(e.currentTarget.querySelector('.ui-hist__bar') as HTMLElement || e.currentTarget, rows)}
                                                    onFocus={e => showTip(e.currentTarget, rows)}
                                                    onBlur={() => setTip(null)}
                                                >
                                                    <span className="ui-hist__plot">
                                                        <span className="ui-hist__value">{fmtInt(b.users)}<small>{fmtPct1(b.pct)}</small></span>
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
                                <p className="fx-empty">Not available for this period.</p>
                            )}
                        </div>
                    </div>

                    {/* 3. Features used together */}
                    <div className="ui-who__block ui-who__also">
                        <div className="ui-who__block-head">
                            <h3>Features used together</h3>
                            <span className="ui-who__note">Read across a row: of that feature’s users, the share who also use the column’s feature. Not symmetric.</span>
                        </div>
                        <div className="ui-also-scroll">
                            <table className="ui-also">
                                <thead>
                                    <tr>
                                        <th scope="col" className="ui-also__corner"><span>Users of ↓ also use →</span></th>
                                        {features.map(col => (
                                            <th key={col.id} scope="col" className="ui-also__col" title={col.label}>
                                                <span><i className="fx-dot" style={{ background: colorFor(col.id) }} aria-hidden />{col.label}</span>
                                            </th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {features.map(row => (
                                        <tr key={row.id}>
                                            <th scope="row" className="ui-also__row" title={`${row.label}: ${people(row.users)}`}>
                                                <i className="fx-dot" style={{ background: colorFor(row.id) }} aria-hidden />
                                                <span>{row.label}</span>
                                                <small>{fmtInt(row.users)}</small>
                                            </th>
                                            {features.map(col => {
                                                // also_uses never lists a feature with itself: the diagonal is all of its users.
                                                const self = col.id === row.id;
                                                const pair = self ? null : alsoBy.get(row.id)?.get(col.id);
                                                const pct = self ? 100 : pair?.pct ?? 0; // a missing pair is 0, not "no data"
                                                const n = self ? row.users : pair?.users ?? 0;
                                                const text = self
                                                    ? `All ${fmtInt(n)} ${row.label} users (100%)`
                                                    : `${fmtInt(n)} of ${fmtInt(row.users)} ${row.label} users (${fmtPct1(pct)}) also use ${col.label}`;
                                                return (
                                                    <td
                                                        key={col.id}
                                                        className={clsx('ui-also__cell', !self && pct >= 55 && 'is-dark', !self && n === 0 && 'is-zero', self && 'is-self')}
                                                        style={self ? undefined : { ['--ui-also' as string]: (pct / 100).toFixed(3) }}
                                                        tabIndex={0}
                                                        aria-label={text}
                                                        onMouseEnter={e => showTip(e.currentTarget, [['', text]])}
                                                        onFocus={e => showTip(e.currentTarget, [['', text]])}
                                                        onBlur={() => setTip(null)}
                                                    >
                                                        {self ? <>100%<small>{fmtInt(n)}</small></> : fmtPct(pct)}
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
                            <span className="ui-also__legend-self"><b>100%</b> on the diagonal: all of that feature’s users (count below)</span>
                        </div>
                    </div>

                    {combos.length > 0 && (
                        <details className="ui-who__block ui-who__details">
                            <summary>Exact feature combinations ({fmtInt(combos.length)})</summary>
                            <p className="ui-who__note">Each person is counted once, in the exact set of features they used. With few people most sets have one person, so this is a list, not a chart.</p>
                            <div className="ui-engage-wrap">
                                <table className="fx-table ui-combos">
                                    <thead>
                                        <tr><th scope="col">Features used</th><th scope="col" className="is-num">People</th><th scope="col" className="is-num">Share</th></tr>
                                    </thead>
                                    <tbody>
                                        {combos.map(c => (
                                            <tr key={c.features.join('+')}>
                                                <td>{c.labels.join(' + ')}</td>
                                                <td className="is-num">{fmtInt(c.users)}</td>
                                                <td className="is-num">{fmtPct1(c.pct)}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </details>
                    )}
                </>
            )}

            {tip && (
                <div className="fx-tip is-fixed" role="tooltip" style={{ left: tip.x, top: tip.y - 8 }}>
                    {tip.rows.map(([label, value]) => (
                        <span key={label + value} className="fx-tip__row">{label && <span>{label}:</span>}<b>{value}</b></span>
                    ))}
                </div>
            )}
        </section>
    );
}
