"use client";

import * as React from "react";
import DashboardCard from "@/components/analytics/ugmc-dashboard/shared/dashboard-card";
import ChartCardHeader, { ChartBadge } from "@/components/analytics/ui/ChartCardHeader";

type EscalatedRoleRow = {
    role_id?: string;
    role_name: string;
    escalation_count: number;
    total_messages_for_role?: number;
};

function unwrapAnalyticsPayload(data?: Record<string, unknown>): Record<string, unknown> | undefined {
    if (!data) return undefined;
    const inner = data.data;
    if (inner && typeof inner === "object" && !Array.isArray(inner)) {
        return inner as Record<string, unknown>;
    }
    return data;
}

function num(v: unknown): number {
    if (v === null || v === undefined) return 0;
    const n = typeof v === "string" ? parseFloat(v) : Number(v);
    return Number.isFinite(n) ? n : 0;
}

const TopVendors: React.FC<{ data?: Record<string, unknown> }> = ({ data }) => {
    const root = unwrapAnalyticsPayload(data);

    const roleDeptById = React.useMemo(() => {
        const m = new Map<string, string>();
        const metrics = root?.role_metrics as { role_id?: string; department_name?: string }[] | undefined;
        if (!Array.isArray(metrics)) return m;
        for (const r of metrics) {
            const id = String(r.role_id || "").trim();
            if (id) m.set(id, String(r.department_name || "").trim());
        }
        return m;
    }, [root]);

    const rows = React.useMemo(() => {
        const list = root?.top_escalated_roles as EscalatedRoleRow[] | undefined;
        if (Array.isArray(list) && list.length > 0) {
            return [...list]
                .sort((a, b) => num(b.escalation_count) - num(a.escalation_count))
                .slice(0, 5)
                .map((r, i) => ({
                    rank: i + 1,
                    name: String(r.role_name || "Role").trim() || "Role",
                    department: (r.role_id && roleDeptById.get(String(r.role_id))) || "—",
                    escalations: num(r.escalation_count),
                    messages: num(r.total_messages_for_role),
                }));
        }

        const rm = root?.role_metrics as {
            role_id?: string;
            role_name?: string;
            department_name?: string;
            escalated_critical_messages?: number;
            total_messages?: number;
        }[] | undefined;
        if (!Array.isArray(rm) || rm.length === 0) return [];

        return [...rm]
            .map((r) => ({
                role_id: r.role_id,
                role_name: String(r.role_name || "Role").trim() || "Role",
                department: String(r.department_name || "").trim() || "—",
                escalations: num(r.escalated_critical_messages),
                messages: num(r.total_messages),
            }))
            .sort((a, b) => b.escalations - a.escalations || b.messages - a.messages)
            .slice(0, 5)
            .map((r, i) => ({
                rank: i + 1,
                name: r.role_name,
                department: r.department || "—",
                escalations: r.escalations,
                messages: r.messages,
            }));
    }, [root, roleDeptById]);

    const totalEscalations = React.useMemo(() => {
        const v = root?.escalated_critical_messages;
        const fromApi = num(v);
        if (fromApi > 0) return Math.round(fromApi);
        const sumRows = rows.reduce((s, r) => s + r.escalations, 0);
        if (sumRows > 0) return sumRows;
        return 0;
    }, [root, rows]);

    const topName = rows[0]?.name;

    return (
        <DashboardCard className="flex h-full flex-col" padding="none" style={{ padding: 16, gap: 14 }}>
            <ChartCardHeader title="Top Escalated Roles" subtitle="By escalation count · current window" />
            <div className="flex flex-col gap-0.5">
                <span className="text-[12px] text-text-secondary">Total escalations (facility)</span>
                <span className="text-[28px] font-bold leading-tight tabular-nums text-text-primary">{totalEscalations.toLocaleString()}</span>
            </div>
            <ol className="m-0 flex flex-1 list-none flex-col p-0">
                {rows.length === 0 && (
                    <li className="py-6 text-center text-[12px] text-text-secondary">No escalation data for this period</li>
                )}
                {rows.map((role, index) => (
                    <li
                        key={`${role.rank}-${role.name}`}
                        className={`flex items-center gap-3 py-2.5 ${index < rows.length - 1 ? "border-b border-tertiary" : ""}`}
                    >
                        <span className="w-5 shrink-0 text-center text-[13px] font-semibold tabular-nums text-text-secondary">{role.rank}</span>
                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <span className="truncate text-[12.5px] font-semibold text-text-primary" title={role.name}>{role.name}</span>
                            <span className="truncate text-[12px] text-text-secondary">{role.department}</span>
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-0.5">
                            <ChartBadge>{role.escalations.toLocaleString()}</ChartBadge>
                            {role.messages > 0 && (
                                <span className="text-[11px] tabular-nums text-text-secondary">{role.messages.toLocaleString()} msgs</span>
                            )}
                        </div>
                    </li>
                ))}
            </ol>
            {topName && rows.length > 0 && (
                <p className="m-0 break-words rounded-[10px] bg-secondary px-3 py-2.5 text-[12px] leading-relaxed text-text-secondary">
                    <strong className="font-semibold text-text-primary">{topName}</strong> has the highest escalation count in this window. Review coverage and response protocols if needed.
                </p>
            )}
        </DashboardCard>
    );
};

export default TopVendors;
