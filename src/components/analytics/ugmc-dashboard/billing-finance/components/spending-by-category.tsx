"use client";

import * as React from "react";
import DashboardCard from "@/components/analytics/ugmc-dashboard/shared/dashboard-card";
import dynamic from "next/dynamic";
import { useTheme } from "next-themes";
import ChartCardHeader from "@/components/analytics/ui/ChartCardHeader";
import { BLUE, STATUS, chartOptions } from "@/components/analytics/ui/analytics-theme";

const Chart = dynamic(() => import("react-apexcharts"), { ssr: false });

type Category = {
    name: string;
    value: number;
    percentage: string;
    color: string;
};

const MessageVolumeBreakdown: React.FC<{ data?: any }> = ({ data }) => {
    const { resolvedTheme } = useTheme();
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

    const standard = num(data?.standard_messages);
    const escalated = num(data?.escalated_critical_messages);
    const criticalNonEscalated = Math.max(0, num(data?.critical_messages) - escalated);
    const totalAmount =
        data?.total_messages != null
            ? num(data.total_messages)
            : standard + criticalNonEscalated + escalated;

    const getPercent = (val: number) => {
        if (totalAmount <= 0 || val <= 0) return "0%";
        const pct = (val / totalAmount) * 100;
        return pct < 1 ? "<1%" : `${Math.round(pct)}%`;
    };

    // Standard is the baseline (blue); critical and escalated are warning / bad states.
    const categories: Category[] = [
        { name: "Standard messages", value: standard, percentage: getPercent(standard), color: BLUE[500] },
        { name: "Critical messages", value: criticalNonEscalated, percentage: getPercent(criticalNonEscalated), color: STATUS.warning },
        { name: "Escalated messages", value: escalated, percentage: getPercent(escalated), color: STATUS.critical },
    ];

    const options = chartOptions({
        chart: { type: "donut" },
        labels: categories.map(c => c.name),
        colors: categories.map(c => c.color),
        stroke: { show: true, width: 2, colors: ["var(--bg-primary, #fff)"] },
        legend: { show: false },
        plotOptions: { pie: { donut: { size: "72%", labels: { show: false } } } },
        tooltip: {
            theme: resolvedTheme === "dark" || resolvedTheme === "blue" ? "dark" : "light",
            fillSeriesColor: false,
            y: { formatter: (val: number, opts?: any) => `${val.toLocaleString()} (${categories[opts?.seriesIndex ?? 0]?.percentage ?? ""})` },
        },
    });

    const chartSeries = categories.map(c => c.value);
    const hasData = chartSeries.some(v => v > 0);

    return (
        <DashboardCard className="flex h-full flex-col" padding="none" style={{ padding: 16, gap: 14 }}>
            <ChartCardHeader title="Message Volume Breakdown" subtitle="By priority level" />
            <div className="flex flex-col gap-0.5">
                <span className="text-[12px] text-text-secondary">Total messages</span>
                <span className="text-[28px] font-bold leading-tight tabular-nums text-text-primary">{totalAmount.toLocaleString()}</span>
            </div>
            <div className="relative h-[240px] w-full">
                {hasData ? (
                    <>
                        <Chart options={options} series={chartSeries} type="donut" width="100%" height="100%" />
                        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                            <span className="text-[18px] font-bold leading-none tabular-nums text-text-primary">
                                {totalAmount > 1000 ? (totalAmount / 1000).toFixed(1) + "k" : totalAmount}
                            </span>
                            <span className="mt-1 text-[11px] text-text-secondary">messages</span>
                        </div>
                    </>
                ) : (
                    <div className="flex h-full items-center justify-center rounded-[10px] border border-dashed border-tertiary text-[12px] text-text-secondary">
                        No messages in this period.
                    </div>
                )}
            </div>
            <ul className="m-0 mt-auto flex list-none flex-col p-0">
                {categories.map((category, index) => (
                    <li
                        key={category.name}
                        className={`flex items-center justify-between gap-3 py-2 ${index < categories.length - 1 ? "border-b border-tertiary" : ""}`}
                    >
                        <span className="flex items-center gap-2">
                            <span className="size-[9px] rounded-full" style={{ backgroundColor: category.color }} aria-hidden />
                            <span className="text-[12.5px] text-text-primary">{category.name}</span>
                        </span>
                        <span className="flex items-baseline gap-2 tabular-nums">
                            <span className="text-[12.5px] font-semibold text-text-primary">{category.value.toLocaleString()}</span>
                            <span className="w-9 text-right text-[12px] text-text-secondary">{category.percentage}</span>
                        </span>
                    </li>
                ))}
            </ul>
        </DashboardCard>
    );
};

export default MessageVolumeBreakdown;
