"use client";

import { Fragment, useMemo } from "react";
import Text from "@/components/analytics/text";
import { responseMinutes } from "@/lib/analytics/distribution-metrics";
import { SERIES } from "@/components/analytics/ui/analytics-theme";
import ChartCardHeader, { ChartBadge } from "@/components/analytics/ui/ChartCardHeader";

const TOP_N = 5;

const infoText =
    "Top 5 roles with the fastest median critical acknowledgment time. " +
    "The bar shows each role’s share of combined speed (faster roles take more of the bar). " +
    "List shows each role’s median ack time on critical messages.";

interface InsightsCardProps {
    data?: {
        role_metrics?: {
            role_name?: string;
            role_id?: string;
            avg_critical_ack_minutes?: number;
            critical_messages?: number;
        }[];
    };
}

type RankedRole = {
    id: string;
    name: string;
    ackMinutes: number;
    segmentPercent: number;
};

function num(v: unknown): number {
    const n = typeof v === "string" ? parseFloat(v) : Number(v);
    return Number.isFinite(n) ? n : 0;
}

function formatRoleName(name: string): string {
    return name.replace(/^HH\s*-\s*/i, "").trim() || name;
}

function formatAckTime(minutes: number): string {
    if (minutes <= 0) return "—";
    if (minutes < 1) {
        const seconds = minutes * 60;
        if (seconds < 10) return `${seconds.toFixed(1)}s`;
        return `${Math.round(seconds)}s`;
    }
    if (minutes < 10) return `${minutes.toFixed(1)}m`;
    return `${Math.round(minutes)}m`;
}

const InsightsCard = ({ data }: InsightsCardProps) => {
    const { topRoles, fastestMinutes } = useMemo(() => {
        const roles = (data?.role_metrics || [])
            .map((r) => ({
                role: r,
                ackMinutes:
                    responseMinutes(r as Record<string, unknown>, "critical_ack", [
                        "avg_critical_ack_minutes",
                    ]) ?? 0,
            }))
            .filter((r) => r.ackMinutes > 0 && num(r.role?.critical_messages) > 0)
            .map((r, i) => ({
                id: String(r.role.role_id || "").trim() || `role-${i}`,
                name: formatRoleName(r.role.role_name || "Role"),
                ackMinutes: r.ackMinutes,
            }))
            .sort((a, b) => a.ackMinutes - b.ackMinutes)
            .slice(0, TOP_N);

        const fastest = roles[0]?.ackMinutes ?? 0;
        const scores = roles.map((r) => (fastest > 0 ? fastest / r.ackMinutes : 0));
        const scoreSum = scores.reduce((a, b) => a + b, 0) || 1;

        const withSegments: RankedRole[] = roles.map((r, i) => ({
            id: r.id,
            name: r.name,
            ackMinutes: r.ackMinutes,
            segmentPercent: (scores[i] / scoreSum) * 100,
        }));

        return { topRoles: withSegments, fastestMinutes: fastest };
    }, [data]);

    const heroTime = formatAckTime(fastestMinutes);

    return (
        <div className="flex h-full min-h-0 w-full flex-col overflow-hidden rounded-[14px] border border-[rgba(15,23,42,0.08)] bg-primary p-4">
            <div className="flex flex-col gap-3">
                <ChartCardHeader
                    title="Fastest Average Acknowledgment"
                    subtitle={`Top ${TOP_N} roles · Avg critical ack`}
                    infoText={infoText}
                    actions={topRoles.length > 0 ? <ChartBadge>{topRoles.length} tracked</ChartBadge> : undefined}
                />

                {topRoles.length === 0 ? (
                    <Text variant="body-sm" color="text-secondary" className="py-6 text-center">
                        No acknowledgment data for this period
                    </Text>
                ) : (
                    <>
                        <div className="flex flex-col gap-0.5">
                            <span className="text-[28px] font-bold leading-none tabular-nums text-text-primary">
                                {heroTime}
                            </span>
                            <Text variant="body-sm" color="text-secondary">
                                Fastest critical ack
                            </Text>
                        </div>

                        <div className="flex h-[24px] gap-[2px] overflow-hidden rounded-[6px]">
                            {topRoles.map((role, index) => (
                                <div
                                    key={role.id}
                                    className="shrink-0 transition-[width] duration-500 ease-out"
                                    style={{
                                        width: `${Math.max(role.segmentPercent, index === 0 ? 8 : 4)}%`,
                                        backgroundColor: SERIES[index],
                                    }}
                                    title={`${role.name}: ${formatAckTime(role.ackMinutes)}`}
                                />
                            ))}
                        </div>

                        <div className="flex flex-col gap-2">
                            {topRoles.map((role, index) => (
                                <Fragment key={role.id}>
                                    <div className="flex items-center justify-between gap-2">
                                        <div className="flex min-w-0 items-center gap-2">
                                            <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: SERIES[index] }} aria-hidden />
                                            <Text variant="body-sm" color="text-primary" className="truncate">
                                                {role.name}
                                            </Text>
                                        </div>
                                        <span className="shrink-0 text-[12.5px] font-semibold tabular-nums text-text-primary">
                                            {formatAckTime(role.ackMinutes)}
                                        </span>
                                    </div>
                                    {index < topRoles.length - 1 ? (
                                        <div className="border-t border-[rgba(15,23,42,0.06)]" />
                                    ) : null}
                                </Fragment>
                            ))}
                        </div>
                    </>
                )}
            </div>
        </div>
    );
};

export default InsightsCard;
