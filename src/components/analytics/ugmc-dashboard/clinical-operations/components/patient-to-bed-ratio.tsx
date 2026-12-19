"use client";

import * as React from "react";
import DashboardCard from "@/components/analytics/ugmc-dashboard/shared/dashboard-card";
import ChartCardHeader from "@/components/analytics/ui/ChartCardHeader";
import { SERIES } from "@/components/analytics/ui/analytics-theme";
import {
    type CallMetricsSlice,
    fmtDuration,
    getAnsweredSpread,
    hasAnsweredDuration,
    num,
    pickTypicalSeconds,
    typicalSecondsRange,
} from "./call-metrics-helpers";

const infoText =
    "Based on answered calls (someone other than the caller joined). Median length with middle 50% between Q1 and Q3.";

interface CallDurationCardProps {
    callMetrics?: CallMetricsSlice;
}

const CallDurationCard: React.FC<CallDurationCardProps> = ({ callMetrics }) => {
    const answered = getAnsweredSpread(callMetrics);
    const hasData = hasAnsweredDuration(callMetrics);
    const heroSeconds = pickTypicalSeconds(answered) ?? 0;
    const avgSeconds = num(answered?.avg_duration_seconds);
    const q1 = num(answered?.q1_duration_seconds);
    const q3 = num(answered?.q3_duration_seconds);
    const maxSeconds = num(answered?.max_duration_seconds);
    const targetProgress =
        hasData && maxSeconds > 0 && heroSeconds > 0
            ? Math.min(100, (heroSeconds / maxSeconds) * 100)
            : 0;

    return (
        <DashboardCard className="flex h-full min-w-[280px] flex-1 flex-col gap-4">
            <ChartCardHeader title="Call Duration" subtitle="Typical length of answered calls." infoText={infoText} />
            <div className="text-[32px] font-bold leading-none tracking-tight tabular-nums text-text-primary">
                {hasData && heroSeconds > 0 ? fmtDuration(heroSeconds) : "—"}
            </div>
            <div className="mt-auto flex flex-col gap-3">
                <div className="flex items-center justify-between gap-3 text-[12px]">
                    <span className="text-text-secondary">Average</span>
                    <span className="max-w-[58%] truncate rounded-[6px] bg-secondary px-2 py-0.5 font-semibold text-text-primary">
                        {hasData && avgSeconds > 0 ? fmtDuration(avgSeconds) : "—"}
                    </span>
                </div>
                <div className="h-px w-full bg-tertiary" />
                <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-3 text-[12px]">
                        <span className="text-text-secondary">Typical range (Q1–Q3)</span>
                        <span className="rounded-[6px] bg-secondary px-2 py-0.5 font-semibold tabular-nums text-text-primary">
                            {hasData ? typicalSecondsRange(q1, q3) : "—"}
                        </span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-secondary">
                        <div
                            className="h-full rounded-full transition-[width] duration-700 ease-out"
                            style={{ width: hasData ? `${targetProgress}%` : "0%", background: SERIES[0] }}
                        />
                    </div>
                </div>
            </div>
        </DashboardCard>
    );
};

export default CallDurationCard;
