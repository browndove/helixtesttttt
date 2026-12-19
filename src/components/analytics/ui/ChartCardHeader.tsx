'use client';

import * as React from 'react';
import InfoTooltip from '@/components/analytics/info-tooltip';
import './analytics-ui.css';

/**
 * The one card heading for Analytics charts: a title, an optional one-line subtitle and info
 * tooltip, and actions (badges, toggles, an expand button) on the right.
 */
export default function ChartCardHeader({
    title, subtitle, infoText, actions,
}: {
    title: React.ReactNode;
    subtitle?: React.ReactNode;
    infoText?: string;
    actions?: React.ReactNode;
}) {
    return (
        <div className="ax-card-head">
            <div className="ax-card-head__titles">
                <h3 className="ax-card-head__title">
                    {title}
                    {infoText && <InfoTooltip text={infoText} />}
                </h3>
                {subtitle && <p className="ax-card-head__sub">{subtitle}</p>}
            </div>
            {actions && <div className="ax-card-head__actions">{actions}</div>}
        </div>
    );
}

/** A small rounded count or status badge for card headings ("12 Total", "Live"). */
export function ChartBadge({ children, tone = 'blue' }: { children: React.ReactNode; tone?: 'blue' | 'neutral' | 'good' | 'warning' | 'critical' }) {
    return <span className={`ax-badge is-${tone}`}>{children}</span>;
}
