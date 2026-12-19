"use client";

import * as React from "react";
import Text from "@/components/analytics/text";
import DashboardCard from "@/components/analytics/ugmc-dashboard/shared/dashboard-card";
import dynamic from "next/dynamic";
import ChartCardHeader from "@/components/analytics/ui/ChartCardHeader";
import { chartOptions as themed, seriesColors } from "@/components/analytics/ui/analytics-theme";
import {
    type CallMetricsSlice,
    getTopDepartments,
    num,
    truncateLabel,
} from "./call-metrics-helpers";

const infoText = "Distribution of outbound call volume across initiating departments.";

const Chart = dynamic(() => import("react-apexcharts"), { ssr: false });

type LegendItemProps = { color: string; label: string; value: string };

const LegendItem: React.FC<LegendItemProps> = ({ color, label, value }) => (
    <div className="flex items-center justify-between gap-3 text-[12px]">
        <div className="flex min-w-0 items-center gap-2">
            <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
            <span className="truncate text-text-secondary">{label}</span>
        </div>
        <span className="shrink-0 font-semibold tabular-nums text-text-primary">{value}</span>
    </div>
);

interface PharmacyPrescriptionProps {
    callMetrics?: CallMetricsSlice;
}

const PharmacyPrescription: React.FC<PharmacyPrescriptionProps> = ({ callMetrics }) => {
    const deptSlice = React.useMemo(() => getTopDepartments(callMetrics, 4), [callMetrics]);
    const chartSeries = React.useMemo(
        () => deptSlice.map((d) => num(d.total_calls_made)),
        [deptSlice]
    );
    const totalCalls = React.useMemo(
        () => chartSeries.reduce((sum, n) => sum + n, 0),
        [chartSeries]
    );
    const hasData = totalCalls > 0;

    const colors = React.useMemo(() => seriesColors(deptSlice.length), [deptSlice.length]);

    const legendItems = React.useMemo(() => {
        return deptSlice.map((d, i) => {
            const calls = num(d.total_calls_made);
            const pct = totalCalls > 0 ? ((calls / totalCalls) * 100).toFixed(0) : "0";
            return {
                color: colors[i],
                label: truncateLabel(d.department_name, 20),
                value: `${calls.toLocaleString()} calls (${pct}%)`,
            };
        });
    }, [deptSlice, totalCalls, colors]);

    const chartOptions: ApexCharts.ApexOptions = React.useMemo(() => themed({
        chart: { type: "donut" },
        colors: hasData ? colors : ["#e6eaf0"],
        labels: deptSlice.map((d) => truncateLabel(d.department_name, 28)),
        plotOptions: { pie: { donut: { size: "70%", labels: { show: false } } } },
        stroke: { show: true, width: 2, colors: ["var(--bg-primary, #fff)"] },
        legend: { show: false },
        tooltip: {
            enabled: hasData,
            fillSeriesColor: false,
            y: {
                formatter: (value: number) =>
                    `${value.toLocaleString()} calls${totalCalls > 0 ? ` (${Math.round((value / totalCalls) * 100)}%)` : ""}`,
            },
        },
    }), [colors, deptSlice, hasData, totalCalls]);

    const chartSeriesData = hasData ? chartSeries : [1];

    return (
        <DashboardCard className="flex h-full flex-col gap-4">
            <ChartCardHeader title="Calls by Department" subtitle="Share of outbound calls" infoText={infoText} />
            <div className="flex flex-1 items-center justify-center">
                {hasData ? (
                    <div className="relative h-[200px] w-[200px]">
                        <Chart options={chartOptions} series={chartSeriesData} type="donut" width="100%" height="100%" />
                        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                            <span className="text-[24px] font-bold leading-none tabular-nums text-text-primary">
                                {totalCalls.toLocaleString()}
                            </span>
                            <span className="mt-1 text-[12px] text-text-secondary">Calls</span>
                        </div>
                    </div>
                ) : (
                    <Text variant="body-sm" color="text-secondary" className="px-6 text-center">
                        No department breakdown available for this period.
                    </Text>
                )}
            </div>
            {hasData && (
                <div className="mt-auto flex flex-col gap-2">
                    {legendItems.map((item) => (
                        <LegendItem key={item.label} {...item} />
                    ))}
                </div>
            )}
        </DashboardCard>
    );
};

export default PharmacyPrescription;
