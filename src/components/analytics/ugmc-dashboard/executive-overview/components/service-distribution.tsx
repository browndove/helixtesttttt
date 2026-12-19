'use client';

import { useState, useMemo } from "react";
import Text from "@/components/analytics/text";
import RoleCoverageModal from "./RoleCoverageModal";
import { SERIES } from "@/components/analytics/ui/analytics-theme";
import ChartCardHeader from "@/components/analytics/ui/ChartCardHeader";

const infoText = "Top departments by role count showing filled vs total positions and fill rate percentages.";

export interface DepartmentMetricItem {
    department_name: string;
    role_fill_rate_percent: number;
    filled_roles: number;
    total_roles: number;
    critical_messages_sent: number;
    escalation_rate_vs_dept_critical_messages_percent: number;
    critical_role_fill_rate_percent: number;
    critical_filled_roles: number;
    critical_total_roles: number;
}

interface ServiceDistributionProps {
    departments?: DepartmentMetricItem[];
}

/** Hex colour at a given opacity, for soft fills behind a series colour. */
function tint(hex: string, alpha: number): string {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/** Bubble sizes and positions for the top three departments (largest first). */
const BUBBLES = [
    { size: 110, left: 0, top: 0, text: "text-[20px]" },
    { size: 82, left: 98, top: 26, text: "text-[15px]" },
    { size: 66, left: 64, top: 84, text: "text-[13px]" },
] as const;

const ServiceDistribution = ({ departments = [] }: ServiceDistributionProps) => {
    const [modalOpen, setModalOpen] = useState(false);

    // Take top 3 departments by total_roles
    const depsKey = JSON.stringify(departments);
    const top3 = useMemo(() =>
        [...departments]
            .sort((a, b) => b.total_roles - a.total_roles)
            .slice(0, 3),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [depsKey]
    );

    return (
        <div className="@container min-w-0 box-border flex h-full min-h-0 w-full flex-col gap-4 bg-primary rounded-[14px] border border-[rgba(15,23,42,0.08)] p-4">
            <ChartCardHeader
                title="Role Coverage"
                subtitle="Critical & standard role fill rates"
                infoText={infoText}
                actions={
                    <button
                        type="button"
                        onClick={() => setModalOpen(true)}
                        className="h-[28px] whitespace-nowrap rounded-[8px] bg-accent-primary/10 px-2.5 text-xs font-semibold text-accent-primary transition-colors hover:bg-accent-primary/20"
                        title="View detailed role coverage by department"
                    >
                        View more
                    </button>
                }
            />

            <div className="flex min-w-0 w-full flex-col items-stretch gap-5 @md:flex-row @md:items-start @md:justify-between @md:gap-5">
                {/* Left: one bubble per department, sized by rank */}
                <div className="mx-auto flex h-[158px] w-full max-w-[200px] shrink-0 flex-col overflow-hidden @md:mx-0">
                    <div className="relative h-[158px] w-full max-w-[200px] overflow-hidden">
                        {top3.map((dept, index) => {
                            const b = BUBBLES[index];
                            const color = SERIES[index];
                            return (
                                <div
                                    key={dept.department_name}
                                    className="absolute flex items-center justify-center rounded-full"
                                    style={{ width: b.size, height: b.size, left: b.left, top: b.top, background: tint(color, 0.16) }}
                                    title={`${dept.department_name}: ${Math.round(dept.role_fill_rate_percent)}% filled`}
                                >
                                    <span className={`${b.text} font-bold tabular-nums text-text-primary`}>
                                        {Math.round(dept.role_fill_rate_percent)}%
                                    </span>
                                </div>
                            );
                        })}
                    </div>
                </div>

                {/* Right: legend */}
                <div className="flex min-w-0 w-full flex-col gap-2">
                    {top3.length === 0 && (
                        <Text variant="body-sm" color="text-secondary" className="text-center py-4">No department data</Text>
                    )}
                    {top3.map((dept, index) => {
                        const color = SERIES[index];
                        return (
                            <div
                                key={dept.department_name}
                                className="flex min-w-0 w-full items-center justify-between gap-2 rounded-[10px] px-2.5 py-2"
                                style={{ background: tint(color, 0.08) }}
                            >
                                <div className="flex min-w-0 flex-1 items-center gap-2">
                                    <span className="size-[8px] shrink-0 rounded-full" style={{ background: color }} aria-hidden />
                                    <div className="flex min-w-0 flex-1 flex-col">
                                        <Text variant="body-sm" color="text-secondary" truncate title={dept.department_name} className="leading-tight">
                                            {dept.department_name}
                                        </Text>
                                        <Text variant="body-md-semibold" color="text-primary" className="truncate leading-tight tabular-nums">
                                            {dept.filled_roles}/{dept.total_roles}
                                        </Text>
                                    </div>
                                </div>
                                <Text variant="body-sm-semibold" color="text-primary" className="shrink-0 tabular-nums leading-tight">
                                    {Math.round(dept.role_fill_rate_percent)}%
                                </Text>
                            </div>
                        );
                    })}
                </div>
            </div>

            <RoleCoverageModal
                isOpen={modalOpen}
                onClose={() => setModalOpen(false)}
                departments={departments}
            />
        </div>
    );
};

export default ServiceDistribution;
