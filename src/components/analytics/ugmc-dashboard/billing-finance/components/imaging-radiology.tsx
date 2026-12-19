"use client";

import { useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import DashboardCard from "@/components/analytics/ugmc-dashboard/shared/dashboard-card";
import ChartCardHeader, { ChartBadge } from "@/components/analytics/ui/ChartCardHeader";
import { SERIES, chartOptions } from "@/components/analytics/ui/analytics-theme";
import { buildNiceTimeAxisScale } from "@/lib/analytics/nice-chart-axis";
import {
    minutesSinceMidnightToClock,
    resolveRoleSignInMinutes,
    resolveRoleSignOutMinutes,
    resolveSignInMinutes,
    resolveSignOutMinutes,
    roleHasSignInOutData,
} from "@/lib/analytics/distribution-metrics";

const Chart = dynamic(() => import("react-apexcharts"), { ssr: false });

type RoleSignMetric = {
    role_id?: string;
    role_name?: string;
    department_name?: string;
    priority?: string;
    sign_in_minutes?: { median_minutes?: number };
    sign_out_minutes?: { median_minutes?: number };
    avg_sign_in_minutes_since_midnight_utc?: number | null;
    avg_sign_out_minutes_since_midnight_utc?: number | null;
};

type SignInOutData = Record<string, unknown> & {
    role_metrics?: RoleSignMetric[];
};

function useNarrowViewport(breakpointPx = 640) {
    const [narrow, setNarrow] = useState(false);
    useEffect(() => {
        const mq = window.matchMedia(`(max-width: ${breakpointPx - 1}px)`);
        const sync = () => setNarrow(mq.matches);
        sync();
        mq.addEventListener("change", sync);
        return () => mq.removeEventListener("change", sync);
    }, [breakpointPx]);
    return narrow;
}

function shortenCategory(label: string, maxLen: number) {
    const t = label.trim();
    if (t.length <= maxLen) return t;
    return `${t.slice(0, Math.max(0, maxLen - 1))}…`;
}

function formatClock(minutes?: number | null): string {
    if (minutes == null || minutes <= 0) return "—";
    return minutesSinceMidnightToClock(minutes);
}

function formatClockAxis(minutes: number): string {
    const formatted = minutesSinceMidnightToClock(minutes);
    return formatted.replace(" UTC", "");
}

export default function ImagingRadiology({ data }: { data?: SignInOutData }) {
    const narrow = useNarrowViewport(640);
    const root = data as Record<string, unknown> | undefined;
    const globalSignIn = resolveSignInMinutes(root);
    const globalSignOut = resolveSignOutMinutes(root);

    const selectedRoles = useMemo(() => {
        const rows = Array.isArray(data?.role_metrics) ? data.role_metrics : [];
        return rows
            .filter((r) => roleHasSignInOutData(r as Record<string, unknown>))
            .slice(0, 4);
    }, [data?.role_metrics]);

    const categories = useMemo(
        () => selectedRoles.map((r, idx) => r.role_name?.trim() || `Role ${idx + 1}`),
        [selectedRoles]
    );
    const chartCategories = categories.map((c) => (narrow ? shortenCategory(c, 20) : c));

    const signInMinutes = useMemo(
        () => selectedRoles.map((r) => resolveRoleSignInMinutes(r as Record<string, unknown>)),
        [selectedRoles]
    );
    const signOutMinutes = useMemo(
        () => selectedRoles.map((r) => resolveRoleSignOutMinutes(r as Record<string, unknown>)),
        [selectedRoles]
    );

    const plottedMinutes = useMemo(
        () =>
            [...signInMinutes, ...signOutMinutes].filter(
                (v): v is number => v !== null && Number.isFinite(v)
            ),
        [signInMinutes, signOutMinutes]
    );

    const { min: yAxisMin, max: yAxisMax, stepSize: yAxisStep } = useMemo(
        () => buildNiceTimeAxisScale(plottedMinutes),
        [plottedMinutes]
    );

    const roleCount = selectedRoles.length;
    const chartHeight = narrow ? 170 : 210;
    const hasChartData = plottedMinutes.length > 0 && categories.length > 0;

    const options = chartOptions({
        chart: { type: "bar", stacked: false },
        colors: [SERIES[0], SERIES[1]],
        plotOptions: { bar: { horizontal: false, columnWidth: "48%" } },
        stroke: { show: true, width: 2, colors: ["transparent"] },
        xaxis: {
            categories: chartCategories.length ? chartCategories : [],
            labels: {
                rotate: narrow ? -35 : 0,
                rotateAlways: narrow,
                hideOverlappingLabels: false,
                trim: true,
                maxHeight: narrow ? 56 : 64,
            },
        },
        yaxis: {
            min: yAxisMin,
            max: yAxisMax,
            stepSize: yAxisStep,
            labels: { formatter: (v: number) => formatClockAxis(v) },
        },
        tooltip: {
            y: { formatter: (v: number) => (v > 0 ? formatClock(v) : "—") },
        },
    });

    const series = [
        {
            name: "Avg Sign-In",
            data: signInMinutes.length ? signInMinutes : [],
        },
        {
            name: "Avg Sign-Out",
            data: signOutMinutes.length ? signOutMinutes : [],
        },
    ];

    const stats = [
        { label: "Average sign-in", value: formatClock(globalSignIn) },
        { label: "Average sign-out", value: formatClock(globalSignOut) },
        { label: "Roles displayed", value: String(roleCount) },
    ];

    return (
        <DashboardCard padding="none" className="flex h-full min-h-0 w-full min-w-0 flex-col" style={{ padding: 16, gap: 14 }}>
            <ChartCardHeader
                title="Role Sign-In / Sign-Out Averages"
                subtitle="Typical sign-in and sign-out time per role (UTC)"
                actions={<ChartBadge tone="good">Live</ChartBadge>}
            />

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {stats.map(stat => (
                    <div key={stat.label} className="min-w-0 rounded-[10px] bg-secondary px-3 py-2">
                        <div className="truncate text-[12px] text-text-secondary">{stat.label}</div>
                        <div className="truncate text-[16px] font-semibold tabular-nums text-text-primary">{stat.value}</div>
                    </div>
                ))}
            </div>

            <div className="min-h-0 w-full min-w-0 flex-1" style={{ minHeight: chartHeight }}>
                {hasChartData ? (
                    <Chart options={options} series={series} type="bar" height={chartHeight} width="100%" />
                ) : (
                    <div className="flex h-full items-center justify-center rounded-[10px] border border-dashed border-tertiary px-4 text-center text-[12px] text-text-secondary" style={{ minHeight: chartHeight }}>
                        No per-role sign-in or sign-out data for this period.
                    </div>
                )}
            </div>
        </DashboardCard>
    );
}
