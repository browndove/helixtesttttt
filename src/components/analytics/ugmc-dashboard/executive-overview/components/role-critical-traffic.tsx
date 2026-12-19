'use client';

import { useMemo } from 'react';
import Text from '@/components/analytics/text';
import { responseMinutes } from '@/lib/analytics/distribution-metrics';
import { BLUE } from '@/components/analytics/ui/analytics-theme';
import ChartCardHeader, { ChartBadge } from '@/components/analytics/ui/ChartCardHeader';

const infoText =
    'Escalation index, critical message volume, and reply time by role. ' +
    'Bar = escalation rate index for that role (normalized across the three roles shown). ' +
    'The pill matches that index. Details: median first reply on critical threads, critical message count, and escalated critical count.';

function fmtCriticalReplyMin(minutes: unknown): string | null {
    if (minutes === undefined || minutes === null || minutes === '') return null;
    const n = typeof minutes === 'string' ? parseFloat(minutes) : Number(minutes);
    if (!Number.isFinite(n) || n < 0) return null;
    if (n === 0) return '0 min reply';
    if (n < 60) return `${Math.round(n)} min reply`;
    const h = Math.floor(n / 60);
    const m = Math.round(n % 60);
    return m > 0 ? `${h}h ${m}m reply` : `${h}h reply`;
}

function num(v: unknown): number {
    if (v === null || v === undefined || v === '') return 0;
    const n = typeof v === 'string' ? parseFloat(v) : Number(v);
    return Number.isFinite(n) ? n : 0;
}

export interface RoleMetricTrafficItem {
    role_id?: string;
    role_name: string;
    department_name?: string;
    escalation_rate_percent?: number;
    critical_messages?: number;
    standard_messages?: number;
    escalated_critical_messages?: number;
    avg_reply_response_minutes_critical?: number;
}

interface RoleCriticalTrafficProps {
    roles?: RoleMetricTrafficItem[];
}

const RoleCriticalTraffic = ({ roles = [] }: RoleCriticalTrafficProps) => {
    const rolesKey = JSON.stringify(roles);
    const topRoles = useMemo(() => {
        const list = Array.isArray(roles) ? [...roles] : [];
        return list
            .map((r) => ({
                ...r,
                _rate: num(r.escalation_rate_percent),
                _esc: num(r.escalated_critical_messages),
            }))
            .sort((a, b) => b._rate - a._rate || b._esc - a._esc)
            .slice(0, 3);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [rolesKey]);

    const maxRate = useMemo(
        () => Math.max(...topRoles.map((r) => r._rate), 1),
        [topRoles]
    );

    return (
        <div className="box-border flex h-full min-h-0 w-full flex-col bg-primary rounded-[14px] border border-[rgba(15,23,42,0.08)] p-4">
            <ChartCardHeader title="Role critical traffic" subtitle="Top 3 roles by escalation index" infoText={infoText} />

            <div className="mt-3 flex flex-col gap-3.5">
                {topRoles.length === 0 && (
                    <Text variant="body-sm" color="text-secondary" className="text-center py-4">
                        No role messaging data available
                    </Text>
                )}
                {topRoles.map((role, index) => {
                    const barPercent = maxRate > 0 ? Math.min(100, (role._rate / maxRate) * 100) : 0;
                    const badgeRate = Math.round(role._rate);
                    const criticalCount = Math.round(num(role.critical_messages));
                    const esc = Math.round(num(role.escalated_critical_messages));
                    const replyLabel = fmtCriticalReplyMin(
                        responseMinutes(role as Record<string, unknown>, "reply_critical", [
                            "avg_reply_response_minutes_critical",
                        ])
                    );
                    const dept = String(role.department_name || '').trim();
                    const criticalLabel =
                        criticalCount === 1
                            ? '1 critical message'
                            : `${criticalCount.toLocaleString()} critical messages`;
                    const escalatedLabel =
                        esc === 1 ? '1 escalated critical' : `${esc.toLocaleString()} escalated critical`;
                    const detailParts = [replyLabel, criticalLabel, escalatedLabel].filter(Boolean);
                    const key = String(role.role_id || '').trim() || `${role.role_name}-${index}`;
                    return (
                        <div key={key} className="flex flex-col gap-1">
                            <div className="flex items-center justify-between gap-2">
                                <p className="min-w-0 flex-1 truncate text-[12px] leading-tight text-text-primary">
                                    <span className="font-semibold">{role.role_name || 'Role'}</span>
                                    {dept ? (
                                        <span className="font-normal text-text-secondary"> · {dept}</span>
                                    ) : null}
                                </p>
                                <ChartBadge>{badgeRate}% index</ChartBadge>
                            </div>
                            {detailParts.length > 0 && (
                                <Text variant="body-xs" color="text-secondary" className="leading-tight line-clamp-2">
                                    {detailParts.join(' · ')}
                                </Text>
                            )}

                            <div className="mt-0.5 h-[6px] w-full overflow-hidden rounded-full" style={{ background: BLUE[100] }}>
                                <div
                                    className="h-full rounded-full transition-[width] duration-500 ease-out"
                                    style={{ width: `${barPercent}%`, background: BLUE[500] }}
                                />
                            </div>
                        </div>
                    );
                })}
            </div>
        </div>
    );
};

export default RoleCriticalTraffic;
