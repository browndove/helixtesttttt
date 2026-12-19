"use client";

import * as React from "react";
import DashboardCard from "@/components/analytics/ugmc-dashboard/shared/dashboard-card";
import FullscreenOverlay from "@/components/analytics/fullscreen-overlay";
import ChartCardHeader, { ChartBadge } from "@/components/analytics/ui/ChartCardHeader";
import { STATUS } from "@/components/analytics/ui/analytics-theme";
import ChartExpandButton from "./chart-expand-button";

type DeptCoverageRow = {
    name: string;
    unfilled: number;
    filled: number;
    total: number;
};

type DepartmentMetricInput = {
    department_name?: string;
    filled_roles?: number;
    total_roles?: number;
};

function num(v: unknown): number {
    if (v === null || v === undefined || v === "") return 0;
    const n = typeof v === "string" ? parseFloat(v) : Number(v);
    return Number.isFinite(n) ? n : 0;
}

function truncateDeptName(name: string, max = 18): string {
    if (name.length <= max) return name;
    return `${name.slice(0, max - 1)}…`;
}

function buildDeptCoverageRows(departments?: DepartmentMetricInput[]): DeptCoverageRow[] {
    if (!Array.isArray(departments) || !departments.length) return [];

    return [...departments]
        .map((d) => {
            const total = Math.round(num(d.total_roles));
            const filled = Math.min(Math.round(num(d.filled_roles)), total);
            const unfilled = total > 0 ? Math.max(0, total - filled) : 0;
            const name = String(d.department_name || "").trim();
            if (!name || total <= 0) return null;
            return { name, unfilled, filled, total };
        })
        .filter((row): row is DeptCoverageRow => row !== null)
        .sort((a, b) => b.total - a.total)
        .slice(0, 6);
}

function niceAxisMax(maxValue: number): number {
    if (maxValue <= 0) return 20;
    const step = maxValue <= 10 ? 2 : maxValue <= 25 ? 4 : 5;
    return Math.ceil(maxValue / step) * step;
}

function axisTicks(max: number): number[] {
    if (max <= 0) return [0, 4, 8, 12, 16, 20];
    const step = max <= 10 ? 2 : max <= 25 ? 4 : Math.ceil(max / 5);
    const ticks: number[] = [];
    for (let v = 0; v <= max; v += step) ticks.push(v);
    if (ticks[ticks.length - 1] !== max) ticks.push(max);
    return ticks;
}

interface OutstandingReimbursementProps {
    data?: { department_metrics?: DepartmentMetricInput[] };
}

const OutstandingReimbursement: React.FC<OutstandingReimbursementProps> = ({ data }) => {
    const [isMaximized, setIsMaximized] = React.useState(false);

    const deptRows = React.useMemo(
        () => buildDeptCoverageRows(data?.department_metrics),
        [data?.department_metrics]
    );

    const maxValue = React.useMemo(
        () => niceAxisMax(Math.max(...deptRows.map((i) => i.total), 0)),
        [deptRows]
    );

    const totalUnfilled = React.useMemo(
        () => deptRows.reduce((sum, i) => sum + i.unfilled, 0),
        [deptRows]
    );

    const xTicks = React.useMemo(() => axisTicks(maxValue), [maxValue]);

    const chartContent = (isModal: boolean = false) => (
        <>
            <ChartCardHeader
                title="Dept. Coverage & Escalations"
                subtitle="Filled vs unfilled roles by department"
                actions={
                    <>
                        <ChartBadge>{deptRows.length ? totalUnfilled.toLocaleString() : "—"} unfilled</ChartBadge>
                        <ChartExpandButton expanded={isModal} onClick={() => setIsMaximized(!isModal)} />
                    </>
                }
            />

            {deptRows.length === 0 ? (
                <p className="m-0 py-8 text-center text-[12px] text-text-secondary">
                    No department role coverage data for this period.
                </p>
            ) : (
                <div className="flex flex-col gap-2">
                    <div className="flex flex-col gap-3">
                        {deptRows.map((dept) => (
                            <div
                                key={dept.name}
                                className="flex items-center gap-3"
                                title={`${dept.name}: ${dept.filled} filled, ${dept.unfilled} unfilled of ${dept.total}`}
                            >
                                <span className="w-[120px] shrink-0 truncate text-[12px] text-text-secondary">
                                    {truncateDeptName(dept.name)}
                                </span>
                                <div className="flex h-[22px] flex-1 gap-[2px]">
                                    {dept.unfilled > 0 && (
                                        <div
                                            className="h-full rounded-l-[4px] transition-[width] duration-500"
                                            style={{ width: `${(dept.unfilled / maxValue) * 100}%`, backgroundColor: STATUS.critical }}
                                        />
                                    )}
                                    {dept.filled > 0 && (
                                        <div
                                            className={`h-full rounded-r-[4px] transition-[width] duration-500 ${dept.unfilled > 0 ? "" : "rounded-l-[4px]"}`}
                                            style={{ width: `${(dept.filled / maxValue) * 100}%`, backgroundColor: STATUS.good }}
                                        />
                                    )}
                                </div>
                            </div>
                        ))}
                    </div>
                    <div className="ml-[132px] flex justify-between">
                        {xTicks.map((val) => (
                            <span key={val} className="text-[11px] tabular-nums text-text-secondary">
                                {val}
                            </span>
                        ))}
                    </div>
                </div>
            )}

            <div className="mt-auto flex items-center gap-4 pt-1">
                <span className="flex items-center gap-1.5 text-[12px] text-text-secondary">
                    <span className="size-[9px] rounded-full" style={{ backgroundColor: STATUS.critical }} aria-hidden />
                    Unfilled
                </span>
                <span className="flex items-center gap-1.5 text-[12px] text-text-secondary">
                    <span className="size-[9px] rounded-full" style={{ backgroundColor: STATUS.good }} aria-hidden />
                    Filled
                </span>
            </div>
        </>
    );

    return (
        <>
            <DashboardCard className="flex h-full flex-col" padding="none" style={{ padding: 16, gap: 14 }}>
                {chartContent(false)}
            </DashboardCard>
            {isMaximized && (
                <FullscreenOverlay onClose={() => setIsMaximized(false)}>
                    <div
                        className="bg-primary rounded-[14px] w-full max-w-5xl max-h-[90vh] overflow-auto flex flex-col shadow-2xl"
                        style={{ padding: 24, gap: 14 }}
                    >
                        {chartContent(true)}
                    </div>
                </FullscreenOverlay>
            )}
        </>
    );
};

export default OutstandingReimbursement;
