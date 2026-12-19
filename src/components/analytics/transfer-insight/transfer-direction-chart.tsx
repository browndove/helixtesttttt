"use client";

import dynamic from "next/dynamic";
import Text from "@/components/analytics/text";
import DashboardCard from "@/components/analytics/safety-reports/dashboard-card";
import type { TransferMetricsData } from "@/lib/analytics/transfer-metrics";
import { CHART_FONT, SERIES, chartOptions } from "@/components/analytics/ui/analytics-theme";
import ChartCardHeader from "@/components/analytics/ui/ChartCardHeader";

const Chart = dynamic(() => import("react-apexcharts"), { ssr: false });

type TransferDirectionChartProps = {
    data: TransferMetricsData | null;
    loading?: boolean;
};

const TransferDirectionChart = ({ data, loading }: TransferDirectionChartProps) => {
    const inbound = data?.transfer_requests_inbound ?? 0;
    const outbound = data?.transfer_requests_outbound ?? 0;
    const total = inbound + outbound;

    const options: ApexCharts.ApexOptions = chartOptions({
        chart: { type: "donut" },
        colors: [SERIES[0], SERIES[1]],
        labels: ["Inbound", "Outbound"],
        plotOptions: {
            pie: {
                donut: {
                    labels: {
                        show: true,
                        name: { fontFamily: CHART_FONT, fontSize: "11px", color: "var(--text-secondary)" },
                        value: { fontFamily: CHART_FONT, fontSize: "20px", fontWeight: 700, color: "var(--text-primary)", formatter: (val) => String(val) },
                        total: {
                            show: true,
                            label: "Total",
                            fontFamily: CHART_FONT,
                            fontSize: "11px",
                            color: "var(--text-secondary)",
                            formatter: () => String(total),
                        },
                    },
                },
            },
        },
        legend: { position: "bottom", horizontalAlign: "center" },
        // A thin surface-coloured gap between slices.
        stroke: { width: 2, colors: ["var(--bg-primary, #fff)"] },
    });

    return (
        <DashboardCard className="flex h-full flex-col gap-4" padding="md">
            <ChartCardHeader title="Transfer Direction" subtitle="Inbound vs outbound · Selected period" />
            <div className="flex min-h-[220px] flex-1 items-center justify-center">
                {loading ? (
                    <div className="h-8 w-8 animate-spin rounded-full border-2 border-accent-primary border-t-transparent" />
                ) : total === 0 ? (
                    <Text variant="body-sm" color="text-tertiary">
                        No transfer requests in this period
                    </Text>
                ) : (
                    <Chart options={options} series={[inbound, outbound]} type="donut" width="100%" height={220} />
                )}
            </div>
        </DashboardCard>
    );
};

export default TransferDirectionChart;
