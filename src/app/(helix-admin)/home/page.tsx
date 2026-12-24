'use client';

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import TopBar from '@/components/TopBar';
import { Icon } from '@/components/scheduling/roster-ui';
import { PersonAvatar, ProgressRing } from '@/components/scheduling/scheduler-parts';
import '@/components/scheduling/roster.css';
import '@/components/scheduling/schedulers.css';
import './home.css';
import { parseBulkUploadHistoryResponse, type BulkUploadHistoryEntry } from '@/lib/bulk-upload-history';
import {
    fetchAllEscalationPoliciesPayload,
    type EscalationPolicyListItem,
} from '@/lib/fetch-all-escalation-policies';
import { fetchAllStaffPayload } from '@/lib/fetch-all-staff';
import { countCriticalRolesWithoutEscalation } from '@/lib/role-escalation-ladder';
import { useTeamPresenceRoster } from '@/lib/useTeamPresenceRoster';
import { generateDashboardPdf, type DashboardReportData } from '@/lib/generate-dashboard-report';

type SimpleItem = Record<string, unknown>;
type Tone = 'crit' | 'warn' | 'info' | 'plain';
/** `at` is when it happened (ms), 0 when the time couldn't be read. */
type ActivityItem = { id: string; title: string; detail: string; time: string; at: number; tone: Tone; icon: string };
/** Something the admin should fix, with where to fix it. */
type Attention = { id: string; tone: Exclude<Tone, 'plain'>; icon: string; title: string; detail: string; cta: string; href: string };

type DeptMessageMixTone = 'm1' | 'm2' | 'm3' | 'm4';

type DeptMessageMixRow = {
    label: string;
    count: number;
    pct: number;
    tone: DeptMessageMixTone;
};

const DEPT_MIX_TONES: DeptMessageMixTone[] = ['m1', 'm2', 'm3', 'm4'];


const TEAM_PRESENCE_MAX = 10;
const RECENT_SHOWN = 5;

function buildDepartmentMessageMix(analytics: Record<string, unknown>): {
    rows: DeptMessageMixRow[];
    total: number;
    windowDays: number;
} {
    const windowDays = Number(analytics.window_days ?? 30);
    const safeWindowDays = Number.isFinite(windowDays) && windowDays > 0 ? Math.round(windowDays) : 30;

    const byDept = new Map<string, number>();

    const roleMetrics = Array.isArray(analytics.role_metrics) ? analytics.role_metrics : [];
    for (const row of roleMetrics) {
        if (!row || typeof row !== 'object') continue;
        const rec = row as Record<string, unknown>;
        const name = String(rec.department_name || rec.department || '').trim() || 'Unassigned';
        const n = Number(rec.total_messages ?? 0);
        if (!Number.isFinite(n) || n <= 0) continue;
        byDept.set(name, (byDept.get(name) || 0) + n);
    }

    if (byDept.size === 0) {
        const deptMetrics = Array.isArray(analytics.department_metrics) ? analytics.department_metrics : [];
        for (const row of deptMetrics) {
            if (!row || typeof row !== 'object') continue;
            const rec = row as Record<string, unknown>;
            const name = String(rec.department_name || '').trim() || 'Unassigned';
            const n = Number(
                rec.total_messages
                ?? rec.messages_sent
                ?? rec.critical_messages_sent
                ?? 0,
            );
            if (!Number.isFinite(n) || n <= 0) continue;
            byDept.set(name, (byDept.get(name) || 0) + n);
        }
    }

    const sorted = [...byDept.entries()].sort((a, b) => b[1] - a[1]);
    const total = sorted.reduce((sum, [, count]) => sum + count, 0);
    if (total <= 0) {
        return { rows: [], total: 0, windowDays: safeWindowDays };
    }

    const topN = 3;
    const top = sorted.slice(0, topN);
    const otherCount = sorted.slice(topN).reduce((sum, [, count]) => sum + count, 0);
    const entries: { label: string; count: number }[] = top.map(([label, count]) => ({ label, count }));
    if (otherCount > 0) {
        entries.push({ label: 'Other', count: otherCount });
    } else if (entries.length === 0 && sorted.length > 0) {
        entries.push({ label: sorted[0][0], count: sorted[0][1] });
    }

    const capped = entries.slice(0, 4);
    const pcts = capped.map((e) => Math.round((e.count / total) * 100));
    const pctSum = pcts.reduce((a, b) => a + b, 0);
    if (pctSum !== 100 && pcts.length > 0) {
        pcts[0] += 100 - pctSum;
    }

    return {
        rows: capped.map((e, i) => ({
            label: e.label,
            count: e.count,
            pct: pcts[i] ?? 0,
            tone: DEPT_MIX_TONES[i % DEPT_MIX_TONES.length],
        })),
        total,
        windowDays: safeWindowDays,
    };
}

function getList(raw: unknown, keys: string[]): unknown[] {
    if (Array.isArray(raw)) return raw;
    if (!raw || typeof raw !== 'object') return [];
    const rec = raw as Record<string, unknown>;
    for (const k of keys) {
        const v = rec[k];
        if (Array.isArray(v)) return v;
    }
    return [];
}

