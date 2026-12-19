'use client';

import { useEffect, useMemo, useRef } from "react";
import dynamic from "next/dynamic";
import { useTheme } from "next-themes";
import FullscreenOverlay from "@/components/analytics/fullscreen-overlay";
import { fillDailyMessageVolumePeriod } from "@/lib/analytics/daily-volume";
import { BLUE, STATUS, chartOptions as themedOptions } from "@/components/analytics/ui/analytics-theme";
import ChartCardHeader from "@/components/analytics/ui/ChartCardHeader";
import ExpandButton from "./expand-button";

const Chart = dynamic(() => import("react-apexcharts"), { ssr: false });

const infoText = "Weekly trend of critical vs standard message volumes showing communication patterns over the last 7 days.";

export interface DailyVolumeItem {
    day: string;
    total_messages: number;
    critical_messages: number;
    standard_messages: number;
}

interface DailyPatientFlowProps {
    isFullscreen?: boolean;
    onToggleFullscreen?: () => void;
    dailyVolume?: DailyVolumeItem[];
}

/** Compute a nice round y-axis max that divides evenly into `ticks` intervals */
function niceMax(rawMax: number, ticks: number): number {
    if (rawMax <= 0) return ticks;
    const rawStep = rawMax / ticks;
    const magnitude = Math.pow(10, Math.floor(Math.log10(rawStep)));
    const residual = rawStep / magnitude;
    let niceStep: number;
    if (residual <= 1) niceStep = 1 * magnitude;
    else if (residual <= 2) niceStep = 2 * magnitude;
    else if (residual <= 5) niceStep = 5 * magnitude;
    else niceStep = 10 * magnitude;
    return niceStep * ticks;
}

const TICK_COUNT = 5;

const DailyPatientFlow = ({ isFullscreen = false, onToggleFullscreen, dailyVolume = [] }: DailyPatientFlowProps) => {
    const { resolvedTheme } = useTheme();
    const hasMounted = useRef(false);

    useEffect(() => { hasMounted.current = true; }, []);

    // Always last 7 calendar days (zeros when a day had no messages)
    const volKey = JSON.stringify(dailyVolume);
    const last7 = useMemo(
        () => fillDailyMessageVolumePeriod(dailyVolume, 7),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [volKey]
    );
    const dayLabels = useMemo(
        () =>
            last7.map((d) => {
                const date = new Date(`${d.day}T12:00:00`);
                return date.toLocaleDateString("en-US", { weekday: "short" }).toUpperCase();
            }),
        [last7]
    );

    const stackedMax = useMemo(() => {
        return Math.max(
            ...last7.map((d) => d.standard_messages + d.critical_messages),
            1
        );
    }, [last7]);

    const yAxisMax = useMemo(() => niceMax(stackedMax, TICK_COUNT), [stackedMax]);

    // Prevent body scroll when fullscreen
    useEffect(() => {
        if (isFullscreen) {
            document.body.style.overflow = 'hidden';
        } else {
            document.body.style.overflow = 'unset';
        }
        return () => {
            document.body.style.overflow = 'unset';
        };
    }, [isFullscreen]);

    const tooltipTheme = resolvedTheme === "dark" || resolvedTheme === "blue" ? "dark" : "light";

    const chartOptions = useMemo(() => themedOptions({
        chart: {
            type: "bar",
            stacked: true,
            redrawOnParentResize: true,
            animations: { enabled: !hasMounted.current, dynamicAnimation: { enabled: false } },
        },
        // Critical is a state, so it takes the status red; standard is the Helix blue.
        colors: [BLUE[500], STATUS.critical],
        plotOptions: { bar: { borderRadiusWhenStacked: "last", columnWidth: "50%" } },
        xaxis: { categories: dayLabels },
        yaxis: {
            min: 0,
            max: yAxisMax,
            tickAmount: TICK_COUNT,
            labels: { formatter: (val: number) => Math.round(val).toString() },
        },
        legend: { horizontalAlign: "center" },
        tooltip: {
            theme: tooltipTheme,
            y: { formatter: (val: number) => `${Math.round(val).toLocaleString()} messages` },
        },
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }), [volKey, yAxisMax, tooltipTheme]);

    const chartSeries = useMemo(() => [
        {
            name: "Standard",
            data: last7.map(d => d.standard_messages),
        },
        {
            name: "Critical",
            data: last7.map(d => d.critical_messages),
        },
        // eslint-disable-next-line react-hooks/exhaustive-deps
    ], [volKey]);

    const ChartContent = ({
        width,
        height
    }: {
        width?: string;
        height?: string;
    }) => {
        return (
            <div className="bg-primary rounded-[14px] border border-[rgba(15,23,42,0.08)] flex h-full min-w-0 w-full flex-col overflow-hidden p-4">
                <ChartCardHeader
                    title="Message Trends"
                    subtitle="Critical vs standard messages, last 7 days"
                    infoText={infoText}
                    actions={onToggleFullscreen ? <ExpandButton expanded={isFullscreen} onClick={onToggleFullscreen} /> : undefined}
                />

                {/* Chart — inline padding so inset survives Apex + flex parents */}
                <div
                    className="min-w-0 w-full h-[240px] min-[900px]:h-[280px] overflow-hidden"
                    style={{
                        boxSizing: "border-box",
                        paddingTop: 12,
                        paddingLeft: 0,
                        paddingRight: 0,
                        paddingBottom: 0,
                        width: width ?? "100%",
                        height: height ?? undefined,
                    }}
                >
                    <Chart
                        options={chartOptions}
                        series={chartSeries}
                        type="bar"
                        width="100%"
                        height="100%"
                    />
                </div>

            </div>
        )
    }

    return (
        <>
            <ChartContent />
            {
                isFullscreen && onToggleFullscreen && (
                    <FullscreenOverlay
                        onClose={onToggleFullscreen}
                        panelClassName="bg-transparent shadow-none p-0 w-fit!"
                    >
                        <ChartContent height="60vh" />
                    </FullscreenOverlay>
                )
            }
        </>
    )
};

export default DailyPatientFlow;
