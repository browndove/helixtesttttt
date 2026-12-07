'use client';

import { useMemo, useState } from 'react';
import clsx from 'clsx';
import InfoTooltip from '@/components/info-tooltip';
import { fmtCount } from '@/components/internal-downloads/DownloadsWidgets';
import type { ActiveUsers, FeatureOverlap, OverlapPair } from './usage-insights';
import './usage-insights.css';

/* Sequential blue ramp (light → dark), one hue for magnitude. Dark mode runs it the other way so
   0% recedes into the dark surface. */
const RAMP = ['#cde2fb', '#9ec5f4', '#6da7ec', '#3987e5', '#256abf', '#184f95', '#0d366b'];

function rampColor(pct: number, isDark: boolean): { bg: string; ink: string } {
    const clamped = Math.max(0, Math.min(100, pct));
    const step = Math.min(RAMP.length - 1, Math.floor((clamped / 100) * RAMP.length));
    const ramp = isDark ? [...RAMP].reverse() : RAMP;
    const darkCell = isDark ? step < 4 : step >= 3;
    return { bg: ramp[step], ink: darkCell ? '#ffffff' : '#0d2b52' };
}

const fmtPct = (pct: number) => `${Math.round(pct)}%`;
const people = (n: number) => `${fmtCount(n)} ${n === 1 ? 'person' : 'people'}`;

/* ── Headcount cards (active_users) ─────────────────────────── */

export function HeadcountCards({ active, to }: { active: ActiveUsers; to: string }) {
    const endLabel = useMemo(() => {
        const d = to ? new Date(to) : null;
        if (!d || Number.isNaN(d.getTime())) return 'the end of the selected period';
        // `to` is an exclusive end; the window ends the day before.
        const end = new Date(d.getTime() - 1);
        return end.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    }, [to]);

    const cards = [
        {
            key: 'wau',
            label: 'Weekly active (WAU)',
            value: active.weekly_active_users,
            hint: `7 days to ${endLabel}`,
            info: 'Different people who opened or signed in to the mobile app in the 7 days ending on the last day you picked. Someone who opens it 40 times counts once. Web admin sign-ins don’t count.',
        },
        {
            key: 'mau',
            label: 'Monthly active (MAU)',
            value: active.monthly_active_users,
            hint: `30 days to ${endLabel}`,
            info: 'Different people who opened or signed in to the mobile app in the 30 days ending on the last day you picked. It doesn’t depend on where the period starts. Web admin sign-ins don’t count.',
        },
        {
            key: 'peak',
            label: 'Peak at once',
            value: active.peak_concurrent_users,
            hint: 'Busiest single hour (UTC)',
            info: 'The most different people active in any one hour of the period: app opened, in the foreground, or a mobile sign-in.',
        },
        {
            key: 'clinical',
            label: 'Clinical tool users',
            value: active.clinical_tool_users,
            hint: 'In the selected period',
            info: 'Different people who opened at least one clinical tool: guidelines/STGs, medicines, calculators, converters, protocols, or asked Nexa.',
        },
    ];

    return (
        <section className="ui-headcount" aria-label="Headcounts">
            <div className="ui-headcount__title">
                <h3>People using the mobile app</h3>
                <p>Distinct people, counted once however often they open the app.</p>
            </div>
            <div className="ui-headcount__grid" role="list">
                {cards.map(card => (
                    <article key={card.key} className="fu-kpi ui-headcount__card" role="listitem">
                        <div className="fu-kpi__top">
                            <span className="fu-kpi__label">{card.label}</span>
                            <InfoTooltip text={card.info} />
                        </div>
                        <strong className="fu-kpi__value">{card.value === null ? '—' : fmtCount(card.value)}</strong>
                        <span className="ui-headcount__hint">{card.value === null ? 'Not reported for this period' : card.hint}</span>
                    </article>
                ))}
            </div>
        </section>
    );
}

/* ── Feature overlap (feature_overlap) ─────────────────────── */

type FeatureRef = { id: string; label: string; unique_users: number };

type Cell = { row: FeatureRef; col: FeatureRef; pct: number; both: number; rowUsers: number } | null;

