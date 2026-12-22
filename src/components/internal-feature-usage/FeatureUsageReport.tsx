'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import InfoTooltip from '@/components/info-tooltip';
import type { FeatureUsageDay, FeatureUsageMetrics, FeatureUsageRow } from '@/lib/feature-usage-metrics';
import type { UsageInsights } from './usage-insights';
import { headcountKpis, niceTicks, WhoUsesWhatPanel } from './UsageInsights';
import type { FeatureUsagePdfData } from './feature-usage-pdf';
import './feature-usage.css';

/**
 * Dashboard body of the internal Feature usage page on one 12-column grid: a hero KPI row,
 * the daily chart beside top features, then the supporting panels (all features, opens per
 * person, Helix AI, overlap). Data loading and the filter header stay in FeatureUsageMetricsPage.
 */

export type FeatureUsageSummary = {
    totalOpens: number;
    avgDau: number;
    uniqueUsers: number;
    stickiness: number;
    adoptionRate: number;
    opensPerUser: number;
    usersTrend: number | null;
    minutesTrend: number | null;
};

const fmtInt = (n: number) => (Number.isFinite(n) ? Math.round(n).toLocaleString() : '0');
const fmtOne = (n: number) => (Number.isFinite(n) ? (Math.round(n * 10) / 10).toLocaleString() : '0');
const people = (n: number) => `${fmtInt(n)} ${Math.round(n) === 1 ? 'person' : 'people'}`;

