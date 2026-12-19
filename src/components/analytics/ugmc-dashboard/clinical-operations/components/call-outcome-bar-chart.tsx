"use client";

import * as React from "react";
import { useEffect, useMemo, useState } from "react";
import Text from "@/components/analytics/text";
import DashboardCard from "@/components/analytics/ugmc-dashboard/shared/dashboard-card";
import dynamic from "next/dynamic";
import { RiExpandDiagonalLine } from "react-icons/ri";
import { GrContract } from "react-icons/gr";
import ChartCardHeader, { ChartBadge } from "@/components/analytics/ui/ChartCardHeader";
import { chartOptions as themed, SERIES } from "@/components/analytics/ui/analytics-theme";
import FullscreenOverlay from "@/components/analytics/fullscreen-overlay";
import { formatDurationSeconds } from "@/lib/analytics/distribution-metrics";
import {
    type CallMetricsSlice,
    formatRoleName,
    hasAnsweredDuration,
    hasInboundOutcomes,
    hasOutboundOutcomes,
    num,
    pickTypicalSeconds,
    sortInboundDepartmentsByVolume,
    sortInboundRolesByVolume,
    sortOutboundDepartmentsByVolume,
    sortOutboundRolesByVolume,
    truncateLabel,
} from "./call-metrics-helpers";

const Chart = dynamic(() => import("react-apexcharts"), { ssr: false });

export type CallChartDirection = "inbound" | "outbound";
export type CallChartDimension = "department" | "role";

type BarChartSeries = { name: string; data: number[] }[];

type ChartBuildResult = {
    categories: string[];
    fullNames: string[];
    series: BarChartSeries;
    chartYMax: number;
    hasOutcomes: boolean;
    summaryAnswered: number;
    summaryNegative: number;
};

function truncateCategory(name: string, max = 14): string {
    return truncateLabel(name, max);
}

function sumSeries(data: number[]): number {
    return data.reduce((sum, n) => sum + n, 0);
}

const EMPTY_CHART: ChartBuildResult = {
    categories: [],
    fullNames: [],
    series: [],
    chartYMax: 80,
    hasOutcomes: false,
    summaryAnswered: 0,
    summaryNegative: 0,
};

function buildChartData(
    callMetrics: CallMetricsSlice | undefined,
    direction: CallChartDirection,
    dimension: CallChartDimension,
    limit: number
): ChartBuildResult {
    const isOutbound = direction === "outbound";
    const isRole = dimension === "role";

    if (isOutbound) {
        const rows = isRole
            ? sortOutboundRolesByVolume(callMetrics, limit)
            : sortOutboundDepartmentsByVolume(callMetrics, limit);

        if (!rows.length) return EMPTY_CHART;

        const fullNames = isRole
            ? (rows as ReturnType<typeof sortOutboundRolesByVolume>).map((r) =>
                  formatRoleName(r.role_name)
              )
            : (rows as ReturnType<typeof sortOutboundDepartmentsByVolume>).map((d) => d.department_name);
        const categories = fullNames.map((name) => truncateCategory(name));
        const hasOutcomes = rows.some(hasOutboundOutcomes);

        if (hasOutcomes) {
            const answeredData = rows.map((r) => num(r.answered_calls));
            const unansweredData = rows.map((r) => num(r.unanswered_calls));
            const peak = Math.max(...answeredData, ...unansweredData, 0);
            return {
                categories,
                fullNames,
                chartYMax: peak <= 0 ? 80 : Math.ceil((peak * 1.15) / 10) * 10,
                hasOutcomes: true,
                summaryAnswered: sumSeries(answeredData),
                summaryNegative: sumSeries(unansweredData),
                series: [
                    { name: "Answered", data: answeredData },
                    { name: "Unanswered", data: unansweredData },
                ],
            };
        }

        const volumeData = rows.map((r) => num(r.total_calls_made));
        const peak = Math.max(...volumeData, 0);
        return {
            categories,
            fullNames,
            chartYMax: peak <= 0 ? 80 : Math.ceil((peak * 1.15) / 10) * 10,
            hasOutcomes: false,
            summaryAnswered: sumSeries(volumeData),
            summaryNegative: 0,
            series: [{ name: "Calls placed", data: volumeData }],
        };
    }

    const rows = isRole
        ? sortInboundRolesByVolume(callMetrics, limit)
        : sortInboundDepartmentsByVolume(callMetrics, limit);

    if (!rows.length) return EMPTY_CHART;

    const fullNames = isRole
        ? (rows as ReturnType<typeof sortInboundRolesByVolume>).map((r) => formatRoleName(r.role_name))
        : (rows as ReturnType<typeof sortInboundDepartmentsByVolume>).map((d) => d.department_name);
    const categories = fullNames.map((name) => truncateCategory(name));
    const answeredData = rows.map((r) => num(r.answered_calls));
    const missedData = rows.map((r) => num(r.missed_calls));
    const peak = Math.max(...answeredData, ...missedData, 0);

    return {
        categories,
        fullNames,
        chartYMax: peak <= 0 ? 80 : Math.ceil((peak * 1.15) / 10) * 10,
        hasOutcomes: rows.some(hasInboundOutcomes),
        summaryAnswered: sumSeries(answeredData),
        summaryNegative: sumSeries(missedData),
        series: [
            { name: "Answered", data: answeredData },
            { name: "Missed", data: missedData },
        ],
    };
}

