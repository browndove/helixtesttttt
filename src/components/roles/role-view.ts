/**
 * What the Roles page shows about a role, apart from editing it: who is signed in, whether it
 * is covered, and which roles need attention. Shapes follow GET /roles (RoleResponse).
 */

import type { Person } from '@/lib/roster-api';

export type RoleLevel = { level: number; target: string; delay: string };

export type RoleView = {
    id: string;
    name: string;
    description: string;
    department: string;
    mandatory: boolean;
    enabled: boolean;
    priority: string;
    external_messaging?: boolean;
    is_transfer_role?: boolean;
    sign_in_restricted?: boolean;
    sign_in_allowed_user_ids?: string[];
    signed_in_by?: string;
    signed_in_user?: { id?: string; first_name?: string; last_name?: string; name?: string; email?: string };
    escalation_levels: RoleLevel[];
};

/** The person signed in to a role. */
export type Holder = { id: string; name: string; job: string; photo?: string; since: string };

export type RoleFilter = 'all' | 'vacant' | 'critical' | 'nopolicy';

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** Who is signed in to the role, with their photo and job title from the staff list; null when no one is. */
export function holderOf(role: RoleView, people: Map<string, Person>): Holder | null {
    const raw = role as unknown as Record<string, unknown>;
    const since = str(raw.signed_in_at);
    const su = role.signed_in_user;
    if (su && typeof su === 'object') {
        const id = str(su.id) || str(role.signed_in_by);
        const known = id ? people.get(id) : undefined;
        const name = str(su.name) || [str(su.first_name), str(su.last_name)].filter(Boolean).join(' ') || known?.name || str(su.email);
        if (name || id) {
            return { id, name: name || 'Unknown person', job: str((su as Record<string, unknown>).job_title) || known?.sub || '', photo: known?.photo, since };
        }
    }
    const by = str(role.signed_in_by);
    if (by) {
        const known = people.get(by);
        return { id: by, name: known?.name || 'Unknown person', job: known?.sub || '', photo: known?.photo, since };
    }
    return null;
}

export const isRestricted = (role: RoleView) => !!role.sign_in_restricted || (role.sign_in_allowed_user_ids || []).length > 0;
/** Only critical or mandatory roles have an escalation chain. */
export const canEscalate = (role: RoleView) => role.priority === 'Critical' || role.mandatory;
export const hasNoPolicy = (role: RoleView) => role.enabled && canEscalate(role) && !(role.escalation_levels?.length);
/** An active role with no one signed in. */
export const isVacant = (role: RoleView, people: Map<string, Person>) => role.enabled && !holderOf(role, people);

export function matchesFilter(role: RoleView, filter: RoleFilter, people: Map<string, Person>): boolean {
    if (filter === 'vacant') return isVacant(role, people);
    if (filter === 'critical') return role.priority === 'Critical';
    if (filter === 'nopolicy') return hasNoPolicy(role);
    return true;
}

export type RoleStats = {
    total: number;
    active: number;
    covered: number;
    vacant: string[];
    vacantCritical: number;
    critical: number;
    noPolicy: string[];
    disabled: number;
};

export function roleStats(roles: RoleView[], people: Map<string, Person>): RoleStats {
    const active = roles.filter(r => r.enabled);
    const vacant = active.filter(r => !holderOf(r, people));
    // Critical first, so the names shown are the ones that matter most.
    const byUrgency = [...vacant].sort((a, b) => Number(b.priority === 'Critical') - Number(a.priority === 'Critical'));
    return {
        total: roles.length,
        active: active.length,
        covered: active.length - vacant.length,
        vacant: byUrgency.map(r => r.name),
        vacantCritical: vacant.filter(r => r.priority === 'Critical').length,
        critical: roles.filter(r => r.priority === 'Critical').length,
        noPolicy: roles.filter(hasNoPolicy).map(r => r.name),
        disabled: roles.length - active.length,
    };
}

/** "since 14:05" today, "since 21 Dec" before that; '' when unknown. */
export function sinceLabel(iso: string): string {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const now = new Date();
    const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    return sameDay
        ? `since ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`
        : `since ${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`;
}

export const priorityTone = (priority: string) => (priority === 'Critical' ? 'crit' : priority === 'High' ? 'warn' : 'plain');
