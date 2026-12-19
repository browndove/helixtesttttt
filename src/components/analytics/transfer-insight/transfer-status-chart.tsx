"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import DashboardCard from "@/components/analytics/safety-reports/dashboard-card";
import { RiExpandDiagonalLine } from "react-icons/ri";
import { GrContract } from "react-icons/gr";
import type { TransferMetricsData } from "@/lib/analytics/transfer-metrics";
import { chartLabelStyle } from "./chart-theme";
import { STATUS, chartOptions, barColumnWidth } from "@/components/analytics/ui/analytics-theme";
import ChartCardHeader from "@/components/analytics/ui/ChartCardHeader";

const Chart = dynamic(() => import("react-apexcharts"), { ssr: false });

type TransferStatusChartProps = {
    data: TransferMetricsData | null;
    loading?: boolean;
};

function buildOptions(isModal: boolean, max: number): ApexCharts.ApexOptions {
    return chartOptions({
        chart: { type: "bar", height: isModal ? 500 : 280 },
        // Status colours, each named on the axis: accepted good, declined bad, pending waiting.
        colors: [STATUS.good, STATUS.critical, STATUS.warning],
        plotOptions: { bar: { columnWidth: barColumnWidth(3), distributed: true } },
        xaxis: {
            categories: ["Accepted", "Declined", "Pending"],
            labels: { style: chartLabelStyle },
        },
        yaxis: {
            min: 0,
            max: Math.max(max, 4),
            tickAmount: 4,
            labels: { style: chartLabelStyle, formatter: (val) => Math.round(val).toString() },
        },
        legend: { show: false },
        tooltip: { y: { formatter: (val) => `${val} requests` } },
    });
}

const TransferStatusChart = ({ data, loading }: TransferStatusChartProps) => {
    const [isMaximized, setIsMaximized] = React.useState(false);

    const accepted = data?.transfer_requests_accepted ?? 0;
    const declined = data?.transfer_requests_declined ?? 0;
    const pending = data?.transfer_requests_pending ?? 0;
    const max = Math.max(accepted, declined, pending, 1);
    const series = [{ name: "Requests", data: [accepted, declined, pending] }];

    const chartContent = (isModal: boolean) => (
        <>
            <ChartCardHeader
                title="Request Status"
                subtitle="Accepted, declined and pending · Selected period"
                actions={(
                    <button
                        type="button"
                        onClick={() => setIsMaximized(!isModal)}
                        className="flex size-7 cursor-pointer items-center justify-center rounded-[8px] text-text-secondary transition-colors hover:bg-secondary hover:text-text-primary"
                        title={isModal ? "Close" : "Expand"}
                        aria-label={isModal ? "Close" : "Expand chart"}
                    >
                        {isModal ? <GrContract className="size-3.5" /> : <RiExpandDiagonalLine className="size-4" />}
                    </button>
                )}
            />
            {loading ? (
                <div className="flex h-[280px] items-center justify-center">
                    <div className="h-8 w-8 animate-spin rounded-full border-2 border-accent-primary border-t-transparent" />
                </div>
            ) : (
                <div className={isModal ? "h-[500px]" : "h-[280px]"}>
                    <Chart options={buildOptions(isModal, max)} series={series} type="bar" width="100%" height="100%" />
                </div>
            )}
        </>
    );

    return (
        <>
            <DashboardCard className="flex h-full flex-col gap-4" padding="md">
                {chartContent(false)}
            </DashboardCard>
            {isMaximized && (
                <div
                    className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
                    onClick={() => setIsMaximized(false)}
                    role="presentation"
                >
                    <div
                        className="flex max-h-[90vh] w-full max-w-5xl flex-col gap-4 overflow-auto rounded-[14px] bg-primary p-6 shadow-2xl"
                        onClick={(e) => e.stopPropagation()}
                    >
                        {chartContent(true)}
                    </div>
                </div>
            )}
        </>
    );
};

export default TransferStatusChart;
