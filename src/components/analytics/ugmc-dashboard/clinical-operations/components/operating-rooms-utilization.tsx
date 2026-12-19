"use client";

import * as React from "react";
import DashboardCard from "@/components/analytics/ugmc-dashboard/shared/dashboard-card";
import { useMemo } from "react";
import ChartCardHeader from "@/components/analytics/ui/ChartCardHeader";
import { SERIES } from "@/components/analytics/ui/analytics-theme";
import { type CallMetricsSlice, buildCallInsightSummary } from "./call-metrics-helpers";

const infoText =
    "Outbound answer rate with top caller and unanswered volume. Bar shows the share of outbound sessions that connected.";

interface OperatingRoomsUtilizationProps {
    callMetrics?: CallMetricsSlice;
}

const OperatingRoomsUtilization: React.FC<OperatingRoomsUtilizationProps> = ({ callMetrics }) => {
    const { heroValue, topCallerLabel, unanswered, connectProgress, hasData } = useMemo(
        () => buildCallInsightSummary(callMetrics),
        [callMetrics]
    );

    return (
        <DashboardCard className="flex h-full min-w-[280px] flex-1 flex-col gap-4">
            <ChartCardHeader title="Calls Insight" subtitle="Connect rate and busiest callers." infoText={infoText} />
            <div className="text-[32px] font-bold leading-none tracking-tight tabular-nums text-text-primary">
                {hasData && heroValue ? heroValue : "—"}
            </div>
            <div className="mt-auto flex flex-col gap-3">
                <div className="flex items-center justify-between gap-3 text-[12px]">
                    <span className="text-text-secondary">Top caller</span>
                    <span className="max-w-[58%] truncate rounded-[6px] bg-secondary px-2 py-0.5 font-semibold text-text-primary" title={topCallerLabel ?? undefined}>
                        {hasData && topCallerLabel ? topCallerLabel : "—"}
                    </span>
                </div>
                <div className="h-px w-full bg-tertiary" />
                <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-3 text-[12px]">
                        <span className="text-text-secondary">Unanswered outbound</span>
                        <span className="rounded-[6px] bg-secondary px-2 py-0.5 font-semibold tabular-nums text-text-primary">
                            {hasData ? unanswered.toLocaleString() : "—"}
                        </span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-secondary">
                        <div
                            className="h-full rounded-full transition-[width] duration-700 ease-out"
                            style={{ width: hasData ? `${connectProgress}%` : "0%", background: SERIES[0] }}
                        />
                    </div>
                </div>
            </div>
        </DashboardCard>
    );
};

export default OperatingRoomsUtilization;
