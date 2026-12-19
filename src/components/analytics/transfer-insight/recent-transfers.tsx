"use client";

import * as React from "react";
import Text from "@/components/analytics/text";
import DashboardCard from "@/components/analytics/safety-reports/dashboard-card";
import { RiExpandDiagonalLine } from "react-icons/ri";
import { GrContract } from "react-icons/gr";
import type { TransferMetricsData } from "@/lib/analytics/transfer-metrics";
import { TRANSFER_FACILITY_TOP_N } from "./chart-theme";
import { BLUE } from "@/components/analytics/ui/analytics-theme";
import ChartCardHeader, { ChartBadge } from "@/components/analytics/ui/ChartCardHeader";

type TransferByFacilityChartProps = {
    data: TransferMetricsData | null;
    loading?: boolean;
};

const TransferByFacilityChart = ({ data, loading }: TransferByFacilityChartProps) => {
    const [isMaximized, setIsMaximized] = React.useState(false);
    const rows = React.useMemo(() => {
        const list = [...(data?.transfer_by_counterparty_facility ?? [])];
        list.sort((a, b) => b.total_transfer_requests - a.total_transfer_requests);
        return list.slice(0, TRANSFER_FACILITY_TOP_N);
    }, [data]);

    const total = rows.reduce((sum, r) => sum + r.total_transfer_requests, 0);
    const maxValue = Math.max(...rows.map((r) => r.total_transfer_requests), 1);
    const xAxisTicks = React.useMemo(
        () =>
            [
                ...new Set([
                    0,
                    Math.ceil(maxValue / 4),
                    Math.ceil(maxValue / 2),
                    Math.ceil((3 * maxValue) / 4),
                    maxValue,
                ]),
            ],
        [maxValue]
    );

    const chartContent = (isModal: boolean) => (
        <>
            <ChartCardHeader
                title="Transfers by Facility"
                subtitle="Counterparty facilities · Selected period"
                actions={(
                    <>
                        <ChartBadge>{total} Total</ChartBadge>
                        <button
                            type="button"
                            onClick={() => setIsMaximized(!isModal)}
                            className="flex size-7 cursor-pointer items-center justify-center rounded-[8px] text-text-secondary transition-colors hover:bg-secondary hover:text-text-primary"
                            title={isModal ? "Close" : "Expand"}
                            aria-label={isModal ? "Close" : "Expand chart"}
                        >
                            {isModal ? <GrContract className="size-3.5" /> : <RiExpandDiagonalLine className="size-4" />}
                        </button>
                    </>
                )}
            />
            {loading ? (
                <div className="flex flex-1 items-center justify-center py-16">
                    <div className="h-8 w-8 animate-spin rounded-full border-2 border-accent-primary border-t-transparent" />
                </div>
            ) : rows.length === 0 ? (
                <Text variant="body-sm" color="text-tertiary" className="py-12 text-center">
                    No counterparty transfers in this period
                </Text>
            ) : (
                <>
                    <div className="flex flex-1 flex-col gap-3">
                        {rows.map((item) => (
                            <div
                                key={item.counterparty_facility_id}
                                className="flex items-center gap-[10px]"
                                title={`${item.counterparty_facility_name}: ${item.total_transfer_requests} request${item.total_transfer_requests === 1 ? "" : "s"}`}
                            >
                                <Text variant="body-xs" color="text-secondary" className="w-[100px] shrink-0 truncate">
                                    {item.counterparty_facility_name}
                                </Text>
                                <div className="h-[14px] flex-1">
                                    <div
                                        className="h-full rounded-r-[4px] transition-[width] duration-500 ease-out"
                                        style={{
                                            width: `${Math.max(1, (item.total_transfer_requests / maxValue) * 100)}%`,
                                            background: BLUE[500],
                                        }}
                                    />
                                </div>
                                <Text variant="body-xs" color="text-secondary" className="w-8 shrink-0 text-right tabular-nums">
                                    {item.total_transfer_requests}
                                </Text>
                            </div>
                        ))}
                    </div>
                    <div className="ml-[110px] flex justify-between pr-8">
                        {xAxisTicks.map((val, index) => (
                            <Text key={`axis-tick-${index}`} variant="body-xs" color="text-tertiary">
                                {val}
                            </Text>
                        ))}
                    </div>
                </>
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

export default TransferByFacilityChart;