export function FeatureOverlapPanel({
    overlap,
    features,
    isDark,
}: {
    overlap: FeatureOverlap;
    /** Features in the page's order; the heatmap keeps it. */
    features: FeatureRef[];
    isDark: boolean;
}) {
    const [hover, setHover] = useState<{ cell: NonNullable<Cell>; x: number; y: number } | null>(null);

    const pairByKey = useMemo(() => {
        const map = new Map<string, OverlapPair>();
        for (const p of overlap.pairs) {
            map.set(`${p.a}|${p.b}`, p);
            map.set(`${p.b}|${p.a}`, p);
        }
        return map;
    }, [overlap.pairs]);

    // Only features someone used (or that appear in a pair), in the page's order.
    const axis = useMemo(() => {
        const inPairs = new Set(overlap.pairs.flatMap(p => [p.a, p.b]));
        const known = features.filter(f => f.unique_users > 0 || inPairs.has(f.id));
        const knownIds = new Set(known.map(f => f.id));
        // Pair features the page doesn't list still get a row, after the known ones.
        const extra: FeatureRef[] = [];
        for (const p of overlap.pairs) {
            for (const [id, label, users] of [[p.a, p.a_label, p.a_users], [p.b, p.b_label, p.b_users]] as const) {
                if (!knownIds.has(id) && !extra.some(f => f.id === id)) extra.push({ id, label, unique_users: users });
            }
        }
        return [...known, ...extra];
    }, [features, overlap.pairs]);

    const cellFor = (row: FeatureRef, col: FeatureRef): Cell => {
        const pair = pairByKey.get(`${row.id}|${col.id}`);
        if (!pair) return null;
        const rowIsA = pair.a === row.id;
        return {
            row,
            col,
            pct: rowIsA ? pair.a_also_b_pct : pair.b_also_a_pct,
            both: pair.both,
            rowUsers: rowIsA ? pair.a_users : pair.b_users,
        };
    };

    const topPairs = useMemo(
        () => [...overlap.pairs].filter(p => p.both > 0).sort((x, y) => y.both - x.both || y.overlap_pct - x.overlap_pct).slice(0, 5),
        [overlap.pairs],
    );
    const maxPerUser = Math.max(1, ...overlap.features_per_user.map(r => r.users));
    const tooltipText = (c: NonNullable<Cell>) =>
        `${fmtCount(c.both)} of ${fmtCount(c.rowUsers)} ${c.row.label} users also used ${c.col.label} (${fmtPct(c.pct)})`;

    return (
        <section className="fu-panel ui-overlap" aria-label="How features overlap">
            <header className="fu-panel__head">
                <div className="min-w-0">
                    <div className="fu-panel__title-row">
                        <h3 className="fu-panel__title">How features overlap</h3>
                        <InfoTooltip text="Feature user counts are counted separately, so they can’t be added up: the same person can use several features. This shows how much the groups overlap." />
                    </div>
                    <p className="fu-panel__subtitle">Of each feature’s users (row), the share who also used another feature (column).</p>
                </div>
            </header>

            <div className="ui-overlap__headline">
                <strong>{fmtCount(overlap.users_with_any_feature)}</strong>
                <span>{overlap.users_with_any_feature === 1 ? 'person' : 'people'} used at least one feature</span>
            </div>

            <div className="ui-overlap__layout">
                <div className="ui-overlap__heat-wrap">
                    {axis.length < 2 || overlap.pairs.length === 0 ? (
                        <p className="ui-overlap__empty">Not enough feature use in this period to compare features.</p>
                    ) : (
                        <>
                            <div className="ui-heat-scroll">
                                <table className="ui-heat" aria-label="Feature overlap heatmap">
                                    <thead>
                                        <tr>
                                            <th scope="col" className="ui-heat__corner">
                                                <span>Users of ↓ who also used →</span>
                                            </th>
                                            {axis.map(col => (
                                                <th key={col.id} scope="col" className="ui-heat__col"><span title={col.label}>{col.label}</span></th>
                                            ))}
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {axis.map(row => (
                                            <tr key={row.id}>
                                                <th scope="row" className="ui-heat__row" title={row.label}>
                                                    <span>{row.label}</span>
                                                    <small>{fmtCount(row.unique_users)}</small>
                                                </th>
                                                {axis.map(col => {
                                                    if (col.id === row.id) {
                                                        return <td key={col.id} className="ui-heat__cell is-diag" aria-label={`${row.label} (same feature)`} />;
                                                    }
                                                    const cell = cellFor(row, col);
                                                    if (!cell) {
                                                        return <td key={col.id} className="ui-heat__cell is-empty" aria-label={`${row.label} and ${col.label}: no data`}>·</td>;
                                                    }
                                                    const { bg, ink } = rampColor(cell.pct, isDark);
                                                    const show = (el: HTMLElement) => {
                                                        const r = el.getBoundingClientRect();
                                                        setHover({ cell, x: r.left + r.width / 2, y: r.top });
                                                    };
                                                    return (
                                                        <td
                                                            key={col.id}
                                                            className="ui-heat__cell"
                                                            style={{ background: bg, color: ink }}
                                                            tabIndex={0}
                                                            aria-label={tooltipText(cell)}
                                                            onMouseEnter={e => show(e.currentTarget)}
                                                            onFocus={e => show(e.currentTarget)}
                                                            onMouseLeave={() => setHover(null)}
                                                            onBlur={() => setHover(null)}
                                                        >
                                                            {fmtPct(cell.pct)}
                                                        </td>
                                                    );
                                                })}
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                            <div className="ui-heat__legend" aria-hidden>
                                <span>0%</span>
                                <span
                                    className="ui-heat__legend-bar"
                                    style={{ background: `linear-gradient(90deg, ${(isDark ? [...RAMP].reverse() : RAMP).join(', ')})` }}
                                />
                                <span>100%</span>
                                <span className="ui-heat__legend-note">100% = every user of the row feature also used the column feature</span>
                            </div>
                        </>
                    )}
                </div>

                <aside className="ui-overlap__side">
                    <div className="ui-overlap__block">
                        <h4>Most common pairs</h4>
                        {topPairs.length === 0 ? (
                            <p className="ui-overlap__empty">No one used two features together.</p>
                        ) : (
                            <ol className="ui-pairs">
                                {topPairs.map(p => (
                                    <li key={`${p.a}|${p.b}`}>
                                        <span className="ui-pairs__names">{p.a_label} + {p.b_label}</span>
                                        <span className="ui-pairs__value">{people(p.both)}</span>
                                    </li>
                                ))}
                            </ol>
                        )}
                    </div>

                    {overlap.features_per_user.length > 0 && (
                        <div className="ui-overlap__block">
                            <h4>How many features each person uses</h4>
                            <div className="ui-peruser" role="list">
                                {overlap.features_per_user.map(row => (
                                    <div
                                        key={row.features}
                                        className="ui-peruser__row"
                                        role="listitem"
                                        title={`${people(row.users)} used ${row.features} feature${row.features === 1 ? '' : 's'}`}
                                    >
                                        <span className="ui-peruser__label">{row.features} feature{row.features === 1 ? '' : 's'}</span>
                                        <span className="ui-peruser__track">
                                            <span className="ui-peruser__bar" style={{ width: `${Math.max(2, (row.users / maxPerUser) * 100)}%` }} />
                                        </span>
                                        <span className="ui-peruser__value">{fmtCount(row.users)}</span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {overlap.only.some(o => o.users > 0) && (
                        <div className="ui-overlap__block">
                            <h4>Used only one feature</h4>
                            <ul className="ui-pairs">
                                {overlap.only.filter(o => o.users > 0).sort((x, y) => y.users - x.users).slice(0, 5).map(o => (
                                    <li key={o.id}>
                                        <span className="ui-pairs__names">Only {o.label}</span>
                                        <span className="ui-pairs__value">{people(o.users)}</span>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                </aside>
            </div>

            {hover && (
                <div
                    className={clsx('ui-heat__tip')}
                    role="tooltip"
                    style={{ left: hover.x, top: hover.y }}
                >
                    {tooltipText(hover.cell)}
                </div>
            )}
        </section>
    );
}
