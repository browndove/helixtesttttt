'use client';

import { useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import clsx from 'clsx';
import DashboardCard from '@/components/analytics/ugmc-dashboard/shared/dashboard-card';
import ChartCardHeader from '@/components/analytics/ui/ChartCardHeader';
import { BLUE, OTHER, SERIES, STATUS, chartOptions } from '@/components/analytics/ui/analytics-theme';
import { BREAKDOWNS, parseStaffBreakdowns, topBuckets, type BreakdownKey } from '@/lib/analytics/staff-breakdowns';
import './staff-breakdown.css';

const Chart = dynamic(() => import('react-apexcharts'), { ssr: false });

const fmtPct = (p: number) => (p > 0 && p < 1 ? '<1%' : `${Math.round(p)}%`);

function StatTile({ label, value, sub, color }: { label: string; value: string; sub?: string; color?: string }) {
    return (
        <div className="sb-tile">
            <span className="sb-tile__label">
                {color && <i style={{ background: color }} aria-hidden />}
                {label}
            </span>
            <span className="sb-tile__value">
                {value}
                {sub && <small>{sub}</small>}
            </span>
        </div>
    );
}

/**
 * "Who the users are": active staff by sign-in role, job title, qualification, rank, specialty,
 * job category, job type and gender (top 8 + Other, and Not filled in), with doctors vs others.
 * A snapshot of active staff now, so it ignores the page's date range.
 */
export default function StaffBreakdownCard({ data }: { data: unknown }) {
    const parsed = useMemo(() => parseStaffBreakdowns(data), [data]);
    const tabs = useMemo(() => BREAKDOWNS.filter(b => parsed?.byKey[b.key]), [parsed]);
    const [picked, setPicked] = useState<BreakdownKey>('role');

    if (!parsed) return null;
    const active = tabs.find(t => t.key === picked) ?? tabs[0];
    const breakdown = active ? parsed.byKey[active.key] : undefined;
    const rows = breakdown ? topBuckets(breakdown) : [];
    // Named values take the palette in order; "Other" is light grey, "Not filled in" darker grey.
    let named = 0;
    const slices = rows.map(r => ({
        ...r,
        color: r.unspecified ? STATUS.neutral : r.other ? OTHER : SERIES[named++] ?? OTHER,
    }));
    const sliceTotal = slices.reduce((sum, r) => sum + r.count, 0);
    const unspecified = breakdown?.buckets.find(b => b.unspecified);
    const doctors = parsed.doctors && parsed.doctors.total > 0 ? parsed.doctors : null;
    const activeName = active?.name.toLowerCase() ?? 'this';

    return (
        <DashboardCard className="flex flex-col" padding="none" style={{ padding: 16, gap: 14 }}>
            <ChartCardHeader
                title="Who the users are"
                subtitle={`${parsed.total.toLocaleString()} active staff now · not affected by the date range`}
                infoText="Active staff by what's on their profile. One person can hold several sign-in roles. “Not filled in” is staff who haven't added that detail yet."
            />

            <div className="sb-tiles">
                <StatTile label="Active staff" value={parsed.total.toLocaleString()} color={BLUE[500]} />
                {doctors && (
                    <>
                        <StatTile label="Doctors" value={doctors.doctors.toLocaleString()} sub={fmtPct(doctors.percent)} color={BLUE[700]} />
                        <StatTile label="Others" value={doctors.nonDoctors.toLocaleString()} sub={fmtPct(100 - doctors.percent)} color={BLUE[300]} />
                    </>
                )}
                {unspecified && (
                    <StatTile
                        label={`No ${activeName} given`}
                        value={unspecified.count.toLocaleString()}
                        sub={fmtPct(unspecified.percent)}
                        color={STATUS.neutral}
                    />
                )}
            </div>

            {tabs.length > 0 && (
                <div className="sb-switch" role="tablist" aria-label="Break staff down by">
                    {tabs.map(t => (
                        <button
                            key={t.key}
                            type="button"
                            role="tab"
                            aria-selected={t.key === active?.key}
                            className={clsx(t.key === active?.key && 'is-on')}
                            onClick={() => setPicked(t.key)}
                        >
                            {t.name}
                        </button>
                    ))}
                </div>
            )}

            {breakdown && rows.length > 0 && sliceTotal > 0 ? (
                <>
                    <div className="sb-donut" role="tabpanel" aria-label={active?.name}>
                        <div className="sb-donut__chart">
                            <Chart
                                type="donut"
                                width="100%"
                                height="100%"
                                series={slices.map(r => r.count)}
                                options={chartOptions({
                                    chart: { type: 'donut' },
                                    colors: slices.map(r => r.color),
                                    labels: slices.map(r => r.label),
                                    legend: { show: false },
                                    plotOptions: { pie: { donut: { size: '72%', labels: { show: false } } } },
                                    stroke: { show: true, width: 2, colors: ['var(--bg-primary, #fff)'] },
                                    tooltip: {
                                        fillSeriesColor: false,
                                        y: { formatter: (v: number) => `${v.toLocaleString()} of ${breakdown.total.toLocaleString()} staff` },
                                    },
                                })}
                            />
                            <div className="sb-donut__center" aria-hidden>
                                <b>{breakdown.total.toLocaleString()}</b>
                                <span>staff</span>
                            </div>
                        </div>
                        <ul className={clsx('sb-legend', slices.length > 5 && 'is-two-col')}>
                            {slices.map(r => (
                                <li
                                    key={r.label}
                                    className={clsx(r.unspecified && 'is-unspecified')}
                                    title={`${r.label}: ${r.count.toLocaleString()} of ${breakdown.total.toLocaleString()} (${fmtPct(r.percent)})`}
                                >
                                    <i style={{ background: r.color }} aria-hidden />
                                    <span className="sb-legend__label">{r.label}</span>
                                    <b>{r.count.toLocaleString()}</b>
                                    <small>{fmtPct(r.percent)}</small>
                                </li>
                            ))}
                        </ul>
                    </div>
                    <p className="sb-note">
                        {active?.key === 'role'
                            ? 'One person can hold several roles, so these can add up to more than 100%.'
                            : unspecified && unspecified.percent >= 50
                                ? `${fmtPct(unspecified.percent)} of active staff haven’t filled in their ${activeName} yet.`
                                : 'Top 8 shown; the rest are grouped as Other.'}
                    </p>
                </>
            ) : (
                <p className="sb-note">No active staff to break down.</p>
            )}
        </DashboardCard>
    );
}
