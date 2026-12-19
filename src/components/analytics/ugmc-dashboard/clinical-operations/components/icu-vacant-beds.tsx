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

const avgInfo = "Median duration of answered calls in the selected period.";
const rangeInfo = "Middle 50% of answered call lengths (Q1 to Q3). Min and max show extremes.";

interface ICUVacantBedsProps {
    callMetrics?: CallMetricsSlice;
}

const ICUVacantBeds: React.FC<ICUVacantBedsProps> = ({ callMetrics }) => {
    const answered = getAnsweredSpread(callMetrics);
    const hasAnswered = hasAnsweredDuration(callMetrics);
    const typicalSeconds = pickTypicalSeconds(answered) ?? 0;
    const avgSeconds = num(answered?.avg_duration_seconds);
    const q1 = num(answered?.q1_duration_seconds);
    const q3 = num(answered?.q3_duration_seconds);
    const minSeconds = num(answered?.min_duration_seconds);
    const maxSeconds = num(answered?.max_duration_seconds);
    const answeredCount = num(answered?.answered_calls);
    const showData = hasAnswered;

    const rangePct =
        q3 > 0 && q1 >= 0 ? Math.min(100, Math.round((q1 / Math.max(q3, 1)) * 100)) : 0;

    return (
        <DashboardCard className="flex h-full flex-col gap-4">
            <section className="flex flex-col gap-3">
                <ChartCardHeader title="Avg Call Duration" subtitle="Answered calls" infoText={avgInfo} />
                <div className="text-[28px] font-bold leading-none tracking-tight tabular-nums text-text-primary">
                    {showData ? fmtDuration(typicalSeconds) : "—"}
                </div>
                <div className="flex items-center justify-between gap-3 text-[12px]">
                    <span className="text-text-secondary">
                        {showData ? `${answeredCount.toLocaleString()} answered` : "No duration data"}
                    </span>
                    {avgSeconds > 0 && <span className="rounded-[6px] bg-secondary px-2 py-0.5 font-semibold tabular-nums text-text-primary">Avg {fmtDuration(avgSeconds)}</span>}
                </div>
            </section>

            <div className="h-px w-full bg-tertiary" />

            <section className="flex flex-col gap-3">
                <ChartCardHeader title="Call Duration Range" subtitle="Typical range (Q1–Q3)" infoText={rangeInfo} />
                <div className="flex items-center justify-between gap-3 text-[12px]">
                    <span className="text-text-secondary">Usual spread</span>
                    <span className="rounded-[6px] bg-secondary px-2 py-0.5 font-semibold tabular-nums text-text-primary">{showData ? typicalSecondsRange(q1, q3) : "—"}</span>
                </div>
                <div className="flex items-center justify-between gap-3 text-[12px]">
                    <span className="text-text-secondary">Shortest · Longest</span>
                    <span className="rounded-[6px] bg-secondary px-2 py-0.5 font-semibold tabular-nums text-text-primary">
                        {showData && minSeconds > 0 && maxSeconds > 0
                            ? `${fmtDuration(minSeconds)} · ${fmtDuration(maxSeconds)}`
                            : "—"}
                    </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-secondary">
                    <div
                        className="h-full rounded-full transition-[width] duration-700 ease-out"
                        style={{ width: showData ? `${rangePct}%` : "0%", background: SERIES[0] }}
                    />
                </div>
            </section>
        </DashboardCard>
    );
};

export default ICUVacantBeds;
