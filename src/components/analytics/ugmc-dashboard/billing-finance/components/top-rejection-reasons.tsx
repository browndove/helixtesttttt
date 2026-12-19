"use client";

import * as React from "react";
import DashboardCard from "@/components/analytics/ugmc-dashboard/shared/dashboard-card";
import ChartCardHeader, { ChartBadge } from "@/components/analytics/ui/ChartCardHeader";
import { SERIES } from "@/components/analytics/ui/analytics-theme";

type RoleSlice = { name: string; messages: number; percentage: number; color: string };

function formatTotal(n: number): string {
    return n > 1000 ? `${(n / 1000).toFixed(1)}k` : n.toLocaleString();
}

/** Top 2 critical and top 3 standard roles by messages, as one stacked bar with a legend. */
const MessagesByRoleBreakdown: React.FC<{ data?: any }> = ({ data }) => {
    const { slices, total } = React.useMemo(() => {
        type RoleMetric = { role_name?: string; priority?: string; total_messages?: number };
        const metrics: RoleMetric[] = Array.isArray(data?.role_metrics) ? data.role_metrics : [];
        const top = (priority: string, n: number) => metrics
            .filter(r => r.priority === priority && (r.total_messages || 0) > 0)
            .sort((a, b) => (b.total_messages || 0) - (a.total_messages || 0))
            .slice(0, n);
        // Critical first, then standard.
        const picked = [...top("critical", 2), ...top("standard", 3)];
        const sum = picked.reduce((acc, r) => acc + (r.total_messages || 0), 0);
        return {
            total: sum,
            slices: picked.map((r, i): RoleSlice => ({
                name: String(r.role_name || "Role"),
                messages: r.total_messages || 0,
                percentage: sum > 0 ? Math.round(((r.total_messages || 0) / sum) * 100) : 0,
                color: SERIES[i],
            })),
        };
    }, [data]);

    return (
        <DashboardCard className="flex h-full flex-col" padding="none" style={{ padding: 16, gap: 14 }}>
            <ChartCardHeader
                title="Messages by Role Breakdown"
                subtitle="Top 3 standard and 2 critical roles · current window"
                actions={<ChartBadge>{formatTotal(total)} total</ChartBadge>}
            />
            <div className="flex h-[28px] gap-[2px] overflow-hidden rounded-[8px]">
                {slices.length === 0 ? (
                    <div className="flex h-full w-full items-center justify-center rounded-[8px] border border-dashed border-tertiary">
                        <span className="text-[12px] text-text-secondary">No role message breakdown for this period.</span>
                    </div>
                ) : (
                    slices.map(s => (
                        <div
                            key={s.name}
                            className="h-full transition-[width] duration-500"
                            style={{ width: `${s.percentage}%`, minWidth: s.percentage > 0 ? 4 : 0, backgroundColor: s.color }}
                            title={`${s.name}: ${s.messages.toLocaleString()} messages (${s.percentage}%)`}
                        />
                    ))
                )}
            </div>
            <ul className="m-0 flex list-none flex-col p-0">
                {slices.map((s, index) => (
                    <li
                        key={s.name}
                        className={`flex items-center justify-between gap-3 py-2 ${index < slices.length - 1 ? "border-b border-tertiary" : ""}`}
                    >
                        <span className="flex min-w-0 items-center gap-2">
                            <span className="size-[9px] shrink-0 rounded-full" style={{ backgroundColor: s.color }} aria-hidden />
                            <span className="truncate text-[12.5px] text-text-primary" title={s.name}>{s.name}</span>
                        </span>
                        <span className="shrink-0 text-[12.5px] font-semibold tabular-nums text-text-primary">
                            {s.percentage}%
                        </span>
                    </li>
                ))}
            </ul>
        </DashboardCard>
    );
};

export default MessagesByRoleBreakdown;