function fmtMinutes(n: number): string {
    if (!Number.isFinite(n) || n <= 0) return '0m';
    const total = Math.round(n);
    const h = Math.floor(total / 60);
    const m = total % 60;
    if (h === 0) return `${m}m`;
    return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

function parseDay(day: string): Date | null {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(day);
    if (!m) return null;
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function dayLabel(day: string, withWeekday = false): string {
    const d = parseDay(day);
    if (!d) return day;
    return d.toLocaleDateString(undefined, withWeekday
        ? { weekday: 'short', day: 'numeric', month: 'short' }
        : { day: 'numeric', month: 'short' });
}

/* ── Small pieces ───────────────────────────────────────────── */

function Delta({ value }: { value: number | null | undefined }) {
    if (value == null || !Number.isFinite(value)) return null;
    const rounded = Math.round(value);
    const dir = rounded > 0 ? 'up' : rounded < 0 ? 'down' : 'flat';
    return (
        <span
            className={clsx('fx-delta', `is-${dir}`)}
            title="Second half of the period compared with the first half"
        >
            {dir !== 'flat' && (
                <svg width="9" height="9" viewBox="0 0 10 10" aria-hidden>
                    <path d={dir === 'up' ? 'M5 1.5 9 8H1z' : 'M5 8.5 1 2h8z'} fill="currentColor" />
                </svg>
            )}
            <span>{Math.abs(rounded)}%</span>
            <span className="fx-sr">{dir === 'up' ? 'up' : dir === 'down' ? 'down' : 'no change'} in the second half of the period</span>
        </span>
    );
}

/** Tiny trend line for a KPI card; decorative, the chart below carries the detail. */
function Sparkline({ values }: { values: number[] }) {
    if (values.length < 2) return null;
    const w = 96;
    const h = 28;
    const max = Math.max(1, ...values);
    const pts = values.map((v, i) => `${((i / (values.length - 1)) * w).toFixed(1)},${(h - 2 - (v / max) * (h - 4)).toFixed(1)}`);
    return (
        <svg className="fx-spark" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden>
            <polyline points={pts.join(' ')} />
        </svg>
    );
}

/* ── Daily chart (one series, one axis) ─────────────────────── */

const CHART_H = 280;
const PAD = { top: 22, right: 16, bottom: 26, left: 40 };

function axisTicks(max: number, kind: 'count' | 'minutes'): number[] {
    const steps = kind === 'minutes'
        ? [5, 10, 15, 30, 60, 120, 240, 480, 960]
        : [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000, 10000];
    const raw = Math.max(max, kind === 'minutes' ? 20 : 4) / 4;
    const step = steps.find(s => s >= raw) ?? Math.ceil(raw);
    const top = Math.max(step, Math.ceil(max / step) * step);
    const out: number[] = [];
    for (let v = 0; v <= top + 1e-9; v += step) out.push(v);
    return out;
}

function DailyChart({ days, measure, average }: {
    days: FeatureUsageDay[];
    measure: 'users' | 'minutes';
    average: number;
}) {
    const hostRef = useRef<HTMLDivElement>(null);
    const [width, setWidth] = useState(0);
    const [active, setActive] = useState<number | null>(null);

    useEffect(() => {
        const el = hostRef.current;
        if (!el) return;
        const ro = new ResizeObserver(entries => setWidth(Math.round(entries[0].contentRect.width)));
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    const values = days.map(d => (measure === 'users' ? d.users : d.avg_active_minutes));
    const n = values.length;
    const ticks = axisTicks(Math.max(0, ...values, average), measure === 'users' ? 'count' : 'minutes');
    const yMax = ticks[ticks.length - 1] || 1;
    const iw = Math.max(0, width - PAD.left - PAD.right);
    const ih = CHART_H - PAD.top - PAD.bottom;
    const x = (i: number) => (n <= 1 ? PAD.left + iw / 2 : PAD.left + (i / (n - 1)) * iw);
    const y = (v: number) => PAD.top + ih - (v / yMax) * ih;
    const fmtAxis = (v: number) => (measure === 'minutes' ? fmtMinutes(v) : fmtInt(v));
    const fmtValue = (v: number) => (measure === 'minutes' ? `${fmtMinutes(v)} per person` : people(v));

    const line = values.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
    const area = n > 1 ? `${line} L${x(n - 1).toFixed(1)},${y(0)} L${x(0).toFixed(1)},${y(0)} Z` : '';

    // Label every k-th day, anchored on the latest one so the end of the window is always named.
    const every = Math.max(1, Math.ceil((n - 1) / Math.max(1, Math.floor(iw / 84))));
    const labelIdx = values.map((_, i) => i).filter(i => (n - 1 - i) % every === 0);

    const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
        if (n === 0 || iw <= 0) return;
        const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
        const i = n <= 1 ? 0 : Math.round(((px - PAD.left) / iw) * (n - 1));
        setActive(Math.max(0, Math.min(n - 1, i)));
    };

    const showAvg = average > 0 && n > 1;
    const peak = n > 1 ? values.indexOf(Math.max(...values)) : -1;
    const peakAnchor = peak <= 0 ? 'start' : peak === n - 1 ? 'end' : 'middle';
    const tipLeft = active == null ? 0 : Math.max(110, Math.min(width - 110, x(active)));
    // Small point markers, only while the days are far enough apart to read as separate marks.
    const showPoints = n > 1 && iw / (n - 1) >= 12;
    const label = measure === 'users' ? 'Active people per day' : 'Minutes in the app per person, per day';

    return (
        <div className="fx-chart" ref={hostRef}>
            {width > 0 && (
                <svg
                    width={width}
                    height={CHART_H}
                    role="img"
                    aria-label={`${label}. ${days.map(d => `${dayLabel(d.day)}: ${fmtValue(measure === 'users' ? d.users : d.avg_active_minutes)}`).join('; ')}`}
                    onPointerMove={onMove}
                    onPointerLeave={() => setActive(null)}
                >
                    {ticks.map(t => (
                        <g key={t}>
                            <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} className={clsx('fx-chart__grid', t === 0 && 'is-base')} />
                            <text x={PAD.left - 7} y={y(t)} dy="0.32em" textAnchor="end" className="fx-chart__tick">{fmtAxis(t)}</text>
                        </g>
                    ))}

                    {labelIdx.map(i => (
                        <text
                            key={i}
                            x={x(i)}
                            y={CHART_H - 8}
                            textAnchor={n > 1 && i === 0 ? 'start' : n > 1 && i === n - 1 ? 'end' : 'middle'}
                            className="fx-chart__tick"
                        >
                            {dayLabel(days[i].day)}
                        </text>
                    ))}

                    {area && <path d={area} className="fx-chart__area" />}

                    {showAvg && (
                        <g>
                            <line x1={PAD.left} x2={width - PAD.right} y1={y(average)} y2={y(average)} className="fx-chart__avg" />
                            <text x={width - PAD.right} y={y(average) - 7} textAnchor="end" className="fx-chart__avg-label">
                                Average {measure === 'minutes' ? fmtMinutes(average) : fmtOne(average)}
                            </text>
                        </g>
                    )}

                    {n > 1
                        ? <path d={line} className="fx-chart__line" />
                        : n === 1 && <circle cx={x(0)} cy={y(values[0])} r={3.5} className="fx-chart__dot" />}

                    {showPoints && values.map((v, i) => (
                        <circle key={i} cx={x(i)} cy={y(v)} r={2.5} className="fx-chart__pt" />
                    ))}

                    {peak >= 0 && values[peak] > 0 && active == null && (
                        <g>
                            <circle cx={x(peak)} cy={y(values[peak])} r={3.5} className="fx-chart__dot" />
                            <text x={x(peak)} y={y(values[peak]) - 8} textAnchor={peakAnchor} className="fx-chart__peak">
                                {measure === 'minutes' ? fmtMinutes(values[peak]) : fmtInt(values[peak])}
                            </text>
                        </g>
                    )}

                    {active != null && (
                        <g>
                            <line x1={x(active)} x2={x(active)} y1={PAD.top} y2={y(0)} className="fx-chart__cross" />
                            <circle cx={x(active)} cy={y(values[active])} r={4} className="fx-chart__dot" />
                        </g>
                    )}
                </svg>
            )}
            {active != null && days[active] && (
                <div className="fx-tip" role="status" style={{ left: tipLeft, top: y(values[active]) - 12 }}>
                    <span className="fx-tip__row"><span>Day:</span><b>{dayLabel(days[active].day, true)}</b></span>
                    <span className="fx-tip__row">
                        <span>{measure === 'users' ? 'Active people:' : 'Time in app:'}</span>
                        <b>{measure === 'users' ? fmtInt(values[active]) : fmtValue(values[active])}</b>
                    </span>
                </div>
            )}
        </div>
    );
}

/* ── Top features: share of opens (part to whole) ───────────── */

type Segment = { id: string; label: string; value: number; color: string | null };

function TopFeatures({ features, total, colorFor }: {
    features: FeatureUsageRow[];
    total: number;
    colorFor: (id: string) => string;
}) {
    const segments = useMemo<Segment[]>(() => {
        const sorted = [...features].filter(f => f.event_count > 0).sort((a, b) => b.event_count - a.event_count);
        const named = sorted.slice(0, 6);
        const rest = sorted.slice(named.length);
        const out: Segment[] = named.map(f => ({ id: f.id, label: f.label, value: f.event_count, color: colorFor(f.id) }));
        if (rest.length === 1) {
            out.push({ id: rest[0].id, label: rest[0].label, value: rest[0].event_count, color: colorFor(rest[0].id) });
        } else if (rest.length > 1) {
            out.push({
                id: '__other',
                label: `${rest.length} other features`,
                value: rest.reduce((sum, f) => sum + f.event_count, 0),
                color: null,
            });
        }
        return out;
    }, [features, colorFor]);

    const pct = (v: number) => {
        const p = (v / total) * 100;
        return p > 0 && p < 1 ? '<1%' : `${Math.round(p)}%`;
    };

    if (segments.length === 0) return <p className="fx-empty">No feature was opened in this period.</p>;

    return (
        <div className="fx-top">
            <div className="fx-top__bar" role="img" aria-label={`Share of opens: ${segments.map(s => `${s.label} ${pct(s.value)}`).join(', ')}`}>
                {segments.map(s => (
                    <span
                        key={s.id}
                        className={clsx('fx-top__seg', !s.color && 'is-other')}
                        style={{ flexGrow: s.value, background: s.color ?? undefined }}
                        title={`${s.label}: ${fmtInt(s.value)} opens (${pct(s.value)})`}
                    />
                ))}
            </div>
            <ol className="fx-top__list">
                <li className="fx-top__cols" aria-hidden>
                    <span />
                    <span>Feature</span>
                    <span>Opens</span>
                    <span>Share</span>
                </li>
                {segments.map(s => (
                    <li key={s.id}>
                        <i className={clsx('fx-dot', !s.color && 'is-other')} style={{ background: s.color ?? undefined }} aria-hidden />
                        <span className="fx-top__name">{s.label}</span>
                        <span className="fx-top__opens">{fmtInt(s.value)}</span>
                        <span className="fx-top__pct">{pct(s.value)}</span>
                    </li>
                ))}
            </ol>
        </div>
    );
}

/* ── Dashboard ──────────────────────────────────────────────── */

type SortKey = 'label' | 'people' | 'opens' | 'ratio';

/** Rows the features table shows before "Show all". */
const TABLE_TOP = 8;

type Kpi = { key: string; label: string; value: string; foot: React.ReactNode; footText: string; info?: string; trend?: number | null };

export default function FeatureUsageReport({
    metrics,
    insights,
    features,
    colorFor,
    summary,
    busy = false,
    onPdfData,
}: {
    metrics: FeatureUsageMetrics;
    insights: UsageInsights | null;
    /** Features after the page's feature filter. */
    features: FeatureUsageRow[];
    colorFor: (id: string) => string;
    summary: FeatureUsageSummary;
    /** A refetch is in flight; the previous numbers stay on screen, dimmed. */
    busy?: boolean;
    /** Receives the data behind the on-screen report, for the page's "Export PDF". */
    onPdfData?: (data: FeatureUsagePdfData) => void;
}) {
    const [measure, setMeasure] = useState<'users' | 'minutes'>('users');
    const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'opens', dir: 'desc' });
    const [showAllRows, setShowAllRows] = useState(false);

    const byDay = metrics.daily_active_users.by_day;
    const active = insights?.active_users ?? null;
    const overlap = insights?.feature_overlap ?? null;
    const ask = metrics.ask_helix;
    const usedCount = features.filter(f => f.event_count > 0).length;
    const totalOpens = summary.totalOpens;
    const share = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : '0%');

    const kpis = useMemo<Kpi[]>(() => {
        const out: Kpi[] = [];
        if (active) {
            const meta = new Map(headcountKpis(active, metrics.to).map(h => [h.key, h]));
            const mau = active.monthly_active_users;
            const wau = active.weekly_active_users;
            const clinical = active.clinical_tool_users;
            const push = (key: string, value: number | null, foot: React.ReactNode, footText: string) => {
                const h = meta.get(key);
                if (!h) return;
                out.push({
                    key, label: h.label, info: h.info,
                    value: value === null ? '–' : fmtInt(value),
                    foot: value === null ? 'Not reported' : foot,
                    footText: value === null ? 'Not reported' : footText,
                });
            };
            push('mau', mau, meta.get('mau')?.hint, meta.get('mau')?.hint ?? '');
            push('wau', wau,
                mau ? <><b>{share(wau ?? 0, mau)}</b> of monthly active</> : meta.get('wau')?.hint,
                mau ? `${share(wau ?? 0, mau)} of monthly active` : meta.get('wau')?.hint ?? '');
            push('peak', active.peak_concurrent_users, 'Busiest single hour', 'Busiest single hour');
            push('clinical', clinical,
                summary.uniqueUsers > 0 ? <><b>{share(clinical ?? 0, summary.uniqueUsers)}</b> of active users</> : 'In the selected period',
                summary.uniqueUsers > 0 ? `${share(clinical ?? 0, summary.uniqueUsers)} of active users` : 'In the selected period');
        } else {
            out.push({ key: 'unique', label: 'Active users', value: fmtInt(summary.uniqueUsers), foot: 'In the selected period', footText: 'In the selected period' });
            out.push({ key: 'dau', label: 'Active on a typical day', value: fmtOne(summary.avgDau), foot: 'Average per day', footText: 'Average per day', trend: summary.usersTrend });
        }
        // Whole-window figures from feature_overlap, unless the feature filter narrows the page.
        const allFeatures = features.length === metrics.features.length;
        if (overlap && allFeatures && overlap.opens !== null && overlap.opens_per_user !== null) {
            out.push({
                key: 'opens',
                label: 'Feature opens',
                info: 'Screen opens across all features, with Ask Nexa counted as questions. Per person divides by the people who used at least one feature. The median is the middle person, so one heavy user doesn’t move it.',
                value: fmtInt(overlap.opens),
                foot: overlap.median_opens_per_user !== null
                    ? <><b>{fmtOne(overlap.median_opens_per_user)}</b> typical, <b>{fmtOne(overlap.opens_per_user)}</b> average per person</>
                    : <><b>{fmtOne(overlap.opens_per_user)}</b> per person who used a feature</>,
                footText: overlap.median_opens_per_user !== null
                    ? `${fmtOne(overlap.median_opens_per_user)} typical · ${fmtOne(overlap.opens_per_user)} average per person`
                    : `${fmtOne(overlap.opens_per_user)} per person who used a feature`,
            });
        } else {
            out.push({
                key: 'opens',
                label: 'Feature opens',
                value: fmtInt(summary.totalOpens),
                foot: <><b>{fmtOne(summary.opensPerUser)}</b> per active person</>,
                footText: `${fmtOne(summary.opensPerUser)} per active person`,
            });
        }
        out.push({
            key: 'ask',
            label: 'Helix AI questions',
            value: fmtInt(ask.question_count),
            foot: <>From <b>{people(ask.unique_users)}</b></>,
            footText: `From ${people(ask.unique_users)}`,
        });
        return out;
    }, [active, metrics.to, metrics.features.length, features.length, overlap, summary, ask]);

    const peakDay = useMemo(() => {
        if (byDay.length === 0) return null;
        return byDay.reduce((best, d) => (d.users > best.users ? d : best), byDay[0]);
    }, [byDay]);

    const maxPeople = Math.max(0, ...features.map(f => f.unique_users));
    const peopleBase = Math.max(summary.uniqueUsers, maxPeople, 1);

    const rows = useMemo(() => {
        const list = features.map(f => ({ ...f, ratio: f.unique_users > 0 ? f.event_count / f.unique_users : 0 }));
        const dir = sort.dir === 'asc' ? 1 : -1;
        const pick = (r: typeof list[number]) => (sort.key === 'opens' ? r.event_count : sort.key === 'people' ? r.unique_users : r.ratio);
        return list.sort((a, b) => {
            if (sort.key === 'label') return a.label.localeCompare(b.label) * dir;
            return (pick(a) - pick(b)) * dir || b.event_count - a.event_count || a.label.localeCompare(b.label);
        });
    }, [features, sort]);

    const ratioRows = useMemo(() => features
        .filter(f => f.unique_users > 0 && f.event_count > 0)
        .map(f => ({ id: f.id, label: f.label, value: f.event_count / f.unique_users, opens: f.event_count, users: f.unique_users }))
        .sort((a, b) => b.value - a.value)
        .slice(0, 6), [features]);
    const maxRatio = Math.max(1, ...ratioRows.map(r => r.value));
    const ratioTicks = niceTicks(maxRatio);
    const ratioTop = ratioTicks[ratioTicks.length - 1];

    const sortBy = (key: SortKey) => setSort(prev => (
        prev.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'label' ? 'asc' : 'desc' }
    ));

    const sortHead = (k: SortKey, label: string, num = false) => (
        <th
            scope="col"
            className={clsx(num && 'is-num', `fx-col-${k}`)}
            aria-sort={sort.key === k ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
        >
            <button type="button" className={clsx('fx-sort', sort.key === k && 'is-on')} onClick={() => sortBy(k)}>
                <span>{label}</span>
                <svg width="8" height="10" viewBox="0 0 8 10" aria-hidden>
                    <path d="M4 0.5 7.2 4H0.8z" className={clsx(sort.key === k && sort.dir === 'asc' && 'is-lit')} />
                    <path d="M4 9.5 0.8 6h6.4z" className={clsx(sort.key === k && sort.dir === 'desc' && 'is-lit')} />
                </svg>
            </button>
        </th>
    );

    const measures: Array<{ id: 'users' | 'minutes'; label: string; value: string; trend: number | null }> = [
        { id: 'users', label: 'Active users per day', value: fmtOne(summary.avgDau), trend: summary.usersTrend },
        { id: 'minutes', label: 'Time in app per person', value: fmtMinutes(metrics.time_in_app.avg_minutes_per_user_day), trend: summary.minutesTrend },
    ];

    // The plain-data model behind the on-screen report, lifted to the page for "Export PDF".
    const pdfData = useMemo<FeatureUsagePdfData>(() => {
        const pctOf = (v: number, whole: number) => {
            const p = whole > 0 ? (v / whole) * 100 : 0;
            return p > 0 && p < 1 ? '<1%' : `${Math.round(p)}%`;
        };
        const sorted = [...features].filter(f => f.event_count > 0).sort((a, b) => b.event_count - a.event_count);
        const named = sorted.slice(0, 6);
        const rest = sorted.slice(named.length);
        const topFeatures: { label: string; opens: number; pct: string; color: string | null }[] =
            named.map(f => ({ label: f.label, opens: f.event_count, pct: pctOf(f.event_count, totalOpens), color: colorFor(f.id) }));
        if (rest.length === 1) {
            topFeatures.push({ label: rest[0].label, opens: rest[0].event_count, pct: pctOf(rest[0].event_count, totalOpens), color: colorFor(rest[0].id) });
        } else if (rest.length > 1) {
            const sum = rest.reduce((s, f) => s + f.event_count, 0);
            topFeatures.push({ label: `${rest.length} other features`, opens: sum, pct: pctOf(sum, totalOpens), color: null });
        }

        const reach = [...features]
            .sort((a, b) => b.event_count - a.event_count || b.unique_users - a.unique_users || a.label.localeCompare(b.label))
            .map(f => ({
                label: f.label,
                people: f.unique_users,
                reachPct: peopleBase > 0 ? (f.unique_users / peopleBase) * 100 : 0,
                opens: f.event_count,
                perPerson: f.unique_users > 0 ? f.event_count / f.unique_users : null,
                sharePct: totalOpens > 0 ? (f.event_count / totalOpens) * 100 : null,
                color: colorFor(f.id),
            }));

        const depth = overlap
            ? overlap.by_feature.filter(f => f.users > 0).map(f => ({
                label: f.label,
                color: colorFor(f.id),
                medianOpens: f.median_opens,
                topShare: f.top_user_share_pct,
                repeatPct: f.repeat_users_pct,
            }))
            : null;

        const overlapHeadline = overlap ? [
            { label: 'People using features', value: fmtInt(overlap.users_with_any_feature) },
            { label: 'Use 2+ features', value: `${Math.round(overlap.multi_feature_pct)}%`, sub: `${fmtInt(overlap.multi_feature_users)} people` },
            { label: 'Features per person', value: overlap.median_features_per_user == null ? '–' : fmtOne(overlap.median_features_per_user), sub: 'median' },
            {
                label: 'Opens per person',
                value: overlap.median_opens_per_user == null
                    ? (overlap.opens_per_user == null ? '–' : fmtOne(overlap.opens_per_user))
                    : fmtOne(overlap.median_opens_per_user),
                sub: overlap.opens_per_user != null ? `${fmtOne(overlap.opens_per_user)} average` : undefined,
            },
        ] : null;

        return {
            kpis: kpis.map(k => ({ label: k.label, value: k.value, foot: k.footText })),
            daily: byDay.map(d => ({ day: d.day, users: d.users, minutes: d.avg_active_minutes })),
            avgDau: summary.avgDau,
            avgMinutes: metrics.time_in_app.avg_minutes_per_user_day,
            totalOpens,
            usedCount,
            featureCount: features.length,
            topFeatures,
            peopleBase,
            reach,
            opensPerPerson: ratioRows.map(r => ({ label: r.label, value: r.value, color: colorFor(r.id) })),
            ask: {
                questions: ask.question_count,
                people: ask.unique_users,
                perPerson: ask.avg_questions_per_user,
                perDay: ask.avg_questions_per_day,
                shareOfActive: summary.uniqueUsers > 0 && ask.unique_users > 0 ? share(ask.unique_users, summary.uniqueUsers) : null,
            },
            depth,
            overlapHeadline,
        };
    }, [features, totalOpens, usedCount, peopleBase, colorFor, ratioRows, overlap, kpis, byDay, summary, metrics.time_in_app.avg_minutes_per_user_day, ask]);

    useEffect(() => {
        onPdfData?.(pdfData);
    }, [onPdfData, pdfData]);

    return (
        <div className={clsx('fx-body', busy && 'is-busy')} aria-busy={busy}>
            {/* 1. Hero KPIs */}
            <section className="fx-kpis" aria-label="Key numbers" style={{ ['--fx-kpi-count' as string]: kpis.length }}>
                {kpis.map((k, i) => (
                    <div key={k.key} className={clsx('fx-kpi', i === 0 && 'is-lead')}>
                        <div className="fx-kpi__label">
                            <span>{k.label}</span>
                            {k.info ? <InfoTooltip text={k.info} /> : null}
                        </div>
                        <div className="fx-kpi__value">
                            <span>{k.value}</span>
                            <Delta value={k.trend} />
                            {i === 0 && <Sparkline values={byDay.map(d => d.users)} />}
                        </div>
                        <div className="fx-kpi__foot">{k.foot}</div>
                    </div>
                ))}
            </section>

            <div className="fx-grid">
                {/* 2. Primary chart + top features */}
                <section className="fx-panel fx-span-8 fx-primary">
                    <div className="fx-mtabs" role="group" aria-label="Daily measure">
                        {measures.map(m => (
                            <button
                                key={m.id}
                                type="button"
                                className={clsx('fx-mtab', measure === m.id && 'is-on')}
                                aria-pressed={measure === m.id}
                                onClick={() => setMeasure(m.id)}
                            >
                                <span className="fx-mtab__label">{m.label}</span>
                                <span className="fx-mtab__value">
                                    <span>{m.value}</span>
                                    <small>average</small>
                                    <Delta value={m.trend} />
                                </span>
                            </button>
                        ))}
                        {measure === 'users' && peakDay && peakDay.users > 0 && (
                            <p className="fx-mtabs__note">Busiest day: <b>{people(peakDay.users)}</b> on {dayLabel(peakDay.day)}</p>
                        )}
                    </div>
                    <div className="fx-primary__plot">
                        {byDay.length === 0 ? (
                            <p className="fx-empty">No daily activity in this period.</p>
                        ) : (
                            <DailyChart
                                days={byDay}
                                measure={measure}
                                average={measure === 'users' ? summary.avgDau : metrics.time_in_app.avg_minutes_per_user_day}
                            />
                        )}
                    </div>
                </section>

                <section className="fx-panel fx-span-4">
                    <header className="fx-panel__head">
                        <div className="fx-panel__titles">
                            <h2>Top features</h2>
                            <p>Share of {fmtInt(totalOpens)} opens across {usedCount} of {features.length} features</p>
                        </div>
                    </header>
                    <div className="fx-panel__body">
                        {totalOpens > 0
                            ? <TopFeatures features={features} total={totalOpens} colorFor={colorFor} />
                            : <p className="fx-empty">No feature was opened in this period.</p>}
                    </div>
                </section>

                {/* 3. Supporting panels */}
                <section className="fx-panel fx-span-8 fx-reach-panel">
                    <header className="fx-panel__head">
                        <div className="fx-panel__titles">
                            <h2>Features by reach</h2>
                            <p>People who used each feature, as a share of the {fmtInt(peopleBase)} active this period</p>
                        </div>
                    </header>
                    {features.length === 0 ? (
                        <div className="fx-panel__body"><p className="fx-empty">No features match the current filter.</p></div>
                    ) : (
                        <div className="fx-table-wrap">
                            <table className="fx-table">
                                <thead>
                                    <tr>
                                        {sortHead('label', 'Feature')}
                                        {sortHead('people', 'People')}
                                        {sortHead('opens', 'Opens', true)}
                                        {sortHead('ratio', 'Per person', true)}
                                        <th scope="col" className="is-num fx-col-share">Share</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {(showAllRows ? rows : rows.slice(0, TABLE_TOP)).map(f => {
                                        const pctOpens = totalOpens > 0 ? (f.event_count / totalOpens) * 100 : 0;
                                        const reach = (f.unique_users / peopleBase) * 100;
                                        return (
                                            <tr key={f.id} className={clsx(f.event_count <= 0 && 'is-idle')}>
                                                <th scope="row" title={f.label}>
                                                    <i className="fx-dot" style={{ background: colorFor(f.id) }} aria-hidden />
                                                    <span>{f.label}</span>
                                                </th>
                                                <td>
                                                    <span
                                                        className="fx-reach"
                                                        title={`${people(f.unique_users)} of ${fmtInt(peopleBase)} active (${Math.round(reach)}%)`}
                                                    >
                                                        <span className="fx-reach__n">{fmtInt(f.unique_users)}</span>
                                                        <span className="fx-hbar">
                                                            <span className="fx-hbar__plot">
                                                                {f.unique_users > 0 && <span className="fx-hbar__mark" style={{ width: `${Math.max(0.5, reach)}%`, background: colorFor(f.id) }} />}
                                                                <span className="fx-hbar__val"><small>{Math.round(reach)}%</small></span>
                                                            </span>
                                                        </span>
                                                    </span>
                                                </td>
                                                <td className="is-num">{fmtInt(f.event_count)}</td>
                                                <td className="is-num">{f.unique_users > 0 ? fmtOne(f.ratio) : '–'}</td>
                                                <td className="is-num">{f.event_count <= 0 ? '–' : pctOpens < 1 ? '<1%' : `${Math.round(pctOpens)}%`}</td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                            {rows.length > TABLE_TOP && (
                                <button type="button" className="fx-more" onClick={() => setShowAllRows(v => !v)} aria-expanded={showAllRows}>
                                    {showAllRows ? `Show top ${TABLE_TOP}` : `Show all ${rows.length} features`}
                                </button>
                            )}
                        </div>
                    )}
                </section>

                <div className="fx-span-4 fx-stack">
                    <section className="fx-panel">
                        <header className="fx-panel__head">
                            <div className="fx-panel__titles">
                                <h2>
                                    Opens per person
                                    <InfoTooltip text="Opens divided by the number of different people who opened the feature. High numbers mean the people who use it come back to it often." />
                                </h2>
                                <p>How often each feature’s users open it</p>
                            </div>
                        </header>
                        <div className="fx-panel__body">
                            {ratioRows.length === 0 ? (
                                <p className="fx-empty">No feature was opened in this period.</p>
                            ) : (
                                <ul className="fx-bars">
                                    {ratioRows.map(r => (
                                        <li key={r.id} title={`${fmtInt(r.opens)} opens by ${people(r.users)}`}>
                                            <span className="fx-bars__name"><i className="fx-dot" style={{ background: colorFor(r.id) }} aria-hidden /><span>{r.label}</span></span>
                                            <span className="fx-hbar">
                                                <span className="fx-hbar__plot has-grid" style={{ ['--fx-ticks' as string]: ratioTicks.length - 1 }}>
                                                    <span className="fx-hbar__mark" style={{ width: `${Math.max(0.5, (r.value / ratioTop) * 100)}%`, background: colorFor(r.id) }} />
                                                    <span className="fx-hbar__val">{fmtOne(r.value)}</span>
                                                </span>
                                            </span>
                                        </li>
                                    ))}
                                    <li className="fx-bars__axis" aria-hidden>
                                        <span />
                                        <span className="fx-hbar">
                                            <span className="fx-haxis">
                                                {ratioTicks.map(t => <i key={t} style={{ left: `${(t / ratioTop) * 100}%` }}>{fmtOne(t)}</i>)}
                                                <em>Opens per person</em>
                                            </span>
                                        </span>
                                    </li>
                                </ul>
                            )}
                        </div>
                    </section>

                    <section className="fx-panel">
                        <header className="fx-panel__head">
                            <div className="fx-panel__titles">
                                <h2>Helix AI assistant</h2>
                                <p>Questions staff asked Nexa this period</p>
                            </div>
                        </header>
                        <dl className="fx-quad">
                            <div><dt>Questions</dt><dd>{fmtInt(ask.question_count)}</dd></div>
                            <div>
                                <dt>People who asked</dt>
                                <dd>
                                    {fmtInt(ask.unique_users)}
                                    {summary.uniqueUsers > 0 && ask.unique_users > 0 && <small>{share(ask.unique_users, summary.uniqueUsers)} of active</small>}
                                </dd>
                            </div>
                            <div><dt>Per person</dt><dd>{fmtOne(ask.avg_questions_per_user)}</dd></div>
                            <div><dt>Per day</dt><dd>{fmtOne(ask.avg_questions_per_day)}</dd></div>
                        </dl>
                    </section>
                </div>

                {/* Only on backends that send feature_overlap (staging now, prod from the next backend release). */}
                {overlap && <WhoUsesWhatPanel overlap={overlap} colorFor={colorFor} />}
            </div>
        </div>
    );
}
