"use client";

import * as React from "react";
import DashboardCard from "@/components/analytics/ugmc-dashboard/shared/dashboard-card";
import ChartCardHeader, { ChartBadge } from "@/components/analytics/ui/ChartCardHeader";
import {
    formatMinutes,
    pickTypicalMinutes,
    resolveCriticalAckMinutes,
    resolveReadMinutes,
    typicalMinutesRange,
} from "@/lib/analytics/distribution-metrics";

function pickNum(obj: Record<string, unknown> | undefined, ...keys: string[]): number | undefined {
    if (!obj) return undefined;
    for (const k of keys) {
        const v = obj[k];
        if (v === null || v === undefined) continue;
        const n = typeof v === "string" ? parseFloat(v) : Number(v);
        if (Number.isFinite(n)) return n;
    }
    return undefined;
}

function fmtMin(minutes: number | null | undefined): string {
    if (minutes == null) return "—";
    return formatMinutes(minutes);
}

type ResponseMetric = { name: string; description: string; value: string };

const SubscriptionSpend: React.FC<{ data?: Record<string, unknown> }> = ({ data }) => {
    const root = (data?.data && typeof data.data === "object" && !Array.isArray(data.data)
        ? (data.data as Record<string, unknown>)
        : data) as Record<string, unknown> | undefined;

    const ackDist = resolveCriticalAckMinutes(root);
    const readAllDist = resolveReadMinutes(root, "all");
    const readCriticalDist = resolveReadMinutes(root, "critical");
    const readStandardDist = resolveReadMinutes(root, "standard");
    const calls = pickNum(root, "total_calls_made");

    const ackTypical = pickTypicalMinutes(ackDist);
    const readAllTypical = pickTypicalMinutes(readAllDist);
    const readCriticalTypical = pickTypicalMinutes(readCriticalDist);
    const readStandardTypical = pickTypicalMinutes(readStandardDist);

    const responseMetrics: ResponseMetric[] = React.useMemo(
        () => [
            {
                name: "Typical Critical Acknowledgment",
                description: "Median time to acknowledge critical messages",
                value: fmtMin(ackTypical),
            },
            {
                name: "Typical Read Time (All)",
                description: readAllDist
                    ? `Most reads between ${typicalMinutesRange(readAllDist.q1_minutes, readAllDist.q3_minutes)}`
                    : "Median time to read all messages",
                value: fmtMin(readAllTypical),
            },
            {
                name: "Typical Read Time (Critical)",
                description: readCriticalDist
                    ? `Most reads between ${typicalMinutesRange(readCriticalDist.q1_minutes, readCriticalDist.q3_minutes)}`
                    : "Median time to read critical messages",
                value: fmtMin(readCriticalTypical),
            },
            {
                name: "Typical Read Time (Standard)",
                description: readStandardDist
                    ? `Most reads between ${typicalMinutesRange(readStandardDist.q1_minutes, readStandardDist.q3_minutes)}`
                    : "Median time to read non-critical messages",
                value: fmtMin(readStandardTypical),
            },
            {
                name: "Total Calls Made",
                description: "Voice calls initiated in the period",
                value: calls !== undefined ? String(Math.round(calls)) : "—",
            },
        ],
        [
            ackTypical,
            readAllTypical,
            readCriticalTypical,
            readStandardTypical,
            readAllDist,
            readCriticalDist,
            readStandardDist,
            calls,
        ]
    );

    const insight = React.useMemo(() => {
        if (ackTypical != null && readAllTypical != null) {
            const ackRange = ackDist
                ? typicalMinutesRange(ackDist.q1_minutes, ackDist.q3_minutes)
                : "—";
            return `Median critical ack is ${fmtMin(ackTypical)}${ackRange !== "—" ? ` (usual ${ackRange})` : ""}. Median read time is ${fmtMin(readAllTypical)}.`;
        }
        return "Response times reflect messaging activity in the selected date range.";
    }, [ackTypical, readAllTypical, ackDist]);

    return (
        <DashboardCard className="flex h-full flex-col" padding="none" style={{ padding: 16, gap: 14 }}>
            <ChartCardHeader title="Response Time by Priority" subtitle="Median times · current window" />
            <div className="flex flex-col items-center gap-1 rounded-[10px] bg-secondary px-3 py-3">
                <span className="text-[12px] font-semibold text-text-secondary">Typical critical acknowledgment</span>
                <span className="text-[28px] font-bold leading-tight tabular-nums text-text-primary">{fmtMin(ackTypical)}</span>
            </div>
            <ul className="m-0 flex flex-1 list-none flex-col p-0">
                {responseMetrics.map((metric, index) => (
                    <li
                        key={metric.name}
                        className={`flex items-start justify-between gap-3 py-2.5 ${index < responseMetrics.length - 1 ? "border-b border-tertiary" : ""}`}
                    >
                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <span className="text-[12.5px] font-semibold text-text-primary">{metric.name}</span>
                            <span className="text-[12px] text-text-secondary">{metric.description}</span>
                        </div>
                        <ChartBadge>{metric.value}</ChartBadge>
                    </li>
                ))}
            </ul>
            <p className="m-0 rounded-[10px] bg-secondary px-3 py-2.5 text-[12px] leading-relaxed text-text-secondary">
                {insight}
            </p>
        </DashboardCard>
    );
};

export default SubscriptionSpend;
