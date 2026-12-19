'use client';

import AnalyticsKpiCard from "@/components/analytics/ui/AnalyticsKpiCard";

interface KpiCardProps {
    icon: React.ReactNode;
    /** Kept for compatibility; the shared card uses one soft blue icon chip. */
    iconBgColor?: string;
    label: string;
    value: string;
    change?: {
        value: string;
        label: string;
        trend: 'up' | 'down';
    };
    /** Which direction is good news for this metric (default up). */
    goodWhen?: 'up' | 'down';
    infoText?: string;
    /** Kept for compatibility; entry animation is handled by the page. */
    animationDelay?: number;
    /** Kept for compatibility; every KPI uses the same surface. */
    surface?: "default" | "pink";
}

/** Usage Summary KPI: the shared Analytics KPI card with this page's props. */
const KpiCard = ({ icon, label, value, change, goodWhen = 'up', infoText }: KpiCardProps) => (
    <AnalyticsKpiCard
        icon={icon}
        label={label}
        value={value}
        infoText={infoText}
        trend={change ? {
            value: change.value,
            label: change.label,
            direction: change.trend,
            good: change.trend === goodWhen,
        } : undefined}
    />
);

export default KpiCard;