export type CallOutcomeBarChartProps = {
    callMetrics?: CallMetricsSlice;
    direction: CallChartDirection;
    dimension: CallChartDimension;
    title: string;
    infoText: string;
    limit?: number;
    showLiveBadge?: boolean;
    headerExtra?: React.ReactNode;
    emptyLabel?: string;
};

const CallOutcomeBarChart: React.FC<CallOutcomeBarChartProps> = ({
    callMetrics,
    direction,
    dimension,
    title,
    infoText,
    limit = dimension === "role" ? 4 : 6,
    showLiveBadge = false,
    headerExtra,
    emptyLabel,
}) => {
    const [isFullscreen, setIsFullscreen] = useState(false);

    const isOutbound = direction === "outbound";
    const positiveLabel = "Answered";
    const negativeLabel = isOutbound ? "Unanswered" : "Missed";
    const hasAnswered = isOutbound && hasAnsweredDuration(callMetrics);
    const typicalSeconds = isOutbound ? pickTypicalSeconds(callMetrics?.answered) : null;

    const chart = useMemo(
        () => buildChartData(callMetrics, direction, dimension, limit),
        [callMetrics, direction, dimension, limit]
    );

    const positiveTotal = chart.summaryAnswered;
    const negativeTotal = chart.summaryNegative;
    const showStats =
        chart.categories.length > 0 &&
        (positiveTotal > 0 || negativeTotal > 0 || chart.series.some((s) => s.data.some((v) => v > 0)));

    useEffect(() => {
        document.body.style.overflow = isFullscreen ? "hidden" : "unset";
        return () => {
            document.body.style.overflow = "unset";
        };
    }, [isFullscreen]);

    // Answered first (blue), the negative outcome second (orange); one series is volume in blue.
    const colors = useMemo(() => (chart.series.length > 1 ? [SERIES[0], SERIES[1]] : [SERIES[0]]), [chart]);

    const chartOptions: ApexCharts.ApexOptions = useMemo(
        () => themed({
            chart: { type: "bar" },
            colors,
            plotOptions: { bar: { horizontal: false, columnWidth: chart.series.length > 1 ? "56%" : "40%" } },
            stroke: { show: true, width: 2, colors: ["transparent"] },
            xaxis: {
                categories: chart.categories,
                labels: { rotate: 0, trim: true },
            },
            yaxis: { min: 0, max: chart.chartYMax, tickAmount: 4 },
            legend: { show: chart.series.length > 1 },
            tooltip: {
                shared: true,
                intersect: false,
                x: { formatter: (_val, opts) => chart.fullNames[opts?.dataPointIndex ?? 0] ?? String(_val) },
                y: { formatter: (val) => `${val} calls` },
            },
        }),
        [chart, colors]
    );

    const defaultEmpty =
        dimension === "role"
            ? "No role breakdown available for this period."
            : "No department breakdown available for this period.";

    const chartBody = (heightClass: string) => (
        <div className={`call-outcome-chart w-full min-h-[260px] ${heightClass}`}>
            {chart.categories.length > 0 ? (
                <Chart
                    options={chartOptions}
                    series={chart.series}
                    type="bar"
                    width="100%"
                    height="100%"
                />
            ) : (
                <div className="flex h-full items-center justify-center px-4">
                    <Text variant="body-sm" color="text-secondary" className="text-center">
                        {emptyLabel ?? defaultEmpty}
                    </Text>
                </div>
            )}
        </div>
    );

    const panel = (chartHeightClass: string) => (
        <div className="flex h-full min-h-0 flex-col gap-4">
            <ChartCardHeader
                title={title}
                infoText={infoText}
                actions={
                    <>
                        {showLiveBadge ? <ChartBadge tone="good">Live</ChartBadge> : null}
                        <button
                            type="button"
                            aria-label={isFullscreen ? "Exit full screen" : "Full screen"}
                            className="flex size-[28px] items-center justify-center rounded-[8px] text-text-secondary transition-colors hover:bg-secondary hover:text-text-primary"
                            onClick={() => setIsFullscreen(!isFullscreen)}
                        >
                            {isFullscreen ? <GrContract className="size-[14px]" /> : <RiExpandDiagonalLine className="size-[14px]" />}
                        </button>
                    </>
                }
            />

            {isOutbound ? (
                <div className="flex min-h-[58px] flex-wrap gap-3">
                    {hasAnswered && typicalSeconds != null ? (
                        <div className="rounded-[10px] bg-secondary px-3 py-2">
                            <div className="text-[12px] text-text-secondary">Avg answered call duration</div>
                            <div className="text-[16px] font-bold tabular-nums text-text-primary">
                                {formatDurationSeconds(typicalSeconds)}
                            </div>
                        </div>
                    ) : null}
                    {headerExtra}
                </div>
            ) : (
                headerExtra
            )}

            <div className="flex flex-wrap gap-3">
                {[
                    { label: positiveLabel, value: positiveTotal, color: colors[0] },
                    { label: negativeLabel, value: negativeTotal, color: SERIES[1] },
                ].map((stat) => (
                    <div key={stat.label} className="flex min-w-[140px] flex-1 flex-col rounded-[10px] bg-secondary px-3 py-2">
                        <span className="flex items-center gap-1.5 text-[12px] text-text-secondary">
                            <i className="size-2 rounded-full" style={{ background: stat.color }} aria-hidden />
                            {stat.label}
                        </span>
                        <span className="text-[20px] font-bold tabular-nums text-text-primary">
                            {showStats ? stat.value.toLocaleString() : "—"}
                        </span>
                    </div>
                ))}
            </div>

            {chartBody(chartHeightClass)}
        </div>
    );

    return (
        <>
            <DashboardCard
                className="flex h-full min-h-0 min-w-[320px] flex-1 flex-col"
                padding="md"
            >
                {panel("flex-1")}
            </DashboardCard>

            {isFullscreen ? (
                <FullscreenOverlay
                    onClose={() => setIsFullscreen(false)}
                    panelClassName="bg-transparent shadow-none p-0 w-full!"
                >
                    <DashboardCard
                        className="flex w-[80vw]! flex-col"
                        padding="md"
                    >
                        {panel("h-[600px]")}
                    </DashboardCard>
                </FullscreenOverlay>
            ) : null}
        </>
    );
};

export default CallOutcomeBarChart;
