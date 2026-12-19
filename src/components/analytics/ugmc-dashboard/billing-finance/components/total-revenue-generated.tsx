"use client";

import * as React from "react";
import DashboardCard from "@/components/analytics/ugmc-dashboard/shared/dashboard-card";
import dynamic from "next/dynamic";
import { useTheme } from "next-themes";
import ChartCardHeader from "@/components/analytics/ui/ChartCardHeader";
import { BLUE, chartOptions } from "@/components/analytics/ui/analytics-theme";
import ChartExpandButton from "./chart-expand-button";
import FullscreenOverlay from "@/components/analytics/fullscreen-overlay";

const Chart = dynamic(() => import("react-apexcharts"), { ssr: false });

const TotalRevenueGenerated: React.FC<{ data?: any }> = ({ data }) => {
    const { resolvedTheme } = useTheme();
    const [isMaximized, setIsMaximized] = React.useState(false);
    const roles = React.useMemo(() => {
        const list = Array.isArray(data?.top_escalated_roles) ? [...data.top_escalated_roles] : [];
        return list
            .sort((a: any, b: any) => (b?.escalation_count ?? 0) - (a?.escalation_count ?? 0))
            .slice(0, 8);
    }, [data]);

    const fullRoleNames = roles.length
        ? roles.map((r: any) => String(r?.role_name || "Role"))
        : ["No Data"];
    const categories = roles.length
        ? roles.map((r: any) => String(r?.role_name || "Role").slice(0, 18))
        : ["No Data"];
    const escalatedCounts = roles.length
        ? roles.map((r: any) => Number(r?.escalation_count || 0))
        : [0];
    const escalationRateData = roles.length
        ? roles.map((r: any) => {
              const total = Number(r?.total_messages_for_role || 0);
              const esc = Number(r?.escalation_count || 0);
              const denom = total + esc;
              return denom > 0 ? Number(((esc / denom) * 100).toFixed(2)) : 0;
          })
        : [0];
    const maxRate = escalationRateData.length ? Math.max(...escalationRateData) : 0;
    const yAxisMax = maxRate > 0 ? Number((maxRate * 1.15).toFixed(2)) : 10;

    const options = chartOptions({
        chart: { type: "bar" },
        colors: [BLUE[500]],
        xaxis: {
            categories,
            labels: { rotate: -20, hideOverlappingLabels: true, trim: true },
        },
        yaxis: {
            min: 0,
            max: yAxisMax,
            tickAmount: 4,
            labels: { formatter: (val: number) => `${val.toFixed(0)}%` },
        },
        legend: { show: false },
        tooltip: {
            theme: resolvedTheme === "dark" || resolvedTheme === "blue" ? "dark" : "light",
            x: {
                formatter: (_: string | number, opts?: any) => {
                    const idx = opts?.dataPointIndex ?? 0;
                    return fullRoleNames[idx] ?? categories[idx] ?? "Role";
                },
            },
            y: {
                formatter: (val: number, opts?: any) => {
                    const idx = opts?.dataPointIndex ?? 0;
                    const escalated = escalatedCounts[idx] ?? 0;
                    return `${val.toFixed(2)}% escalation rate · ${escalated} escalated`;
                },
            },
        },
    });

    const chartSeries = [{ name: "Escalation Rate", data: escalationRateData }];

    const chartContent = (isModal: boolean = false) => (
        <>
            <ChartCardHeader
                title="Escalation Risk by Role"
                subtitle={`Top non-responder roles · Last ${data?.window_days ?? 30} days`}
                infoText="Escalation rate per role (escalations divided by role message volume)."
                actions={<ChartExpandButton expanded={isModal} onClick={() => setIsMaximized(!isModal)} />}
            />
            <div className={`w-full ${isModal ? "h-[500px]" : "h-[280px]"}`}>
                <Chart options={options} series={chartSeries} type="bar" width="100%" height="100%" />
            </div>
        </>
    );

    return (
        <>
            <DashboardCard className="flex h-full flex-col" padding="none" style={{ padding: 16, gap: 12 }}>
                {chartContent(false)}
            </DashboardCard>
            {isMaximized && (
                <FullscreenOverlay onClose={() => setIsMaximized(false)}>
                    <div className="bg-primary rounded-[14px] w-full max-w-5xl max-h-[90vh] overflow-auto flex flex-col shadow-2xl" style={{ padding: 24, gap: 12 }}>
                        {chartContent(true)}
                    </div>
                </FullscreenOverlay>
            )}
        </>
    );
};

export default TotalRevenueGenerated;
