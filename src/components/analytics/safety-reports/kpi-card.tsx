"use client";

import * as React from "react";
import AnalyticsKpiCard from "@/components/analytics/ui/AnalyticsKpiCard";

type TrendType = "up" | "down" | "neutral";

type KPICardProps = {
    title: string;
    value: string;
    subtitle: string;
    trend?: {
        type: TrendType;
        value: string;
        /** Good news for this metric (green), otherwise red. */
        isPositive: boolean;
    };
    indicator?: "active";
    infoText?: string;
};

/** Transfer Insight KPI tile: the shared Analytics KPI card with this page's props. */
const KPICard: React.FC<KPICardProps> = ({ title, value, subtitle, trend, indicator, infoText }) => (
    <AnalyticsKpiCard
        label={title}
        value={value}
        subtitle={subtitle}
        infoText={infoText}
        live={indicator === "active"}
        trend={trend ? { value: trend.value, direction: trend.type, good: trend.type === "neutral" ? undefined : trend.isPositive } : undefined}
    />
);

export default KPICard;
