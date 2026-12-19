'use client';

import * as React from 'react';
import clsx from 'clsx';
import InfoTooltip from '@/components/analytics/info-tooltip';
import './analytics-ui.css';

export type KpiTrend = {
    /** e.g. "+12%" or "8 msgs sent". */
    value: string;
    /** Optional words after the value, e.g. "vs last week". */
    label?: string;
    direction: 'up' | 'down' | 'neutral';
    /** Whether this change is good news (green) or bad (red). Neutral when omitted. */
    good?: boolean;
};

export type AnalyticsKpiCardProps = {
    label: string;
    value: string;
    subtitle?: React.ReactNode;
    /** Small icon in a soft chip before the label. */
    icon?: React.ReactNode;
    trend?: KpiTrend;
    infoText?: string;
    /** A live dot after the label (data that updates in real time). */
    live?: boolean;
    /** Extra content under the value, e.g. a row of small stats. */
    footer?: React.ReactNode;
    className?: string;
};

function TrendArrow({ direction }: { direction: KpiTrend['direction'] }) {
    if (direction === 'neutral') return null;
    return (
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
            <path
                d={direction === 'up' ? 'M5 8.5V1.5M5 1.5L1.8 4.7M5 1.5l3.2 3.2' : 'M5 1.5v7M5 8.5L1.8 5.3M5 8.5l3.2-3.2'}
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
            />
        </svg>
    );
}

/**
 * The one KPI card for every Analytics page: label (with optional icon, live dot and info),
 * a large value, then a subtitle and an optional trend chip. Fills its grid cell's height so
 * a row of KPIs always lines up.
 */
export default function AnalyticsKpiCard({
    label, value, subtitle, icon, trend, infoText, live, footer, className,
}: AnalyticsKpiCardProps) {
    const tone = trend?.good === undefined || trend.direction === 'neutral' ? 'neutral' : trend.good ? 'good' : 'bad';
    return (
        <div className={clsx('ax-kpi', className)}>
            <div className="ax-kpi__top">
                <div className="ax-kpi__label">
                    {icon && <span className="ax-kpi__icon" aria-hidden>{icon}</span>}
                    <span className="ax-kpi__label-text">{label}</span>
                    {live && <span className="ax-kpi__live" title="Live" aria-label="Live" />}
                </div>
                {infoText && <InfoTooltip text={infoText} />}
            </div>
            <div className="ax-kpi__value">{value}</div>
            {(subtitle || trend) && (
                <div className="ax-kpi__foot">
                    {trend && (
                        <span className={`ax-kpi__trend is-${tone}`}>
                            <TrendArrow direction={trend.direction} />
                            {trend.value}
                            {trend.label && <span className="ax-kpi__trend-label">{trend.label}</span>}
                        </span>
                    )}
                    {subtitle && <span className="ax-kpi__sub">{subtitle}</span>}
                </div>
            )}
            {footer && <div className="ax-kpi__extra">{footer}</div>}
        </div>
    );
}
