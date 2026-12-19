"use client";

import * as React from "react";
import Text from "@/components/analytics/text";
import DashboardCard from "@/components/analytics/ugmc-dashboard/shared/dashboard-card";
import ChartCardHeader from "@/components/analytics/ui/ChartCardHeader";
import { SERIES } from "@/components/analytics/ui/analytics-theme";
import {
    type CallMetricsSlice,
    formatRoleName,
    num,
    truncateLabel,
} from "./call-metrics-helpers";

const infoText = "Share of total call volume by initiating role for the selected period.";

type RatioItemProps = {
    department: string;
    target: string;
    actual: string;
    percentage: number;
};

/** Share of all calls as a ring; a share can't pass 100%. */
const ShareRing: React.FC<{ percentage: number }> = ({ percentage }) => {
    const radius = 20;
    const circumference = 2 * Math.PI * radius;
    const offset = circumference - (Math.min(percentage, 100) / 100) * circumference;
    return (
        <div className="relative size-12 shrink-0">
            <svg className="size-full -rotate-90" viewBox="0 0 48 48" aria-hidden>
                <circle cx="24" cy="24" r={radius} fill="none" stroke="var(--bg-tertiary)" strokeWidth="4" />
                <circle
                    cx="24"
                    cy="24"
                    r={radius}
                    fill="none"
                    stroke={SERIES[0]}
                    strokeWidth="4"
                    strokeDasharray={circumference}
                    strokeDashoffset={offset}
                    strokeLinecap="round"
                    className="transition-[stroke-dashoffset] duration-700 ease-out"
                />
            </svg>
            <span className="absolute inset-0 flex items-center justify-center text-[11px] font-semibold tabular-nums text-text-primary">
                {percentage.toFixed(percentage % 1 === 0 ? 0 : 1)}%
            </span>
        </div>
    );
};

const RatioItem: React.FC<RatioItemProps> = ({ department, target, actual, percentage }) => (
    <div className="flex items-center justify-between gap-3 rounded-[10px] bg-secondary px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-3">
            <ShareRing percentage={percentage} />
            <div className="flex min-w-0 flex-col">
                <span className="truncate text-[13px] font-semibold text-text-primary">{department}</span>
                <span className="truncate text-[12px] text-text-secondary">{target}</span>
            </div>
        </div>
        <span className="shrink-0 text-[12px] font-semibold tabular-nums text-text-primary">{actual}</span>
    </div>
);

interface NurseToPatientRatioProps {
    callMetrics?: CallMetricsSlice;
}

const NurseToPatientRatio: React.FC<NurseToPatientRatioProps> = ({ callMetrics }) => {
    const ratioData = React.useMemo(() => {
        const totalCalls = num(callMetrics?.total_calls_made);
        const roles = callMetrics?.by_outbound_role;
        if (!Array.isArray(roles) || !roles.length || totalCalls <= 0) return [];

        return [...roles]
            .filter((r) => num(r.total_calls_made) > 0)
            .sort((a, b) => num(b.total_calls_made) - num(a.total_calls_made))
            .slice(0, 5)
            .map((r) => {
                const calls = num(r.total_calls_made);
                const pct = parseFloat(((calls / totalCalls) * 100).toFixed(1));
                return {
                    department: truncateLabel(formatRoleName(r.role_name), 24),
                    target: `${totalCalls.toLocaleString()} calls facility-wide`,
                    actual: `${calls.toLocaleString()} calls`,
                    percentage: pct,
                };
            });
    }, [callMetrics?.by_outbound_role, callMetrics?.total_calls_made]);

    return (
        <DashboardCard className="flex h-full flex-col gap-4">
            <ChartCardHeader title="Call Share by Role" subtitle="Top 5 roles by outbound calls" infoText={infoText} />
            <div className="flex flex-1 flex-col gap-2">
                {ratioData.length > 0 ? (
                    ratioData.map((item) => <RatioItem key={item.department} {...item} />)
                ) : (
                    <div className="flex flex-1 items-center justify-center rounded-[10px] bg-secondary px-4 py-8">
                        <Text variant="body-sm" color="text-secondary" className="text-center">
                            No role breakdown available for this period.
                        </Text>
                    </div>
                )}
            </div>
        </DashboardCard>
    );
};

export default NurseToPatientRatio;
