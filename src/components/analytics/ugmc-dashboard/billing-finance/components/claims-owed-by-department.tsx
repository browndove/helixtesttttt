"use client";

import * as React from "react";
import DashboardCard from "@/components/analytics/ugmc-dashboard/shared/dashboard-card";
import clsx from "clsx";
import ChartCardHeader, { ChartBadge } from "@/components/analytics/ui/ChartCardHeader";

type RoleAssignment = {
    role_id?: string;
    department: string;
    roleName: string;
    priority: string;
    filled: boolean;
};

const ClaimsOwedByDepartment: React.FC<{ data?: any; onEditRole?: (role: any) => void }> = ({ data, onEditRole }) => {
    // Convert role_metrics to display format
    const roleAssignments: RoleAssignment[] = React.useMemo(() => {
        if (!data?.role_metrics || data.role_metrics.length === 0) {
            return [];
        }
        const mapped: RoleAssignment[] = data.role_metrics.map((role: any) => ({
            role_id: role.role_id,
            department: role.department_name,
            roleName: role.role_name,
            priority: role.priority === "critical" ? "Critical" : "Standard",
            filled: role.filled
        }));

        // Show at most 5 rows, preferring a 3 Standard + 2 Critical mix.
        const standard = mapped.filter((r) => r.priority === "Standard");
        const critical = mapped.filter((r) => r.priority === "Critical");
        const selected: RoleAssignment[] = [
            ...standard.slice(0, 3),
            ...critical.slice(0, 2),
        ];

        if (selected.length < 5) {
            const selectedIds = new Set(selected.map((r) => r.role_id ?? `${r.department}|${r.roleName}`));
            const remaining = mapped.filter((r) => !selectedIds.has(r.role_id ?? `${r.department}|${r.roleName}`));
            selected.push(...remaining.slice(0, 5 - selected.length));
        }

        return selected.slice(0, 5);
    }, [data]);
    const th = "px-3 py-2.5 text-left text-[11.5px] font-semibold text-text-secondary";
    const td = "px-3 py-2.5 text-[12.5px]";
    return (
        <DashboardCard className="flex h-full flex-col" padding="none" style={{ padding: 16, gap: 14 }}>
            <ChartCardHeader title="Role Assignment Status" subtitle="Across all departments" />
            {roleAssignments.length === 0 ? (
                <p className="m-0 py-8 text-center text-[12px] text-text-secondary">No roles to show for this period.</p>
            ) : (
                <div className="flex-1 overflow-x-auto">
                    <div className="overflow-hidden rounded-[10px] border border-tertiary">
                        <table className="w-full" style={{ tableLayout: "fixed" }}>
                            <colgroup>
                                <col style={{ width: "28%" }} />
                                <col style={{ width: "32%" }} />
                                <col style={{ width: "20%" }} />
                                <col style={{ width: "20%" }} />
                            </colgroup>
                            <thead>
                                <tr className="border-b border-tertiary bg-secondary">
                                    <th className={th}>Department</th>
                                    <th className={th}>Role</th>
                                    <th className={th}>Priority</th>
                                    <th className={th}>Status</th>
                                </tr>
                            </thead>
                            <tbody>
                                {roleAssignments.map((role, index) => (
                                    <tr
                                        key={role.role_id || role.roleName}
                                        className={clsx(
                                            index < roleAssignments.length - 1 && "border-b border-tertiary",
                                            onEditRole && "cursor-pointer transition-colors hover:bg-secondary/60"
                                        )}
                                        onClick={() => onEditRole?.(role)}
                                    >
                                        <td className={clsx(td, "truncate text-text-primary")} title={role.department}>{role.department}</td>
                                        <td className={clsx(td, "truncate font-medium text-text-primary")} title={role.roleName}>{role.roleName}</td>
                                        <td className={td}>
                                            <ChartBadge tone={role.priority === "Critical" ? "critical" : "neutral"}>{role.priority}</ChartBadge>
                                        </td>
                                        <td className={td}>
                                            <ChartBadge tone={role.filled ? "good" : "warning"}>{role.filled ? "Filled" : "Unfilled"}</ChartBadge>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}
        </DashboardCard>
    );
};

export default ClaimsOwedByDepartment;
