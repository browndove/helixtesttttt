'use client';

import Text from "@/components/analytics/text";
import { MdWarning } from "react-icons/md";
import ChartCardHeader, { ChartBadge } from "@/components/analytics/ui/ChartCardHeader";

const infoText = "Roles with the highest escalation counts, indicating positions that frequently trigger escalation notifications.";

export interface EscalatedRole {
    role_name: string;
    escalation_count: number;
}

interface RedZoneAlertsProps {
    roles?: EscalatedRole[];
}

/** Top 5 roles by escalation count. Red marks the warning icons only, not the whole card. */
const RedZoneAlerts = ({ roles = [] }: RedZoneAlertsProps) => {
    const displayRoles = roles.slice(0, 5);
    const total = displayRoles.reduce((sum, r) => sum + (r.escalation_count || 0), 0);

    return (
        <div className="flex w-full flex-col overflow-hidden rounded-[14px] border border-[rgba(15,23,42,0.08)] bg-primary p-4">
            <ChartCardHeader
                title="Top Escalated Roles"
                subtitle="Highest escalation counts"
                infoText={infoText}
                actions={total > 0 ? <ChartBadge tone="critical">{total.toLocaleString()} total</ChartBadge> : undefined}
            />

            <div className="mt-2 flex flex-col">
                {displayRoles.length === 0 && (
                    <div className="py-3 text-center">
                        <Text variant="body-sm" color="text-secondary">No escalated roles in this period</Text>
                    </div>
                )}
                {displayRoles.map((role, index) => (
                    <div
                        key={role.role_name}
                        className={index < displayRoles.length - 1 ? "border-b border-[rgba(15,23,42,0.06)] py-2.5" : "py-2.5"}
                    >
                        <div className="flex items-center gap-2.5">
                            <div className="flex size-[30px] shrink-0 items-center justify-center rounded-[8px] bg-[rgba(214,69,65,0.1)]">
                                <MdWarning className="h-3.5 w-3.5 text-[#c2403c]" aria-hidden />
                            </div>
                            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                                <Text variant="body-sm" color="text-primary" className="truncate" title={role.role_name}>
                                    {role.role_name}
                                </Text>
                                <Text variant="body-sm" color="text-secondary">
                                    {role.escalation_count} escalation{role.escalation_count !== 1 ? 's' : ''}
                                </Text>
                            </div>
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
};

export default RedZoneAlerts;
