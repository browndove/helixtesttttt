"use client";

import * as React from "react";
import {
    KPICard,
    RoleCoverageChart,
    TopRejectionReasons,
    OutstandingReimbursement,
    ClaimsOwedByDepartment,
    SubscriptionSpend,
    TopVendors,
    SpendingByCategory,
    LabTestsVolume,
    ImagingRadiology,
} from "./components";

import {
    minutesSinceMidnightToClock,
    resolveSignInMinutes,
    resolveSignOutMinutes,
} from "@/lib/analytics/distribution-metrics";

function formatTime(minutes: number | null): string {
    if (minutes == null || minutes <= 0) return '—';
    return minutesSinceMidnightToClock(minutes).replace(" UTC", "");
}

const BillingFinancePage = ({ data, onEditRole, afterKpis }: { data?: any; onEditRole?: (role: any) => void; afterKpis?: React.ReactNode }) => {
    const kpiData = [
        {
            title: "Total Active Users",
            value: data?.active_users_count !== undefined ? data.active_users_count.toString() : "—",
            subtitle: `${data?.active_users_rate_percent?.toFixed(1) || 0}% of registered staff`,
            trend: { type: "up" as const, value: `${data?.total_messages || 0} Msgs Sent`, isPositive: true },
            infoText: "Number of unique staff active in the current timeframe out of total staff.",
        },
        {
            title: "Role Fill Rate",
            value: data?.role_fill_rate_percent !== undefined ? `${data.role_fill_rate_percent.toFixed(1)}%` : "—",
            subtitle: `${data?.filled_roles || 0} of ${data?.total_roles || 0} filled`,
            trend: { type: "up" as const, value: `${data?.total_roles || 0} Roles Total`, isPositive: true },
            infoText: "Percentage of defined roles currently assigned to staff.",
        },
        {
            title: "Critical Role Fill",
            value: data?.critical_role_fill_rate_percent !== undefined ? `${data.critical_role_fill_rate_percent.toFixed(1)}%` : "—",
            subtitle: `${data?.critical_filled_roles || 0} of ${data?.critical_total_roles || 0} filled`,
            trend: { type: "up" as const, value: `${data?.critical_total_roles || 0} Critical Total`, isPositive: true },
            infoText: "Percentage of strictly critical medical response roles currently filled.",
        },
        {
            title: "Average Sign-In Time",
            value: formatTime(resolveSignInMinutes(data)),
            subtitle: "Typical start time of shift (UTC).",
            trend: { type: "neutral" as const, value: `Out: ${formatTime(resolveSignOutMinutes(data))}`, isPositive: true },
            infoText: "Mean UTC clock time at which staff members sign into their roles.",
        },
    ];

    return (
        <div className="flex w-full min-w-0 flex-col gap-4">
            {/* KPI cards */}
            <div className="grid w-full min-w-0 grid-cols-1 items-stretch gap-4 sm:grid-cols-[repeat(2,minmax(0,1fr))] xl:grid-cols-[repeat(4,minmax(0,1fr))]">
                {kpiData.map((kpi, index) => (
                    <Cell key={kpi.title} delay={index * 60}>
                        <KPICard {...kpi} />
                    </Cell>
                ))}
            </div>

            {afterKpis ? <Cell delay={120}>{afterKpis}</Cell> : null}

            {/* Messages by week + role sign-in / sign-out */}
            <div className="grid min-w-0 grid-cols-1 items-stretch gap-4 lg:grid-cols-2">
                <Cell delay={150}><LabTestsVolume data={data} /></Cell>
                <Cell delay={180}><ImagingRadiology data={data} /></Cell>
            </div>

            {/* Escalation risk by role + messages by role */}
            <div className="grid min-w-0 grid-cols-1 items-stretch gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
                <Cell delay={210}><RoleCoverageChart data={data} /></Cell>
                <Cell delay={240}><TopRejectionReasons data={data} /></Cell>
            </div>

            {/* Department coverage + role assignment status */}
            <div className="grid min-w-0 grid-cols-1 items-stretch gap-4 lg:grid-cols-2">
                <Cell delay={270}><OutstandingReimbursement data={data} /></Cell>
                <Cell delay={300}><ClaimsOwedByDepartment data={data} onEditRole={onEditRole} /></Cell>
            </div>

            {/* Response times + top escalated roles + message volume */}
            <div className="grid min-w-0 grid-cols-1 items-stretch gap-4 md:grid-cols-2 2xl:grid-cols-3">
                <Cell delay={330}><SubscriptionSpend data={data} /></Cell>
                <Cell delay={360}><TopVendors data={data} /></Cell>
                <Cell delay={390}><SpendingByCategory data={data} /></Cell>
            </div>
        </div>
    );
};

/** A grid cell that fades in and lets its card fill the row's height. */
function Cell({ children, delay = 0 }: { children: React.ReactNode; delay?: number }) {
    return (
        <div
            className="flex min-h-0 min-w-0 animate-slide-in-up [&>*]:w-full [&>*]:min-w-0"
            style={{ animationDelay: `${delay}ms`, opacity: 0, animationFillMode: "forwards" }}
        >
            {children}
        </div>
    );
}

export default BillingFinancePage;
