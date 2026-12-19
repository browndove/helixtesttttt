"use client";

import * as React from "react";
import AnalyticsKpiCard from "@/components/analytics/ui/AnalyticsKpiCard";

type TrendType = "up" | "down" | "neutral";

export type SpreadStatItem = { label: string; value: string };

type KPICardProps = {
    title: string;
    value: string;
    subtitle: string;
    trend?: {
        type: TrendType;
        value: string;
        isPositive: boolean;
    };
    indicator?: "active";
    infoText?: string;
    /** Secondary metrics row — e.g. Q1 / Median / Q3. */
    spreadStats?: SpreadStatItem[];
    /** Min / max — shown in the info tooltip only. */
    spreadStatsOverflow?: SpreadStatItem[];
};

function SpreadStatCell({ label, value }: SpreadStatItem) {
    return (
        <div className="min-w-0 text-center">
            <span className="block text-[10px] font-semibold uppercase tracking-[0.04em] text-text-secondary">
                {label}
            </span>
            <span
                className="mt-0.5 block truncate text-[12px] font-semibold tabular-nums text-text-primary"
                title={value}
            >
                {value}
            </span>
        </div>
    );
}

/** Staffing & Coverage KPI: the shared Analytics KPI card, with an optional spread-stats row. */
const KPICard: React.FC<KPICardProps> = ({
    title,
    value,
    subtitle,
    trend,
    indicator,
    infoText,
    spreadStats,
    spreadStatsOverflow,
}) => {
    // Overflow stats (min / max) go into the tooltip as "label: value" lines.
    const tooltip = React.useMemo(() => {
        const extra = (spreadStatsOverflow ?? []).map(s => `${s.label}: ${s.value}`);
        if (!infoText && extra.length === 0) return undefined;
        return [infoText, ...extra].filter(Boolean).join("\n");
    }, [infoText, spreadStatsOverflow]);

    const hasSpread = (spreadStats?.length ?? 0) > 0;

    return (
        <AnalyticsKpiCard
            label={title}
            value={value || "—"}
            subtitle={subtitle}
            infoText={tooltip}
            live={indicator === "active"}
            trend={trend ? {
                value: trend.value,
                direction: trend.type,
                good: trend.type === "neutral" ? undefined : trend.isPositive,
            } : undefined}
            footer={hasSpread ? (
                <div className="grid grid-cols-3 gap-1.5">
                    {spreadStats!.map(stat => <SpreadStatCell key={stat.label} {...stat} />)}
                </div>
            ) : undefined}
        />
    );
};

export default KPICard;