function readTotal(raw: unknown, fallback: number): number {
    if (!raw || typeof raw !== 'object') return fallback;
    const rec = raw as Record<string, unknown>;
    const candidate = rec.total ?? rec.count ?? rec.total_count;
    if (typeof candidate === 'number' && Number.isFinite(candidate)) return candidate;
    if (typeof candidate === 'string' && candidate.trim() !== '' && Number.isFinite(Number(candidate))) {
        return Number(candidate);
    }
    return fallback;
}

/** Active (enabled) staff accounts vs total directory rows — all-time, not a rolling window. */
function countStaffAccountMetrics(staffItems: unknown[]): { active: number; total: number; percent: number } {
    let active = 0;
    let total = 0;
    for (const row of staffItems) {
        if (!row || typeof row !== 'object') continue;
        total += 1;
        const rec = row as Record<string, unknown>;
        const status = String(rec.status || rec.account_status || '').trim().toLowerCase();
        if (status === 'active') active += 1;
    }
    const percent = total > 0 ? Math.round((active / total) * 100) : 0;
    return { active, total, percent };
}

function toWhenLabel(dateLike: string): string {
    const d = new Date(dateLike);
    if (Number.isNaN(d.getTime())) return 'just now';
    const diffMs = Date.now() - d.getTime();
    const mins = Math.floor(diffMs / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins} min ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours} hr ago`;
    return `${Math.floor(hours / 24)} day${Math.floor(hours / 24) > 1 ? 's' : ''} ago`;
}

function greetingByTime(): string {
    const h = new Date().getHours();
    if (h < 12) return 'Good morning';
    if (h < 17) return 'Good afternoon';
    return 'Good evening';
}

function todayLabelLong(): string {
    return new Date().toLocaleDateString('en-US', {
        weekday: 'long',
        month: 'short',
        day: 'numeric',
        year: 'numeric',
    });
}

function activityFromImport(entry: BulkUploadHistoryEntry): ActivityItem {
    const at = Date.parse(entry.date);
    const failed = entry.status === 'error';
    return {
        id: `import-${entry.id}`,
        title: failed ? 'Import failed' : 'Import finished',
        detail: `${entry.file} · ${entry.records.toLocaleString()} ${entry.records === 1 ? 'record' : 'records'}`,
        time: Number.isNaN(at) ? entry.date : toWhenLabel(entry.date),
        at: Number.isNaN(at) ? 0 : at,
        tone: failed ? 'crit' : 'info',
        icon: failed ? 'error_outline' : 'upload_file',
    };
}

function activityFromAudit(row: SimpleItem, idx: number): ActivityItem {
    const action = String(row.action || 'update').replace(/_/g, ' ').trim();
    const entity = String(row.entity_type || row.category || 'record').replace(/_/g, ' ').trim();
    // "critical message acknowledged" already names the message: don't say it twice.
    const phrase = action.toLowerCase().includes(entity.toLowerCase()) ? action : `${action} ${entity}`;
    const ts = String(row.timestamp || row.created_at || '');
    const at = Date.parse(ts);
    // The log's own sentence says who did it and to what. Some are raw ("send staff_alert (id)"):
    // for those, just say who.
    const sentence = [row.display_message, row.details, row.message]
        .find((v): v is string => typeof v === 'string' && v.trim() !== '' && !/_|[0-9a-f]{8}-[0-9a-f]{4}-/.test(v));
    const actor = typeof row.actor_name === 'string' ? row.actor_name.trim() : '';
    const detail = sentence || (actor ? `By ${actor}` : '');
    return {
        id: `audit-${idx}`,
        title: phrase.charAt(0).toUpperCase() + phrase.slice(1),
        detail: detail || 'Recorded in the audit log',
        time: toWhenLabel(ts),
        at: Number.isNaN(at) ? 0 : at,
        tone: 'plain',
        icon: 'history',
    };
}

const plural = (n: number, one: string, many = `${one}s`) => (n === 1 ? one : many);

/** A grey bar that stands in for text that hasn't loaded. */
function Skel({ w, h }: { w: number | string; h?: number }) {
    return <span className="hm-skel" style={{ width: w, height: h }} aria-hidden />;
}

/** A card: what it is, a line under that, something on the right, then the content. */
function Panel({ title, sub, aside, label, children }: {
    title: string;
    sub?: ReactNode;
    aside?: ReactNode;
    label?: string;
    children: ReactNode;
}) {
    return (
        <section className="hm-panel" aria-label={label || title}>
            <header className="hm-panel__head">
                <div className="hm-panel__title">
                    <h3>{title}</h3>
                    {sub != null && <p>{sub}</p>}
                </div>
                {aside}
            </header>
            {children}
        </section>
    );
}

/**
 * A ranked bar chart, largest first: names down the left, bars from one shared baseline, and the
 * figure at the tip of each bar. One colour, because the bars are one series. There is no grey
 * track behind a bar: a track says "out of 100%", and these lengths are relative to the largest.
 */
function BarList({ rows, total, unit }: { rows: { label: string; count: number }[]; total: number; unit: string }) {
    const max = rows.reduce((m, r) => Math.max(m, r.count), 0) || 1;
    return (
        <ul className="hm-bars">
            {rows.map(row => {
                const share = total > 0 ? Math.round((row.count / total) * 100) : 0;
                const tip = `${row.label}: ${row.count.toLocaleString()} ${unit}, ${share}% of the total`;
                return (
                    <li key={row.label} className="hm-bar">
                        <span className="hm-bar__name" title={row.label}>{row.label}</span>
                        <span className="hm-bar__plot" title={tip}>
                            <span className="hm-bar__fill" style={{ width: `calc((100% - 78px) * ${(row.count / max).toFixed(4)})` }} aria-hidden />
                            <span className="hm-bar__value">{row.count.toLocaleString()}<small>{share}%</small></span>
                        </span>
                    </li>
                );
            })}
        </ul>
    );
}

const JOB_TITLES_SHOWN = 8;
const ACK_SLOW_MINUTES = 15;
const TWO_FACTOR_GOOD_PERCENT = 80;

export default function HomePage() {
    /** Everything but analytics, which is slow at the backend and loads on its own. */
    const [loading, setLoading] = useState(true);
    const [analyticsLoading, setAnalyticsLoading] = useState(true);
    const [patientCount, setPatientCount] = useState(0);
    const [failedImports24h, setFailedImports24h] = useState(0);
    const [teamsWithoutLeadCount, setTeamsWithoutLeadCount] = useState(0);
    const [teamsWithoutMembersCount, setTeamsWithoutMembersCount] = useState(0);
    const [deptsWithoutNameCount, setDeptsWithoutNameCount] = useState(0);
    const [recent, setRecent] = useState<ActivityItem[]>([]);
    const [firstName, setFirstName] = useState('');
    const [facilityName, setFacilityName] = useState('');
    const [twoFactorAdoption, setTwoFactorAdoption] = useState<{ enabled: number; total: number }>({ enabled: 0, total: 0 });
    const [criticalRoleFill, setCriticalRoleFill] = useState<{ filled: number; total: number; percent: number }>({ filled: 0, total: 0, percent: 0 });
    const [avgCriticalAckMinutes, setAvgCriticalAckMinutes] = useState(0);
    const [activeSessions, setActiveSessions] = useState(0);
    const {
        members: signedInStaff,
        onlineCount,
        loading: teamPresenceLoading,
    } = useTeamPresenceRoster({ max: TEAM_PRESENCE_MAX });
    const [departmentMessageMix, setDepartmentMessageMix] = useState<DeptMessageMixRow[]>([]);
    const [departmentMessagesTotal, setDepartmentMessagesTotal] = useState(0);
    const [analyticsWindowDays, setAnalyticsWindowDays] = useState(30);
    const [criticalRolesWithoutEscalation, setCriticalRolesWithoutEscalation] = useState(0);
    const [criticalRolesTotal, setCriticalRolesTotal] = useState(0);
    const [staffAccountMetric, setStaffAccountMetric] = useState<{ active: number; total: number; percent: number }>({
        active: 0,
        total: 0,
        percent: 0,
    });
    const [jobTitleBreakdown, setJobTitleBreakdown] = useState<{ title: string; count: number }[]>([]);
    /** Staff id → profile photo, for presence rows that arrive without one. */
    const [staffPhotos, setStaffPhotos] = useState<Map<string, string>>(new Map());

    const loadAnalytics = useCallback(async () => {
        setAnalyticsLoading(true);
        try {
            const res = await fetch('/api/proxy/analytics?days=30', { credentials: 'include' });
            const analyticsJson: unknown = res.ok ? await res.json() : null;
            if (analyticsJson && typeof analyticsJson === 'object') {
                const a = analyticsJson as Record<string, unknown>;
                const filled = Number(a.critical_filled_roles ?? 0);
                const total = Number(a.critical_total_roles ?? 0);
                const percent = Number(a.critical_role_fill_rate_percent ?? 0);
                setCriticalRoleFill({
                    filled: Number.isFinite(filled) ? filled : 0,
                    total: Number.isFinite(total) ? total : 0,
                    percent: Number.isFinite(percent) ? Math.round(percent) : 0,
                });
                const ack = Number(a.avg_critical_ack_minutes ?? 0);
                setAvgCriticalAckMinutes(Number.isFinite(ack) ? ack : 0);

                const deptMix = buildDepartmentMessageMix(a);
                setDepartmentMessageMix(deptMix.rows);
                setDepartmentMessagesTotal(deptMix.total);
                setAnalyticsWindowDays(deptMix.windowDays);
            } else {
                setDepartmentMessageMix([]);
                setDepartmentMessagesTotal(0);
                setAnalyticsWindowDays(30);
            }
        } catch {
            /* the tiles that depend on it show a dash */
        } finally {
            setAnalyticsLoading(false);
        }
    }, []);

    const loadCore = useCallback(async () => {
        setLoading(true);
        try {
            const [
                meRes,
                hospitalRes,
                staffBundle,
                patientRes,
                teamsRes,
                departmentsRes,
                escalationBundle,
                rolesRes,
                auditRes,
                historyStaffRes,
                historyPatientRes,
                sessionsRes,
            ] = await Promise.all([
                fetch('/api/proxy/auth/me', { credentials: 'include' }),
                fetch('/api/proxy/hospital', { credentials: 'include' }),
                fetchAllStaffPayload({ credentials: 'include' }),
                fetch('/api/proxy/patients?page_size=20&page_id=1', { credentials: 'include' }),
                fetch('/api/proxy/teams', { credentials: 'include' }),
                fetch('/api/proxy/departments', { credentials: 'include' }),
                fetchAllEscalationPoliciesPayload({ credentials: 'include' }),
                fetch('/api/proxy/roles', { credentials: 'include' }),
                fetch('/api/proxy/audit-logs?page_size=5&page_id=1', { credentials: 'include' }),
                fetch('/api/proxy/bulk-upload-history?kind=staff&page_size=20', { credentials: 'include' }),
                fetch('/api/proxy/bulk-upload-history?kind=patient&page_size=20', { credentials: 'include' }),
                fetch('/api/proxy/auth/sessions', { credentials: 'include' }),
            ]);

            const json = (res: Response): Promise<unknown> => (res.ok ? res.json().catch(() => null) : Promise.resolve(null));
            const [
                meJson,
                hospitalJson,
                patientJson,
                teamsJson,
                departmentsJson,
                rolesJson,
                auditJson,
                historyStaffJson,
                historyPatientJson,
                sessionsJson,
            ] = await Promise.all([
                json(meRes),
                json(hospitalRes),
                json(patientRes),
                json(teamsRes),
                json(departmentsRes),
                json(rolesRes),
                json(auditRes),
                json(historyStaffRes),
                json(historyPatientRes),
                json(sessionsRes),
            ]);

            if (meJson && typeof meJson === 'object') {
                const root = meJson as Record<string, unknown>;
                const user = (root.user && typeof root.user === 'object' ? root.user : root) as Record<string, unknown>;
                const fn = String(user.first_name || '').trim();
                const full = String(user.name || '').trim();
                setFirstName(fn || full.split(/\s+/)[0] || '');
            }
            if (hospitalJson && typeof hospitalJson === 'object') {
                const h = hospitalJson as Record<string, unknown>;
                const name = String(h.name || h.facility_name || h.hospital_name || '').trim();
                if (name) setFacilityName(name);
            }

            const staffPayload = staffBundle.ok ? staffBundle.data : null;
            const staffItems = getList(staffPayload, ['items', 'data', 'staff']);
            const patientItems = getList(patientJson, ['items', 'data', 'patients']);
            const teamItems = getList(teamsJson, ['items', 'data', 'teams']) as SimpleItem[];
            const departmentItems = getList(departmentsJson, ['items', 'data', 'departments']) as SimpleItem[];
            const escalationItems = (escalationBundle.ok ? escalationBundle.data : []) as EscalationPolicyListItem[] as SimpleItem[];
            const roleItems = getList(rolesJson, ['items', 'data', 'roles', 'results']) as SimpleItem[];
            const escalationGap = countCriticalRolesWithoutEscalation(roleItems, escalationItems);
            setCriticalRolesWithoutEscalation(escalationGap.withoutEscalation);
            setCriticalRolesTotal(escalationGap.criticalTotal);

            setStaffAccountMetric(countStaffAccountMetrics(staffItems));

            const titleMap = new Map<string, number>();
            const photos = new Map<string, string>();
            let twoFactorEnabled = 0;
            for (const s of staffItems) {
                if (!s || typeof s !== 'object') continue;
                const rec = s as Record<string, unknown>;
                const raw = String(rec.job_title || rec.role || rec.designation || '').trim();
                const title = raw
                    ? raw.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
                    : 'No job title';
                titleMap.set(title, (titleMap.get(title) || 0) + 1);
                if (rec.otp_enabled === true || rec.two_factor_enabled === true || rec.twoFactorEnabled === true) twoFactorEnabled += 1;
                const photo = String(rec.profile_photo_url || rec.photo_url || rec.avatar_url || '').trim();
                if (photo) {
                    for (const key of [rec.id, rec.user_id, rec.staff_id]) {
                        if (typeof key === 'string' && key) photos.set(key, photo);
                    }
                }
            }
            setJobTitleBreakdown(
                [...titleMap.entries()]
                    .map(([title, count]) => ({ title, count }))
                    .sort((a, b) => b.count - a.count),
            );
            setStaffPhotos(photos);
            setTwoFactorAdoption({ enabled: twoFactorEnabled, total: staffItems.length });

            setPatientCount(readTotal(patientJson, patientItems.length));

            setTeamsWithoutLeadCount(teamItems.filter(t => !String(t.lead_id || '').trim()).length);
            setTeamsWithoutMembersCount(teamItems.filter(t => {
                const c = Number(t.member_count ?? 0);
                return !Number.isFinite(c) || c <= 0;
            }).length);
            setDeptsWithoutNameCount(departmentItems.filter(d => !String(d.name || d.department_name || '').trim()).length);

            const historyRows = [
                ...parseBulkUploadHistoryResponse(historyStaffJson),
                ...parseBulkUploadHistoryResponse(historyPatientJson),
            ];
            const now = Date.now();
            setFailedImports24h(historyRows.filter(h => {
                if (h.status !== 'error') return false;
                const ts = Date.parse(h.date);
                return !Number.isNaN(ts) && now - ts <= 24 * 60 * 60 * 1000;
            }).length);

            // Newest first, whichever list it came from.
            const auditList = getList(auditJson, ['items', 'data', 'logs']) as SimpleItem[];
            setRecent(
                [...historyRows.map(activityFromImport), ...auditList.map(activityFromAudit)]
                    .sort((a, b) => b.at - a.at)
                    .slice(0, RECENT_SHOWN),
            );

            setActiveSessions(getList(sessionsJson, ['items', 'data', 'sessions']).length);
        } catch {
            /* what did load stays on screen */
        } finally {
            setLoading(false);
        }
    }, []);

    const refresh = useCallback(() => {
        void loadCore();
        void loadAnalytics();
    }, [loadCore, loadAnalytics]);

    useEffect(() => { refresh(); }, [refresh]);

    const twoFactorPct = twoFactorAdoption.total > 0
        ? Math.round((twoFactorAdoption.enabled / twoFactorAdoption.total) * 100)
        : 0;
    const ackMin = avgCriticalAckMinutes;
    const ackLabel = ackMin <= 0 ? '—' : ackMin < 1 ? '<1 min' : ackMin < 60 ? `${Math.round(ackMin)} min` : `${(ackMin / 60).toFixed(1)} hr`;
    const ackSlow = ackMin > ACK_SLOW_MINUTES;
    const criticalVacant = Math.max(0, criticalRoleFill.total - criticalRoleFill.filled);
    const laddersInPlace = Math.max(0, criticalRolesTotal - criticalRolesWithoutEscalation);
    const staffNotActive = Math.max(0, staffAccountMetric.total - staffAccountMetric.active);

    /** What needs fixing, most serious first. Each one comes from a number this page already loads. */
    const attention = useMemo<Attention[]>(() => {
        const list: Attention[] = [];
        if (!loading && criticalRolesWithoutEscalation > 0) {
            const n = criticalRolesWithoutEscalation;
            list.push({
                id: 'ladders', tone: 'crit', icon: 'link_off',
                title: `${n} critical ${plural(n, 'role')} ${plural(n, 'has', 'have')} no escalation ladder`,
                detail: 'A critical message that goes unanswered there is not passed on to anyone.',
                cta: 'Set up ladders', href: '/escalation',
            });
        }
        if (!analyticsLoading && criticalVacant > 0) {
            list.push({
                id: 'vacant', tone: 'crit', icon: 'person_off',
                title: `${criticalVacant} critical ${plural(criticalVacant, 'role')} ${plural(criticalVacant, 'has', 'have')} no one signed in`,
                detail: 'Sign someone in so messages to the role reach a person.',
                cta: 'Open roles', href: '/roles',
            });
        }
        if (!analyticsLoading && ackSlow) {
            list.push({
                id: 'ack', tone: 'warn', icon: 'timer',
                title: `Critical messages take ${ackLabel} to be acknowledged`,
                detail: `Average over the last ${analyticsWindowDays} days.`,
                cta: 'Open analytics', href: '/analytics',
            });
        }
        if (!loading && failedImports24h > 0) {
            list.push({
                id: 'imports', tone: 'warn', icon: 'sync_problem',
                title: `${failedImports24h} ${plural(failedImports24h, 'import')} failed in the last 24 hours`,
                detail: 'The import history says what went wrong in each file.',
                cta: 'Open staff', href: '/staff',
            });
        }
        if (!loading && teamsWithoutLeadCount > 0) {
            const n = teamsWithoutLeadCount;
            list.push({
                id: 'team-lead', tone: 'warn', icon: 'supervisor_account',
                title: `${n} provider ${plural(n, 'team')} ${plural(n, 'has', 'have')} no lead`,
                detail: 'Choose a lead for each team.',
                cta: 'Open provider teams', href: '/provider-teams',
            });
        }
        if (!loading && teamsWithoutMembersCount > 0) {
            const n = teamsWithoutMembersCount;
            list.push({
                id: 'team-empty', tone: 'info', icon: 'group_off',
                title: `${n} provider ${plural(n, 'team')} ${plural(n, 'has', 'have')} no members`,
                detail: 'Add people to the team, or remove it.',
                cta: 'Open provider teams', href: '/provider-teams',
            });
        }
        if (!loading && staffNotActive > 0) {
            list.push({
                id: 'staff', tone: 'info', icon: 'person_search',
                title: `${staffNotActive.toLocaleString()} of ${staffAccountMetric.total.toLocaleString()} staff accounts are not active`,
                detail: 'Invited, waiting to be approved, or deactivated.',
                cta: 'Open staff', href: '/staff',
            });
        }
        return list;
    }, [
        loading, analyticsLoading, criticalRolesWithoutEscalation, criticalVacant, ackSlow, ackLabel,
        analyticsWindowDays, failedImports24h, teamsWithoutLeadCount, teamsWithoutMembersCount,
        staffNotActive, staffAccountMetric.total,
    ]);
    const urgent = attention.filter(a => a.tone !== 'info').length;
    const stillLoading = loading || analyticsLoading;

    const handleDownloadReport = useCallback(() => {
        const reportData: DashboardReportData = {
            facilityName: facilityName || 'Helix Health',
            generatedBy: firstName || 'Administrator',
            patientCount,
            staffActive: staffAccountMetric.active,
            staffTotal: staffAccountMetric.total,
            staffActivePercent: staffAccountMetric.percent,
            criticalFilled: criticalRoleFill.filled,
            criticalTotal: criticalRoleFill.total,
            criticalPercent: criticalRoleFill.percent,
            criticalRolesWithoutEscalation,
            criticalRolesTotal,
            ackLabel,
            twoFactorPct,
            twoFactorEnabled: twoFactorAdoption.enabled,
            twoFactorTotal: twoFactorAdoption.total,
            failedImports24h,
            activeSessions,
            departmentMix: departmentMessageMix,
            departmentMessagesTotal,
            analyticsWindowDays,
            teamsWithoutLead: teamsWithoutLeadCount,
            teamsWithoutMembers: teamsWithoutMembersCount,
            deptsWithoutName: deptsWithoutNameCount,
            incompleteEscalations: criticalRolesWithoutEscalation,
        };
        generateDashboardPdf(reportData);
    }, [
        facilityName, firstName, patientCount, staffAccountMetric,
        criticalRoleFill, criticalRolesWithoutEscalation, criticalRolesTotal,
        ackLabel, twoFactorPct, twoFactorAdoption, failedImports24h,
        activeSessions, departmentMessageMix, departmentMessagesTotal,
        analyticsWindowDays, teamsWithoutLeadCount, teamsWithoutMembersCount,
        deptsWithoutNameCount,
    ]);

    const presenceLoading = loading || teamPresenceLoading;
    const titleRows = jobTitleBreakdown.slice(0, JOB_TITLES_SHOWN).map(r => ({ label: r.title, count: r.count }));

    return (
        <div className="app-main" style={{ height: '100vh', maxHeight: '100vh', overflow: 'hidden' }}>
            <TopBar
                title="Home"
                subtitle={facilityName || 'Overview'}
                actions={
                    <>
                        <button type="button" className="btn btn-secondary btn-sm" onClick={handleDownloadReport} disabled={stillLoading}>
                            <Icon name="summarize" size={15} />
                            Download report
                        </button>
                        <button type="button" className="btn btn-secondary btn-sm" onClick={refresh} disabled={stillLoading}>
                            <Icon name="sync" size={15} className={stillLoading ? 'hm-spin' : undefined} />
                            Refresh
                        </button>
                    </>
                }
            />

            <main className="hm-main">
                <div className="hm-page">
                    <header className="hm-head">
                        <div className="hm-head__text">
                            <h2>{greetingByTime()}{firstName ? `, ${firstName}` : ''}</h2>
                            <p>
                                {todayLabelLong()}
                                <span className="sd-sep">·</span>
                                {stillLoading
                                    ? 'Checking the facility…'
                                    : attention.length === 0
                                        ? 'Nothing needs your attention'
                                        : `${attention.length} ${plural(attention.length, 'thing needs', 'things need')} your attention`}
                            </p>
                        </div>
                        <nav className="hm-head__actions" aria-label="Shortcuts">
                            <Link href="/staff" className="btn btn-secondary btn-sm"><Icon name="person_add_alt" size={15} />Invite staff</Link>
                            <Link href="/provider-teams" className="btn btn-secondary btn-sm"><Icon name="groups" size={15} />New provider team</Link>
                            <Link href="/roles" className="btn btn-primary btn-sm"><Icon name="add" size={15} />Add a role</Link>
                        </nav>
                    </header>

                    {/* The facility in five numbers. Each one opens the page it comes from. */}
                    <section className="sd-kpis hm-kpis" aria-label="Key numbers">
                        <div className="hm-kpis__row">
                            <Link href="/roles" className="sd-kpi sd-kpi--hero">
                                {analyticsLoading
                                    ? <Skel w={64} h={64} />
                                    : <ProgressRing pct={criticalRoleFill.percent} color={criticalRoleFill.percent === 100 ? 'var(--success)' : undefined} />}
                                <span className="sd-kpi__body">
                                    <span className="sd-kpi__label">Critical roles covered</span>
                                    <span className="sd-kpi__value">
                                        {analyticsLoading ? <Skel w={90} h={30} /> : <>{criticalRoleFill.filled}<small> of {criticalRoleFill.total}</small></>}
                                    </span>
                                    <span className="sd-kpi__note">
                                        {analyticsLoading ? ' ' : criticalRoleFill.total === 0 ? 'No critical roles set yet' : 'have someone signed in'}
                                    </span>
                                </span>
                            </Link>

                            <Link href="/escalation" className={`sd-kpi${!loading && criticalRolesWithoutEscalation > 0 ? ' hm-kpi--crit' : !loading && criticalRolesTotal > 0 ? ' sd-kpi--ok' : ''}`}>
                                <span className="sd-kpi__label">
                                    <Icon name={criticalRolesWithoutEscalation > 0 ? 'link_off' : 'task_alt'} size={14} />Escalation ladders
                                </span>
                                <span className="sd-kpi__value">
                                    {loading ? <Skel w={90} h={30} /> : <>{laddersInPlace}<small> of {criticalRolesTotal}</small></>}
                                </span>
                                <span className="sd-kpi__note">
                                    {loading ? ' ' : criticalRolesTotal === 0
                                        ? 'No critical roles set yet'
                                        : criticalRolesWithoutEscalation > 0
                                            ? `${criticalRolesWithoutEscalation} critical ${plural(criticalRolesWithoutEscalation, 'role has', 'roles have')} none`
                                            : 'Every critical role has one'}
                                </span>
                            </Link>

                            <Link href="/analytics" className={`sd-kpi${!analyticsLoading && ackSlow ? ' sd-kpi--warn' : !analyticsLoading && ackMin > 0 ? ' sd-kpi--ok' : ''}`}>
                                <span className="sd-kpi__label"><Icon name="timer" size={14} />Time to acknowledge</span>
                                <span className="sd-kpi__value">{analyticsLoading ? <Skel w={90} h={30} /> : ackLabel}</span>
                                <span className="sd-kpi__note">
                                    {analyticsLoading ? ' ' : ackMin > 0 ? `critical messages, ${analyticsWindowDays}-day average` : 'No critical messages in this period'}
                                </span>
                            </Link>

                            <Link href="/staff" className="sd-kpi">
                                <span className="sd-kpi__label"><Icon name="badge" size={14} />Staff active</span>
                                <span className="sd-kpi__value">
                                    {loading ? <Skel w={90} h={30} /> : <>{staffAccountMetric.active.toLocaleString()}<small> of {staffAccountMetric.total.toLocaleString()}</small></>}
                                </span>
                                <span className="sd-kpi__note">{loading ? ' ' : `${staffAccountMetric.percent}% of accounts`}</span>
                            </Link>

                            <Link href="/patients" className="sd-kpi">
                                <span className="sd-kpi__label"><Icon name="personal_injury" size={14} />Patients</span>
                                <span className="sd-kpi__value">{loading ? <Skel w={60} h={30} /> : patientCount.toLocaleString()}</span>
                                <span className="sd-kpi__note">{loading ? ' ' : 'on the patient list'}</span>
                            </Link>
                        </div>
                    </section>

                    <div className="hm-grid">
                        <Panel
                            title="Needs attention"
                            sub={stillLoading && attention.length === 0 ? 'Checking roles, staff and imports' : attention.length === 0 ? 'Checked just now' : 'Most serious first'}
                            aside={
                                stillLoading && attention.length === 0 ? null : attention.length === 0
                                    ? <span className="sd-pill sd-pill--ok"><Icon name="check_circle" size={14} />All clear</span>
                                    : <span className={`sd-pill ${urgent > 0 ? 'sd-pill--crit' : 'sd-pill--info'}`}>
                                        <Icon name={urgent > 0 ? 'priority_high' : 'info'} size={14} />{attention.length} to review
                                    </span>
                            }
                        >
                            {attention.length > 0 ? (
                                <ul className="hm-todo">
                                    {attention.map(item => (
                                        <li key={item.id}>
                                            <Link href={item.href} className={`hm-todo__row hm-todo__row--${item.tone}`}>
                                                <span className="hm-todo__icon"><Icon name={item.icon} size={18} /></span>
                                                <span className="hm-todo__text">
                                                    <strong>{item.title}</strong>
                                                    <span>{item.detail}</span>
                                                </span>
                                                <span className="hm-todo__cta">{item.cta}<Icon name="arrow_forward" size={14} /></span>
                                            </Link>
                                        </li>
                                    ))}
                                </ul>
                            ) : stillLoading ? (
                                <div className="hm-panel__body hm-skel-rows" aria-hidden>
                                    <Skel w="100%" h={52} /><Skel w="100%" h={52} /><Skel w="100%" h={52} />
                                </div>
                            ) : (
                                <div className="hm-clear">
                                    <span className="hm-clear__icon"><Icon name="verified" size={22} /></span>
                                    <strong>Nothing needs your attention</strong>
                                    <span>Critical roles are covered, their escalation ladders are in place and recent imports ran clean.</span>
                                </div>
                            )}
                        </Panel>

                        <Panel
                            title="Team presence"
                            sub={presenceLoading
                                ? 'Loading who is around'
                                : signedInStaff.length === 0
                                    ? 'No one has signed in yet'
                                    : onlineCount > 0 ? `${onlineCount} online now, then the most recently active` : 'No one online now. Most recently active:'}
                            aside={<Link href="/staff" className="ro-link hm-link">Staff directory<Icon name="arrow_forward" size={14} /></Link>}
                        >
                            {presenceLoading ? (
                                <div className="hm-panel__body hm-skel-rows hm-skel-rows--two" aria-hidden>
                                    {Array.from({ length: 6 }, (_, i) => <Skel key={i} w="100%" h={44} />)}
                                </div>
                            ) : signedInStaff.length === 0 ? (
                                <p className="hm-empty"><Icon name="person_off" size={18} />No staff activity recorded yet.</p>
                            ) : (
                                <ul className="hm-people">
                                    {signedInStaff.map(person => (
                                        <li key={person.id} className="hm-person">
                                            <span className="hm-person__face">
                                                <PersonAvatar id={person.id} name={person.name} photo={person.photo || staffPhotos.get(person.id)} size={36} />
                                                <i className={`hm-dot hm-dot--${person.status}`} aria-hidden />
                                            </span>
                                            <span className="hm-person__text">
                                                <span className="hm-person__name">{person.name}</span>
                                                <span className="hm-person__job">{person.role}</span>
                                            </span>
                                            <span className={`hm-person__when${person.status === 'online' ? ' is-online' : ''}`}>
                                                {person.status === 'online' ? 'Online' : person.when}
                                            </span>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </Panel>

                        <Panel
                            title="Staff by job title"
                            sub={loading ? 'Loading the staff directory' : `${staffAccountMetric.total.toLocaleString()} staff, ${jobTitleBreakdown.length} job ${plural(jobTitleBreakdown.length, 'title')}`}
                            aside={!loading && jobTitleBreakdown.length > JOB_TITLES_SHOWN
                                ? <Link href="/staff" className="ro-link hm-link">All {jobTitleBreakdown.length}<Icon name="arrow_forward" size={14} /></Link>
                                : null}
                        >
                            {loading ? (
                                <div className="hm-panel__body hm-skel-rows" aria-hidden>
                                    {Array.from({ length: 5 }, (_, i) => <Skel key={i} w={`${92 - i * 14}%`} h={26} />)}
                                </div>
                            ) : titleRows.length === 0 ? (
                                <p className="hm-empty"><Icon name="groups" size={18} />No staff in the directory yet.</p>
                            ) : (
                                <BarList rows={titleRows} total={staffAccountMetric.total} unit="staff" />
                            )}
                        </Panel>

                        <Panel
                            title="Recent activity"
                            sub="Imports and changes made by admins"
                            aside={<Link href="/audit-log" className="ro-link hm-link">Audit log<Icon name="arrow_forward" size={14} /></Link>}
                        >
                            {loading ? (
                                <div className="hm-panel__body hm-skel-rows" aria-hidden>
                                    {Array.from({ length: 4 }, (_, i) => <Skel key={i} w="100%" h={40} />)}
                                </div>
                            ) : recent.length === 0 ? (
                                <p className="hm-empty"><Icon name="history" size={18} />Nothing has happened yet.</p>
                            ) : (
                                <ul className="hm-feed">
                                    {recent.map(item => (
                                        <li key={item.id} className={`hm-feed__row hm-feed__row--${item.tone}`}>
                                            <span className="hm-feed__icon"><Icon name={item.icon} size={16} /></span>
                                            <span className="hm-feed__text">
                                                <strong>{item.title}</strong>
                                                <span>{item.detail}</span>
                                            </span>
                                            <time className="hm-feed__time">{item.time}</time>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </Panel>

                    </div>

                    {/* These two keep their own heights: a short list shouldn't leave a hole in its card. */}
                    <div className="hm-grid hm-grid--loose">
                        <Panel
                            title="Messages by department"
                            sub={analyticsLoading
                                ? 'Loading message counts'
                                : departmentMessageMix.length > 0
                                    ? `${departmentMessagesTotal.toLocaleString()} ${plural(departmentMessagesTotal, 'message')} in the last ${analyticsWindowDays} days`
                                    : `Last ${analyticsWindowDays} days`}
                        >
                            {analyticsLoading ? (
                                <div className="hm-panel__body hm-skel-rows" aria-hidden>
                                    {Array.from({ length: 3 }, (_, i) => <Skel key={i} w={`${88 - i * 22}%`} h={26} />)}
                                </div>
                            ) : departmentMessageMix.length === 0 ? (
                                <p className="hm-empty"><Icon name="forum" size={18} />No messages were sent in this period.</p>
                            ) : (
                                <BarList rows={departmentMessageMix.map(m => ({ label: m.label, count: m.count }))} total={departmentMessagesTotal} unit="messages" />
                            )}
                        </Panel>

                        <Panel title="System checks" sub="Sign-in security, imports and sessions">
                            <ul className="hm-checks">
                                <li className="hm-check">
                                    <span className="hm-check__icon"><Icon name="lock" size={17} /></span>
                                    <span className="hm-check__text">
                                        <strong>Two-step sign-in</strong>
                                        <span>{loading ? ' ' : `${twoFactorAdoption.enabled.toLocaleString()} of ${twoFactorAdoption.total.toLocaleString()} accounts use it`}</span>
                                    </span>
                                    {loading ? <Skel w={56} h={22} /> : (
                                        <span className={`sd-tag ${twoFactorPct >= TWO_FACTOR_GOOD_PERCENT ? 'sd-tag--own' : 'sd-tag--soon'}`}>{twoFactorPct}%</span>
                                    )}
                                </li>
                                <li className="hm-check">
                                    <span className="hm-check__icon"><Icon name="sync" size={17} /></span>
                                    <span className="hm-check__text">
                                        <strong>Imports</strong>
                                        <span>Staff and patient files, last 24 hours</span>
                                    </span>
                                    {loading ? <Skel w={56} h={22} /> : failedImports24h > 0
                                        ? <span className="sd-tag sd-tag--full"><Icon name="error_outline" size={13} />{failedImports24h} failed</span>
                                        : <span className="sd-tag sd-tag--own"><Icon name="check" size={13} />Clean</span>}
                                </li>
                                <li className="hm-check">
                                    <span className="hm-check__icon"><Icon name="devices" size={17} /></span>
                                    <span className="hm-check__text">
                                        <strong>Sessions</strong>
                                        <span>Sign-ins open right now</span>
                                    </span>
                                    {loading ? <Skel w={40} h={22} /> : <span className="hm-check__value">{activeSessions.toLocaleString()}</span>}
                                </li>
                            </ul>
                        </Panel>
                    </div>
                </div>
            </main>
        </div>
    );
}
