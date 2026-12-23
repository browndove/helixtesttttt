'use client';

import { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'react';
import TopBar from '@/components/TopBar';
import CustomSelect, { type CustomSelectOption } from '@/components/CustomSelect';
import {
    MacVibrancyToast,
    MacVibrancyToastPortal,
    macToastLeading,
    type MacVibrancyToastVariant,
} from '@/components/MacVibrancyToast';
import { readCachedJson, writeCachedJson } from '@/lib/getJsonCache';
import {
    clampEscalationDelaySeconds,
    delayToSeconds,
    ESCALATION_DELAY_OPTIONS,
    MIN_ESCALATION_DELAY_SEC,
    secondsToDelay,
} from '@/lib/escalation-delays';
import {
    ladderLevelReactKey,
    ladderLevelsToPolicyPayload,
    ladderRowShowsDelay,
    policyToLadderLevels,
    type EscalationPolicyStepPayload,
} from '@/lib/escalation-policy-ladder';
import {
    applyEscalationRoleOverrides,
    escalationTargetsConflict,
    findNonCriticalEscalationTarget,
    isCriticalRole,
    normalizeRoleCriticalFields,
    resolveEscalationTargetRoleId,
    roleNamesConflictForEscalation,
} from '@/lib/role-escalation-ladder';
import {
    buildPolicyLookup,
    matchPolicyForRole,
    unwrapEscalationPolicyPayload,
} from '@/lib/escalation-policy-join';
import {
    extractEscalationPoliciesArray,
    loadAllEscalationPoliciesForRoles,
} from '@/lib/fetch-all-escalation-policies';
import { fetchAllStaffPayload } from '@/lib/fetch-all-staff';
import {
    ROLES_CACHE_DEPTS,
    ROLES_CACHE_HOSPITAL,
    ROLES_CACHE_POLICIES,
    ROLES_CACHE_ROLES,
    ROLES_CACHE_STAFF,
    ROLES_PAGE_CACHE_TTL_MS,
    currentRolesPageFacilityId,
    rolesPageCacheKey,
} from '@/lib/rolesAdminCache';
import { appendFacilityIdForProxy } from '@/lib/facility-client';
import { personFromStaff, type Person } from '@/lib/roster-api';
import RoleDetail from '@/components/roles/RoleDetail';
import RolesList from '@/components/roles/RolesList';
import RolesSummary from '@/components/roles/RolesSummary';
import { holderOf, matchesFilter, roleStats, type RoleFilter } from '@/components/roles/role-view';
import { Field, OptionList, OptionRow, RoleDialog } from '@/components/roles/role-form';
import { Callout, Icon, PeoplePicker, Switch } from '@/components/scheduling/roster-ui';
import { PersonAvatar } from '@/components/scheduling/scheduler-parts';

type EscalationLevel = {
    level: number;
    target: string;
    delay: string;
};

type EscalationStep = {
    id: string;
    step_order: number;
    target_role_id: string;
    target_role_name?: string;
    target_user_id?: string | null;
    target_user_name?: string;
    timeout_seconds: number | null;
};

type Policy = {
    id: string;
    role_id: string;
    role_name?: string;
    user_id?: string | null;
    user_name?: string;
    initial_timeout_seconds: number;
    steps: EscalationStep[];
    created_at?: string;
    updated_at?: string;
};

function extractPolicies(raw: unknown): Policy[] {
    return extractEscalationPoliciesArray(raw) as Policy[];
}

/**
 * Keep a just-saved multi-step ladder when a refresh returns only empty/primary-only
 * steps (the "disappear" bug). Do not prefer previous when incoming also has 2+
 * filled levels — that would block intentional shorten and could re-apply stale longer chains.
 */
function preferRicherEscalationLevels(
    incoming: EscalationLevel[],
    previous: EscalationLevel[] | undefined,
): EscalationLevel[] {
    const prev = previous || [];
    const incomingFilled = incoming.filter(l => Boolean(String(l.target || '').trim())).length;
    const prevFilled = prev.filter(l => Boolean(String(l.target || '').trim())).length;
    if (prevFilled > 1 && incomingFilled <= 1) return prev;
    return incoming;
}

type RoutingRule = {
    id: string;
    label: string;
    desc: string;
    enabled: boolean;
};

type Role = {
    id: string;
    name: string;
    description: string;
    department: string;
    department_id?: string;
    department_name?: string;
    /** Workstation (care unit) the role belongs to, instead of a department. */
    unit_id?: string;
    unit?: { id?: string; name?: string } | null;
    mandatory: boolean;
    enabled: boolean;
    priority: string;
    visible_in_directory: boolean;
    /** Whether this role is enabled for facility external communication (cross-facility messaging). */
    external_messaging?: boolean;
    /** When true, role is used for patient transfer workflows. */
    is_transfer_role?: boolean;
    sign_in_restricted?: boolean;
    sign_in_allowed_user_ids?: string[];
    signed_in_by?: string;
    signed_in_user?: {
        id?: string;
        first_name?: string;
        last_name?: string;
        name?: string;
        email?: string;
    };
    escalation_routing: RoutingRule[];
    escalation_levels: EscalationLevel[];
};

function splitRoleName(name: string): { prefix: string; suffix: string } {
    const trimmed = String(name || '').trim();
    if (!trimmed) return { prefix: '', suffix: '' };
    const [first, ...rest] = trimmed.split(' - ');
    if (rest.length === 0) {
        return { prefix: '', suffix: trimmed };
    }
    return {
        prefix: first.trim(),
        suffix: rest.join(' - ').trim(),
    };
}

/** Join prefix + suffix for compound role names; preserves user capitalization (trim only). */
function buildRoleName(prefix: string, suffix: string): string {
    const cleanPrefix = String(prefix || '').trim();
    const cleanSuffix = String(suffix || '').trim();
    if (cleanPrefix) {
        return cleanSuffix ? `${cleanPrefix} - ${cleanSuffix}` : cleanPrefix;
    }
    return cleanSuffix;
}

/** Read transfer-role flag from API objects (supports alternate keys and string/number JSON). */
function readIsTransferRoleFromRaw(raw: Record<string, unknown>): boolean | undefined {
    const keys = ['is_transfer_role', 'transfer_role', 'isTransferRole'] as const;
    for (const k of keys) {
        if (!Object.prototype.hasOwnProperty.call(raw, k)) continue;
        const v = raw[k as string];
        if (v === true || v === 1) return true;
        if (v === false || v === 0) return false;
        if (typeof v === 'string') {
            const s = v.trim().toLowerCase();
            if (s === 'true' || s === '1' || s === 'yes') return true;
            if (s === 'false' || s === '0' || s === 'no' || s === '') return false;
        }
        if (v == null) return undefined;
        return Boolean(v);
    }
    return undefined;
}

/** Role GET responses may be flat or wrapped (`data`, `role`, etc.). */
function unwrapRoleApiPayload(input: unknown): Record<string, unknown> | null {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    let cur: Record<string, unknown> = input as Record<string, unknown>;
    for (let depth = 0; depth < 5; depth++) {
        const id = cur.id ?? cur.role_id;
        if (typeof id === 'string' && id.length > 0) return cur;
        const next = cur.data ?? cur.role ?? cur.item ?? cur.result ?? cur.payload;
        if (!next || typeof next !== 'object' || Array.isArray(next)) break;
        cur = next as Record<string, unknown>;
    }
    return Object.keys(cur).length > 0 ? cur : null;
}

function parseFetchJsonBody(text: string): unknown {
    try {
        return JSON.parse(text) as unknown;
    } catch {
        return null;
    }
}

function apiErrorMessage(parsed: unknown, fallback: string): string {
    if (!parsed || typeof parsed !== 'object') return fallback;
    const rec = parsed as Record<string, unknown>;
    const msg = String(rec.message || rec.detail || rec.error || '').trim();
    return msg || fallback;
}

function roleIdFromApiPayload(parsed: unknown): string {
    const flat = unwrapRoleApiPayload(parsed);
    if (!flat) return '';
    return String(flat.id ?? flat.role_id ?? '').trim();
}

function policyIdFromApiPayload(parsed: unknown): string {
    const flat = unwrapRoleApiPayload(parsed);
    if (!flat) return '';
    return String(flat.id ?? flat.policy_id ?? '').trim();
}

function additionalEscalationTargets(levels: EscalationLevel[]): EscalationLevel[] {
    return clampEscalationLevels(levels).filter(l => l.level >= 2 && String(l.target || '').trim());
}

function findDuplicateRoleName(candidate: string, existing: Role[]): string | undefined {
    const trimmed = candidate.trim();
    if (!trimmed) return undefined;
    const roleNameToIdLower = new Map<string, string>();
    for (const r of existing) {
        if (r.name?.trim()) roleNameToIdLower.set(r.name.trim().toLowerCase(), r.id);
    }
    for (const r of existing) {
        if (!r.name?.trim()) continue;
        if (roleNamesConflictForEscalation(trimmed, r.name, roleNameToIdLower)) return r.name;
    }
    return undefined;
}

async function postEscalationStepsBulk(
    policyId: string,
    steps: EscalationPolicyStepPayload[],
): Promise<{ ok: boolean; message: string }> {
    if (steps.length === 0) return { ok: true, message: '' };
    const res = await fetch(`/api/proxy/escalation-policies/${policyId}/steps/bulk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ steps }),
    });
    const parsed = parseFetchJsonBody(await res.text());
    if (!res.ok) {
        return { ok: false, message: apiErrorMessage(parsed, 'Failed to save escalation steps') };
    }
    return { ok: true, message: '' };
}

function normalizeRoleForUi<T extends Role>(role: T, deptIdToName: Map<string, string> = new Map()): T {
    const rec = role as unknown as Record<string, unknown>;
    const department = resolveRoleDepartment(rec, deptIdToName);
    return normalizeRoleCriticalFields({
        ...role,
        department,
        enabled: role.enabled ?? true,
        visible_in_directory: role.visible_in_directory ?? true,
    } as T);
}

function getFilledEscalationLevels(levels: EscalationLevel[]): EscalationLevel[] {
    return clampEscalationLevels(levels).filter(l => Boolean(String(l.target || '').trim()));
}

function countFilledEscalationLevels(levels: EscalationLevel[]): number {
    return getFilledEscalationLevels(levels).length;
}

/** Level 1 is always the role this ladder belongs to; further levels start empty. */
function ensurePrimaryEscalationLevel(
    levels: EscalationLevel[],
    primaryName: string,
    defaultDelay = '5 min',
): EscalationLevel[] {
    const primary = primaryName.trim();
    if (!primary) return clampEscalationLevels(levels);
    const sorted = clampEscalationLevels(levels).sort((a, b) => a.level - b.level);
    if (sorted.length === 0) {
        return [{ level: 1, target: primary, delay: defaultDelay }];
    }
    const levelOne = sorted.find(l => l.level === 1);
    const rest = sorted.filter(l => l.level !== 1);
    return clampEscalationLevels([
        { level: 1, target: primary, delay: levelOne?.delay || defaultDelay },
        ...rest,
    ]);
}

function escalationLevelMissingTarget(levels: EscalationLevel[], primaryName?: string): boolean {
    const primary = primaryName?.trim();
    return clampEscalationLevels(levels).some(l => {
        if (primary && l.level === 1) return false;
        return !String(l.target || '').trim();
    });
}

type TemplateRole = {
    name: string;
    description: string;
    delay: string;
};

type RoleTemplate = {
    id: string;
    name: string;
    description: string;
    roles: TemplateRole[];
};

const roleTemplates: RoleTemplate[] = [
    {
        id: 'ed-critical',
        name: 'Emergency Department Critical',
        description: 'Creates 3 roles linked in an escalation chain for the Emergency Department.',
        roles: [
            { name: 'ED Doctor On-Call', description: 'Primary critical responder for Emergency Department cases.', delay: '30 sec' },
            { name: 'ED Supervisor', description: 'Escalation Level 1 — receives unacknowledged ED cases.', delay: '3 min' },
            { name: 'CEO', description: 'Final escalation — executive leadership for unresolved ED emergencies.', delay: '7 min' },
        ],
    },
    {
        id: 'inpatient-ward',
        name: 'Inpatient Ward Critical',
        description: 'Creates 3 roles linked in an escalation chain for inpatient wards (department-based).',
        roles: [
            { name: 'Doctor in Charge of Patient', description: 'Primary attending doctor responsible for the inpatient case.', delay: '30 sec' },
            { name: 'Department Lead', description: 'Escalation Level 1 — department lead for unacknowledged inpatient cases.', delay: '3 min' },
            { name: 'CEO', description: 'Final escalation — executive leadership for unresolved inpatient emergencies.', delay: '7 min' },
        ],
    },
    {
        id: 'icu-critical',
        name: 'ICU Critical',
        description: 'Creates 3 roles linked in an escalation chain for the Intensive Care Unit.',
        roles: [
            { name: 'ICU Doctor On-Call', description: 'Primary critical responder for ICU patient situations.', delay: '30 sec' },
            { name: 'ICU Department Lead', description: 'Escalation Level 1 — ICU lead for unacknowledged critical cases.', delay: '3 min' },
            { name: 'CEO', description: 'Final escalation — executive leadership for unresolved ICU emergencies.', delay: '7 min' },
        ],
    },
    {
        id: 'maternity',
        name: 'Maternity Ward Critical',
        description: 'Creates 3 roles linked in an escalation chain for the maternity and labor ward.',
        roles: [
            { name: 'OBGYN On-Call', description: 'Primary on-call OBGYN for maternity and labor ward cases.', delay: '30 sec' },
            { name: 'OBGYN Department Supervisor', description: 'Escalation Level 1 — OBGYN supervisor for unacknowledged cases.', delay: '3 min' },
            { name: 'CEO', description: 'Final escalation — executive leadership for unresolved maternity emergencies.', delay: '7 min' },
        ],
    },
    {
        id: 'pediatrics-nicu',
        name: 'Pediatrics Critical',
        description: 'Creates 3 roles linked in an escalation chain for pediatrics and neonatal intensive care.',
        roles: [
            { name: 'Peds Doctor On-Call', description: 'Primary on-call doctor for pediatric and NICU critical situations.', delay: '30 sec' },
            { name: 'Peds Unit Lead', description: 'Escalation Level 1 — pediatrics unit lead for unacknowledged cases.', delay: '3 min' },
            { name: 'CEO', description: 'Final escalation — executive leadership for unresolved pediatric emergencies.', delay: '7 min' },
        ],
    },
    {
        id: 'theatre-anaesthesia',
        name: 'Operating Theatre Critical',
        description: 'Creates 3 roles linked in an escalation chain for the operating theatre and anaesthesia.',
        roles: [
            { name: 'Anaesthesia On-Call', description: 'Primary on-call anaesthetist for operating theatre cases.', delay: '30 sec' },
            { name: 'Theatre Supervisor', description: 'Escalation Level 1 — senior theatre staff for unacknowledged cases.', delay: '3 min' },
            { name: 'CEO', description: 'Final escalation — executive leadership for unresolved theatre emergencies.', delay: '7 min' },
        ],
    },
    {
        id: 'ambulance-referral',
        name: 'Ambulance Transfers Critical',
        description: 'Creates 3 roles linked in an escalation chain for ambulance arrivals, referrals, and transfers.',
        roles: [
            { name: 'ED Triage On-Call', description: 'Primary triage responder for ambulance arrivals and referrals.', delay: '30 sec' },
            { name: 'ED Supervisor', description: 'Escalation Level 1 — ED supervisor for unacknowledged referral cases.', delay: '3 min' },
            { name: 'CEO', description: 'Final escalation — executive leadership for unresolved transfer emergencies.', delay: '7 min' },
        ],
    },
    {
        id: 'safety-threat',
        name: 'Safety Threat Escalation',
        description: 'Creates 3 roles linked in an escalation chain for non-clinical security incidents and threats.',
        roles: [
            { name: 'Safety Officer', description: 'Primary security responder for violence, threats, or safety incidents.', delay: '30 sec' },
            { name: 'Hospital Administrator On-Call', description: 'Escalation Level 1 — administrator for unacknowledged security incidents.', delay: '3 min' },
            { name: 'CEO', description: 'Final escalation — CEO for unresolved safety or threat situations.', delay: '5 min' },
        ],
    },
    {
        id: 'missing-child',
        name: 'Missing Child',
        description: 'Creates 3 roles linked in an escalation chain for missing child incidents.',
        roles: [
            { name: 'Ward Nurse In-Charge', description: 'Primary responder — ward nurse in charge during missing child incidents.', delay: '30 sec' },
            { name: 'Safety Officer', description: 'Escalation Level 1 — security supervisor for unresolved missing child cases.', delay: '2 min' },
            { name: 'Administrator On-Call', description: 'Final escalation — administrator for unresolved missing child incidents.', delay: '5 min' },
        ],
    },
];

const defaultRoutingRules: RoutingRule[] = [
    { id: 'by-dept', label: 'By Department', desc: 'Escalate to staff within the same department.', enabled: true },
    { id: 'by-floor', label: 'By Floor', desc: 'Escalate to nearest available staff on the same floor.', enabled: false },
    { id: 'by-ward', label: 'By Ward', desc: 'Route to staff assigned to the same ward or unit.', enabled: true },
    { id: 'by-role', label: 'By Role Hierarchy', desc: 'Escalate up the role hierarchy (e.g. Nurse → Charge Nurse → Attending).', enabled: true },
];

/** Level 1 = primary role; at most two further escalation targets (3 steps total). */
const ESCALATION_LADDER_MAX_LEVELS = 3;

/** A restricted role with no one allowed can't be signed in to, so it can't be saved that way. */
const RESTRICTED_NEEDS_STAFF = 'Choose at least one staff member who can sign in, or turn Restricted sign-in off.';

const ROLES_PER_PAGE = 25;

function clampEscalationLevels(levels: EscalationLevel[]): EscalationLevel[] {
    const sorted = [...levels].sort((a, b) => a.level - b.level);
    return sorted.slice(0, ESCALATION_LADDER_MAX_LEVELS).map((l, i) => ({ ...l, level: i + 1 }));
}

const escalationTargetOptions = ['Same Role', 'Supervisor', 'Department Head', 'Admin On-Call', 'Charge Nurse', 'Attending Physician', 'ED Doctor On-Call', 'ED Supervisor', 'CEO', 'Doctor in Charge of Patient', 'Department Lead', 'ICU Doctor On-Call', 'ICU Department Lead', 'OBGYN On-Call', 'OBGYN Department Supervisor', 'Peds Doctor On-Call', 'Peds Unit Lead', 'Anaesthesia On-Call', 'Theatre Supervisor', 'ED Triage On-Call', 'Safety Officer', 'Hospital Administrator On-Call', 'Ward Nurse In-Charge', 'Administrator On-Call'];

function extractDepartmentNames(raw: unknown): string[] {
    const list = Array.isArray(raw)
        ? raw
        : (raw && typeof raw === 'object'
            ? ((raw as { items?: unknown; data?: unknown; departments?: unknown }).items
                || (raw as { items?: unknown; data?: unknown; departments?: unknown }).data
                || (raw as { items?: unknown; data?: unknown; departments?: unknown }).departments)
            : []);

    if (!Array.isArray(list)) return [];

    const names = list
        .map((d: unknown) => {
            if (!d || typeof d !== 'object') return '';
            const rec = d as Record<string, unknown>;
            const nameRaw = rec.name ?? rec.department_name;
            return typeof nameRaw === 'string' ? nameRaw.trim() : '';
        })
        .filter(Boolean);

    return Array.from(new Set(names));
}

/** The staff list as people with a job title and photo, for avatars and the sign-in picker. */
function extractStaffPeople(raw: unknown): Person[] {
    const rec = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const list = Array.isArray(raw)
        ? raw
        : ['items', 'data', 'staff', 'results', 'users', 'rows', 'records'].map(k => rec[k]).find(Array.isArray)
            || Object.values(rec).find(Array.isArray)
            || [];
    const seen = new Set<string>();
    return (list as unknown[])
        .map(personFromStaff)
        .filter((p): p is Person => !!p && !seen.has(p.id) && !!seen.add(p.id))
        .sort((a, b) => a.name.localeCompare(b.name));
}

function resolveRoleDepartment(
    role: Record<string, unknown>,
    deptMap: Map<string, string>
): string {
    // A role linked to a workstation shows the workstation's name.
    const unitRaw = role.unit;
    if (unitRaw && typeof unitRaw === 'object' && !Array.isArray(unitRaw)) {
        const unitName = String((unitRaw as Record<string, unknown>).name || '').trim();
        if (unitName) return unitName;
    }
    const deptRaw = role.department;
    const deptName = String(role.department_name || '').trim();
    const deptId = String(role.department_id || role.departmentId || '').trim();

    if (deptRaw && typeof deptRaw === 'object' && !Array.isArray(deptRaw)) {
        const nested = deptRaw as Record<string, unknown>;
        const nestedName = String(nested.name || nested.department_name || '').trim();
        if (nestedName) return nestedName;
        const nestedId = String(nested.id || nested.department_id || '').trim();
        if (nestedId && deptMap.has(nestedId)) return deptMap.get(nestedId) || '';
    }

    if (typeof deptRaw === 'string' && deptRaw.trim()) {
        const raw = deptRaw.trim();
        if (deptMap.has(raw)) return deptMap.get(raw) || '';
        return raw;
    }

    // Some backend responses include both department_name and department object/string.
    // Prefer the concrete department field first, then fall back to department_name.
    if (deptName) return deptName;

    if (deptId && deptMap.has(deptId)) return deptMap.get(deptId) || '';
    return '';
}

/** A department as GET /departments returns it, with the workstation it stands for (if any). */
type DeptMeta = { id: string; name: string; workstation_type?: string; workstation_id?: string };
/** A primary workstation from GET /units. */
type WorkUnit = { id: string; name: string };

/**
 * Where a role belongs, as one dropdown value: `unit:<id>` (a workstation) or `dept:<id>`.
 * POST/PUT /roles take unit_id or department_id, never both.
 */
function placeFieldsFor(key: string): { unit_id?: string; department_id?: string } {
    if (key.startsWith('unit:')) return { unit_id: key.slice(5) };
    if (key.startsWith('dept:')) return { department_id: key.slice(5) };
    return {};
}

function parseDeptMeta(raw: unknown): DeptMeta[] {
    const r = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null;
    const list = Array.isArray(raw) ? raw : (r ? (r.items || r.data || r.departments) : null);
    if (!Array.isArray(list)) return [];
    return list.flatMap((d): DeptMeta[] => {
        if (!d || typeof d !== 'object') return [];
        const rec = d as Record<string, unknown>;
        const id = typeof rec.id === 'string' ? rec.id : typeof rec.department_id === 'string' ? rec.department_id : '';
        const nameRaw = rec.name ?? rec.department_name;
        const name = typeof nameRaw === 'string' ? nameRaw.trim() : '';
        if (!id || !name) return [];
        return [{
            id,
            name,
            ...(typeof rec.workstation_type === 'string' && rec.workstation_type ? { workstation_type: rec.workstation_type } : {}),
            ...(typeof rec.workstation_id === 'string' && rec.workstation_id ? { workstation_id: rec.workstation_id } : {}),
        }];
    });
}

function parsePrimaryUnits(raw: unknown): WorkUnit[] {
    const r = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null;
    const list = Array.isArray(raw) ? raw : (r ? (r.items || r.data || r.units) : null);
    if (!Array.isArray(list)) return [];
    return list.flatMap((u): WorkUnit[] => {
        if (!u || typeof u !== 'object') return [];
        const rec = u as Record<string, unknown>;
        const id = typeof rec.id === 'string' ? rec.id : '';
        const name = typeof rec.name === 'string' ? rec.name.trim() : '';
        // Units moved to Other Departments have no roster and aren't workstations.
        if (!id || !name || rec.workstation_type === 'other') return [];
        return [{ id, name }];
    });
}

const byPlaceName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });

export default function RolesBuilderAssignment() {
    const DESC_LIMIT = 200;
    const [roles, setRoles] = useState<Role[]>([]);
    const [policies, setPolicies] = useState<Policy[]>([]);
    const [departments, setDepartments] = useState<string[]>([]);
    const [deptIdMap, setDeptIdMap] = useState<Map<string, string>>(new Map());
    const [deptMeta, setDeptMeta] = useState<DeptMeta[]>([]);
    const [workUnits, setWorkUnits] = useState<WorkUnit[]>([]);
    /** Department UUID → display name (resolveRoleDepartment expects id → name). */
    const departmentIdToName = useMemo(() => {
        const m = new Map<string, string>();
        deptIdMap.forEach((id, name) => {
            if (id && name) m.set(id, name);
        });
        return m;
    }, [deptIdMap]);
    /**
     * Department dropdown: primary workstations, then departments that aren't workstations.
     * A department that stands for a workstation is listed once, as the workstation.
     * Without the workstation list (older backend or a failed fetch) it's the plain department list.
     */
    const placeOptions = useMemo((): CustomSelectOption[] => {
        const unitIds = new Set(workUnits.map(u => u.id));
        const unitNames = new Set(workUnits.map(u => u.name.toLowerCase()));
        const depts = deptMeta
            .filter(d => !(d.workstation_id && unitIds.has(d.workstation_id)) && !(d.workstation_type !== 'other' && unitNames.has(d.name.toLowerCase())))
            .sort(byPlaceName);
        if (!workUnits.length) return depts.map(d => ({ label: d.name, value: `dept:${d.id}` }));
        return [
            ...[...workUnits].sort(byPlaceName).map(u => ({ label: u.name, value: `unit:${u.id}`, group: 'Workstations' })),
            ...depts.map(d => ({ label: d.name, value: `dept:${d.id}`, group: 'Other departments' })),
        ];
    }, [workUnits, deptMeta]);

    const placeNameFor = useCallback(
        (key: string) => placeOptions.find(o => o.value === key)?.label || '',
        [placeOptions],
    );

    /** The dropdown value for a role's current workstation or department. */
    const placeKeyForRole = useCallback((role: Role): string => {
        const rec = role as unknown as Record<string, unknown>;
        const nestedUnit = rec.unit && typeof rec.unit === 'object' ? rec.unit as Record<string, unknown> : null;
        const unitId = String(role.unit_id || nestedUnit?.id || '').trim();
        if (unitId && placeOptions.some(o => o.value === `unit:${unitId}`)) return `unit:${unitId}`;
        const nestedDept = rec.department && typeof rec.department === 'object' ? rec.department as Record<string, unknown> : null;
        const deptId = String(role.department_id || nestedDept?.id || '').trim();
        if (deptId) {
            const dept = deptMeta.find(d => d.id === deptId);
            if (dept?.workstation_id && placeOptions.some(o => o.value === `unit:${dept.workstation_id}`)) return `unit:${dept.workstation_id}`;
            if (placeOptions.some(o => o.value === `dept:${deptId}`)) return `dept:${deptId}`;
        }
        const name = String(role.department || '').trim().toLowerCase();
        return name ? (placeOptions.find(o => o.label.toLowerCase() === name)?.value || '') : '';
    }, [placeOptions, deptMeta]);

    const [toast, setToast] = useState<{ message: string; variant: MacVibrancyToastVariant } | null>(null);
    const [search, setSearch] = useState('');
    const [rolesPage, setRolesPage] = useState(1);
    const [loading, setLoading] = useState(true);
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const detailPanelRef = useRef<HTMLDivElement | null>(null);
    /** Ignore stale overlapping fetchData completions (mount + post-save races). */
    const fetchDataGenRef = useRef(0);

    // Add Role multi-step form state
    const [showAddForm, setShowAddForm] = useState(false);
    const [addStep, setAddStep] = useState(2); // 2 = custom basic info, 3 = custom escalation settings
    const [selectedTemplate, setSelectedTemplate] = useState<RoleTemplate>(roleTemplates[0]);
    const [templateDept, setTemplateDept] = useState('');
    const [templateCreating, setTemplateCreating] = useState(false);
    const [newRoleName, setNewRoleName] = useState('');
    const [newRoleDesc, setNewRoleDesc] = useState('');
    const [newRoleDept, setNewRoleDept] = useState('');
    const [newRoleMandatory, setNewRoleMandatory] = useState(false);
    const [newRestricted, setNewRestricted] = useState(false);
    const [newRoleExternalMessaging, setNewRoleExternalMessaging] = useState(false);
    const [newRoleIsTransferRole, setNewRoleIsTransferRole] = useState(false);
    const [newAllowedUserIds, setNewAllowedUserIds] = useState<string[]>([]);
    const [newRouting, setNewRouting] = useState<RoutingRule[]>([]);
    const [newEscLevels, setNewEscLevels] = useState<EscalationLevel[]>([]);
    /** Role created on step 2 before escalation-only save on step 3. */
    const [pendingNewRole, setPendingNewRole] = useState<Role | null>(null);
    const [addRoleSaving, setAddRoleSaving] = useState(false);

    // Edit modal state
    const [editingRole, setEditingRole] = useState<Role | null>(null);
    const [editStep, setEditStep] = useState(1);
    const [editName, setEditName] = useState(''); // suffix / full name depending on prefix
    const [editPrefix, setEditPrefix] = useState('');
    const [editDesc, setEditDesc] = useState('');
    const [editDept, setEditDept] = useState('');
    const [editMandatory, setEditMandatory] = useState(false);
    const [editRestricted, setEditRestricted] = useState(false);
    const [editAllowedUserIds, setEditAllowedUserIds] = useState<string[]>([]);
    const [editIsTransferRole, setEditIsTransferRole] = useState(false);
    const [editRouting, setEditRouting] = useState<RoutingRule[]>([]);
    const [editEscLevels, setEditEscLevels] = useState<EscalationLevel[]>([]);
    const [editSaving, setEditSaving] = useState(false);
    /** After user changes Transfer in the edit modal, do not overwrite from late role-detail fetch. */
    const editTransferRoleTouchedRef = useRef(false);

    // Confirm delete state
    const [confirmDelete, setConfirmDelete] = useState<Role | null>(null);
    /** Staff with job titles and photos, for avatars and the staff pickers. */
    const [staffPeople, setStaffPeople] = useState<Person[]>([]);
    const peopleById = useMemo(() => new Map(staffPeople.map(p => [p.id, p])), [staffPeople]);
    /** Loading the staff list on its own, for the pickers: when the page's load left it empty. */
    const [staffLoad, setStaffLoad] = useState<'idle' | 'loading' | 'failed'>('idle');
    const loadStaff = useCallback(() => {
        setStaffLoad('loading');
        fetchAllStaffPayload({ credentials: 'include' }).then(
            ({ ok, data }) => {
                if (ok) setStaffPeople(extractStaffPeople(data));
                setStaffLoad(ok ? 'idle' : 'failed');
            },
            () => setStaffLoad('failed'),
        );
    }, []);
    /** Called when a staff picker is about to show: loads staff if there are none yet. */
    const ensureStaff = () => { if (staffPeople.length === 0 && staffLoad !== 'loading') loadStaff(); };
    /** Shown in place of a staff picker while there is no staff list. */
    const staffMissingNote = (
        <div className="wp-quiet">
            <Icon name={staffLoad === 'failed' ? 'cloud_off' : 'group'} size={18} />
            <span>{staffLoad === 'loading' ? 'Loading staff…' : staffLoad === 'failed' ? 'Couldn’t load the staff list.' : 'The staff list isn’t loaded yet.'}</span>
            {staffLoad !== 'loading' && <button type="button" className="btn btn-secondary btn-xs" onClick={loadStaff}>{staffLoad === 'failed' ? 'Try again' : 'Load staff'}</button>}
        </div>
    );
    /** Which roles the list shows; set from the summary strip or the list's own filter. */
    const [roleFilter, setRoleFilter] = useState<RoleFilter>('all');
    const [facilityExternalEnabled, setFacilityExternalEnabled] = useState(true);

    // Expanded chain indicator in table
    // Expanded "other chains" in detail panel
    const [showOtherChains, setShowOtherChains] = useState(false);
    // Sign-in staff state
    const [signInLoading, setSignInLoading] = useState(false);

    // Compute chain associations for every role: map role name → array of { source, levels }
    const chainsByRole = useMemo(() => {
        const map = new Map<string, { source: string; sourceId: string; levels: EscalationLevel[] }[]>();
        const seen = new Map<string, Set<string>>();
        for (const r of roles) {
            const levels = r.escalation_levels?.length ? r.escalation_levels : [];
            if (levels.length === 0) continue;
            const chainKey = levels.map(l => `${l.target}|${l.delay}`).join(';;');
            const chain = { source: r.name, sourceId: r.id, levels: levels.slice().sort((a, b) => a.level - b.level) };
            for (const lvl of levels) {
                const name = lvl.target.toLowerCase();
                if (!map.has(name)) { map.set(name, []); seen.set(name, new Set()); }
                if (!seen.get(name)!.has(chainKey)) {
                    seen.get(name)!.add(chainKey);
                    map.get(name)!.push(chain);
                }
            }
        }
        return map;
    }, [roles]);

    const showToast = (msg: string, variant: MacVibrancyToastVariant = 'success') => {
        setToast({ message: msg, variant });
        setTimeout(() => setToast(null), 2800);
    };

    const ingestRolesPagePayloads = useCallback(
        (
            ok: { roles: boolean; depts: boolean; policies: boolean; staff: boolean },
            parsed: {
                roles: unknown;
                departments: unknown;
                policies: unknown;
                staff: unknown;
                facility: unknown | null;
            },
        ) => {
            if (parsed.facility != null && typeof parsed.facility === 'object') {
                const rec = parsed.facility as Record<string, unknown>;
                const v = rec.external_messaging_enabled;
                setFacilityExternalEnabled(v !== false && v !== 'false' && v !== 0);
            }

            let deptMap = new Map<string, string>();
            if (ok.depts && parsed.departments != null) {
                const depts = parsed.departments;
                setDepartments(extractDepartmentNames(depts));
                setDeptMeta(parseDeptMeta(depts));
                const deptRec = depts as Record<string, unknown>;
                const list = Array.isArray(depts) ? depts : (deptRec.items || deptRec.data || deptRec.departments || []);
                const nameToId = new Map<string, string>();
                if (Array.isArray(list)) {
                    for (const d of list) {
                        if (!d || typeof d !== 'object') continue;
                        const rec = d as Record<string, unknown>;
                        const depId = typeof rec.id === 'string'
                            ? rec.id
                            : typeof rec.department_id === 'string'
                                ? rec.department_id
                                : '';
                        const nameRaw = rec.name ?? rec.department_name;
                        const name = typeof nameRaw === 'string' ? nameRaw.trim() : '';
                        if (depId && name) {
                            deptMap.set(depId, name);
                            nameToId.set(name, depId);
                        }
                    }
                }
                setDeptIdMap(nameToId);
            }

            let policiesArr: Policy[] = [];
            if (ok.policies && parsed.policies != null) {
                policiesArr = extractPolicies(parsed.policies);
                setPolicies(policiesArr);
            }

            if (ok.staff && parsed.staff != null) {
                setStaffPeople(extractStaffPeople(parsed.staff));
            }
            // When the staff request fails, the list already loaded stays: the pickers load it again on demand.

            if (ok.roles && parsed.roles != null) {
                const data = parsed.roles;
                const rolesArr = Array.isArray(data) ? data : [];
                const roleNameMap = new Map(rolesArr.map((r: Role) => [r.id, r.name]));
                const policyLookup = buildPolicyLookup(policiesArr);
                setRoles(prev => {
                    const prevById = new Map(prev.map(x => [x.id, x]));
                    const mapped = rolesArr.map((r: Role & { department_id?: string; department_name?: string; department?: unknown }) => {
                    const policy = matchPolicyForRole(r, policyLookup);
                    const fromPolicy = policy
                        ? policyToLadderLevels(
                            policy.role_id,
                            r.name,
                            policy.initial_timeout_seconds,
                            policy.steps || [],
                            roleNameMap,
                        )
                        : [];
                    const prevR = prevById.get(r.id);
                    // Keep a just-saved richer ladder if refresh returned empty/partial steps.
                    // If the policy is missing from the list mid-refresh, keep previous levels
                    // (intentional deletes clear local state to [] before fetchData).
                    const policyLevels = !policy
                        ? (prevR?.escalation_levels || [])
                        : preferRicherEscalationLevels(fromPolicy, prevR?.escalation_levels);
                    const deptResolved = resolveRoleDepartment(r as unknown as Record<string, unknown>, deptMap);
                        const raw = r as unknown as Record<string, unknown>;
                        const fromApi = readIsTransferRoleFromRaw(raw);
                        const isTransferRole = fromApi !== undefined
                            ? fromApi
                            : (typeof prevR?.is_transfer_role === 'boolean' ? prevR.is_transfer_role : false);
                    return normalizeRoleForUi({
                        ...r,
                            is_transfer_role: isTransferRole,
                        department: deptResolved,
                        escalation_routing: r.escalation_routing || [],
                        escalation_levels: policyLevels,
                    }, deptMap);
                    });
                    return mapped;
                });
            }
        },
        [],
    );

    useLayoutEffect(() => {
        const facilityId = currentRolesPageFacilityId();
        const rolesJ = readCachedJson(rolesPageCacheKey(ROLES_CACHE_ROLES, facilityId), ROLES_PAGE_CACHE_TTL_MS);
        const deptsJ = readCachedJson(rolesPageCacheKey(ROLES_CACHE_DEPTS, facilityId), ROLES_PAGE_CACHE_TTL_MS);
        const policiesJ = readCachedJson(rolesPageCacheKey(ROLES_CACHE_POLICIES, facilityId), ROLES_PAGE_CACHE_TTL_MS);
        const staffJ = readCachedJson(rolesPageCacheKey(ROLES_CACHE_STAFF, facilityId), ROLES_PAGE_CACHE_TTL_MS);
        const hospitalJ = readCachedJson(rolesPageCacheKey(ROLES_CACHE_HOSPITAL, facilityId), ROLES_PAGE_CACHE_TTL_MS);
        if (rolesJ == null || deptsJ == null || policiesJ == null || staffJ == null || hospitalJ == null) {
            return;
        }
        // Only paint from cache when it provably belongs to this facility; otherwise wait for the fetch.
        const cachedHospitalId = hospitalJ && typeof hospitalJ === 'object'
            && typeof (hospitalJ as Record<string, unknown>).id === 'string'
            ? String((hospitalJ as Record<string, unknown>).id)
            : '';
        if (!facilityId || cachedHospitalId !== facilityId) return;
        let facilityJ: unknown | null = null;
        if (hospitalJ && typeof hospitalJ === 'object') {
            const fid = typeof (hospitalJ as Record<string, unknown>).id === 'string'
                ? (hospitalJ as Record<string, unknown>).id
                : '';
            if (fid) facilityJ = readCachedJson(`/api/proxy/facilities/${fid}`, ROLES_PAGE_CACHE_TTL_MS);
        }
        ingestRolesPagePayloads(
            { roles: true, depts: true, policies: true, staff: true },
            {
                roles: rolesJ,
                departments: deptsJ,
                policies: policiesJ,
                staff: staffJ,
                facility: facilityJ,
            },
        );
        setLoading(false);
    }, [ingestRolesPagePayloads]);

    const fetchData = useCallback(async () => {
        const gen = ++fetchDataGenRef.current;
        // Workstations for the Department dropdown; best effort, the page works without them.
        void (async () => {
            try {
                const res = await fetch(await appendFacilityIdForProxy('/api/proxy/units'), { credentials: 'include' });
                if (res.ok && gen === fetchDataGenRef.current) setWorkUnits(parsePrimaryUnits(await res.json()));
            } catch { /* keep the department list */ }
        })();
        try {
            const facilityId = currentRolesPageFacilityId();
            const [rolesUrl, deptsUrl, hospitalUrl] = await Promise.all([
                appendFacilityIdForProxy(ROLES_CACHE_ROLES),
                appendFacilityIdForProxy(ROLES_CACHE_DEPTS),
                appendFacilityIdForProxy(ROLES_CACHE_HOSPITAL),
            ]);
            const [rolesRes, deptsRes, staffFetch, hospitalRes] = await Promise.all([
                fetch(rolesUrl),
                fetch(deptsUrl),
                fetchAllStaffPayload({ credentials: 'include' }),
                fetch(hospitalUrl),
            ]);

            const staffJson = staffFetch.ok ? staffFetch.data : null;
            // The backend answers 404 for a facility with no roles or departments yet; that is an empty list, not a failure.
            const rolesOk = rolesRes.ok || rolesRes.status === 404;
            const deptsOk = deptsRes.ok || deptsRes.status === 404;
            const [rolesJson, deptsJson, hospitalJson] = await Promise.all([
                rolesRes.ok ? rolesRes.json() : Promise.resolve(rolesOk ? [] : null),
                deptsRes.ok ? deptsRes.json() : Promise.resolve(deptsOk ? [] : null),
                hospitalRes.ok ? hospitalRes.json() : Promise.resolve(null),
            ]);

            let facilityJson: unknown | null = null;
            if (hospitalJson && typeof hospitalJson === 'object') {
                try {
                    const fid = typeof (hospitalJson as Record<string, unknown>).id === 'string'
                        ? (hospitalJson as Record<string, unknown>).id as string
                        : '';
                    if (fid) {
                        const facRes = await fetch(`/api/proxy/facilities/${fid}`);
                        if (facRes.ok) {
                            facilityJson = await facRes.json();
                        }
                    }
                } catch { /* best effort */ }
            }

            const rolesForBackfill = Array.isArray(rolesJson) ? (rolesJson as Role[]) : [];
            const policiesLoaded = await loadAllEscalationPoliciesForRoles<Policy>(rolesForBackfill, {
                init: { credentials: 'include' },
                fetchByRole: async (roleId) => {
                    const res = await fetch(
                        await appendFacilityIdForProxy(`/api/proxy/escalation-policies/by-role/${roleId}`),
                        { credentials: 'include' },
                    );
                    return res.ok ? res.json() : null;
                },
            });
            const policiesForIngest: unknown = policiesLoaded.ok ? policiesLoaded.policies : null;

            // A newer fetchData started (e.g. post-save) — discard this stale result.
            if (gen !== fetchDataGenRef.current) return;

            ingestRolesPagePayloads(
                {
                    roles: rolesOk,
                    depts: deptsOk,
                    policies: policiesLoaded.ok,
                    staff: staffFetch.ok,
                },
                {
                    roles: rolesJson,
                    departments: deptsJson,
                    policies: policiesForIngest,
                    staff: staffJson,
                    facility: facilityJson,
                },
            );

            const cacheFid = facilityId
                || (hospitalJson && typeof hospitalJson === 'object'
                    && typeof (hospitalJson as Record<string, unknown>).id === 'string'
                    ? String((hospitalJson as Record<string, unknown>).id)
                    : '');
            if (rolesOk && rolesJson != null) {
                writeCachedJson(rolesPageCacheKey(ROLES_CACHE_ROLES, cacheFid), rolesJson);
            }
            if (deptsOk && deptsJson != null) {
                writeCachedJson(rolesPageCacheKey(ROLES_CACHE_DEPTS, cacheFid), deptsJson);
            }
            if (policiesLoaded.ok && policiesForIngest != null) {
                writeCachedJson(rolesPageCacheKey(ROLES_CACHE_POLICIES, cacheFid), policiesForIngest);
            }
            if (staffFetch.ok && staffJson != null) {
                writeCachedJson(rolesPageCacheKey(ROLES_CACHE_STAFF, cacheFid), staffJson);
            }
            if (hospitalRes.ok && hospitalJson != null) {
                writeCachedJson(rolesPageCacheKey(ROLES_CACHE_HOSPITAL, cacheFid), hospitalJson);
            }
            if (facilityJson != null && hospitalJson && typeof hospitalJson === 'object') {
                const hid = typeof (hospitalJson as Record<string, unknown>).id === 'string'
                    ? (hospitalJson as Record<string, unknown>).id as string
                    : '';
                if (hid) writeCachedJson(`/api/proxy/facilities/${hid}`, facilityJson);
            }
        } catch {
            if (gen === fetchDataGenRef.current) showToast('Failed to load data', 'error');
        }
        if (gen === fetchDataGenRef.current) setLoading(false);
    }, [ingestRolesPagePayloads]);

    useEffect(() => { fetchData(); }, [fetchData]);

    const filteredRoles = roles.filter(r =>
        (r.name.toLowerCase().includes(search.toLowerCase()) ||
        r.department.toLowerCase().includes(search.toLowerCase()))
        && matchesFilter(r, roleFilter, peopleById)
    );
    const stats = useMemo(() => roleStats(roles, peopleById), [roles, peopleById]);

    const rolesPageCount = Math.max(1, Math.ceil(filteredRoles.length / ROLES_PER_PAGE));
    /** Clamped rather than stored, so deleting or filtering roles can never leave the list on an empty page. */
    const currentRolesPage = Math.min(rolesPage, rolesPageCount);
    const rolesPageStart = (currentRolesPage - 1) * ROLES_PER_PAGE;
    const visibleRoles = filteredRoles.slice(rolesPageStart, rolesPageStart + ROLES_PER_PAGE);

    useEffect(() => { setRolesPage(1); }, [search, roleFilter]);

    const selectedRole = roles.find(r => r.id === selectedId) || null;

    /** Signs a staff member in to the selected role, replacing whoever is signed in. */
    const signInStaff = async (role: Role, userId: string, name: string): Promise<boolean> => {
        setSignInLoading(true);
        try {
            const res = await fetch(`/api/proxy/roles/${role.id}/sign-in-user`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ user_id: userId }),
            });
            if (!res.ok) {
                showToast('Failed to sign in staff', 'error');
                return false;
            }
            const updated = await res.json();
            const [first, ...rest] = name.split(' ');
            setRoles(prev => prev.map(r => r.id === role.id ? {
                ...r,
                signed_in_user: updated.signed_in_user || { id: userId, first_name: first, last_name: rest.join(' ') },
                signed_in_by: updated.signed_in_by || undefined,
                ...(updated.signed_in_at ? { signed_in_at: updated.signed_in_at } : {}),
            } : r));
            showToast(`${name} signed into ${role.name}`);
            return true;
        } catch {
            showToast('Failed to sign in staff', 'error');
            return false;
        } finally {
            setSignInLoading(false);
        }
    };

    useEffect(() => {
        if (!selectedId || !detailPanelRef.current) return;
        detailPanelRef.current.scrollTop = 0;
    }, [selectedId]);

    useEffect(() => {
        if (!selectedId) return;
        // Role list can omit full allowlist; fetch detail for accurate sign-in assignment view.
        fetch(`/api/proxy/roles/${selectedId}`)
            .then(async (res) => {
                if (!res.ok) return null;
                const detail = await res.json();
                return detail && typeof detail === 'object'
                    ? detail as Partial<Role> & { id: string }
                    : null;
            })
            .then((detail) => {
                const flat = unwrapRoleApiPayload(detail);
                if (!flat || typeof flat.id !== 'string' || !flat.id) return;
                const rid = flat.id;
                setRoles(prev => prev.map(r => (r.id === rid
                    ? (() => {
                        const detailRec = flat;
                        const resolvedDept = resolveRoleDepartment(detailRec, departmentIdToName) || (typeof r.department === 'string' ? r.department : '');
                        const fromDetail = readIsTransferRoleFromRaw(detailRec);
                        const isTransferRole = fromDetail !== undefined ? fromDetail : Boolean(r.is_transfer_role);
                        const allow = flat.sign_in_allowed_user_ids;
                        // Role detail payloads can include empty escalation_levels / routing —
                        // never let them overwrite policy-derived ladders.
                        const {
                            escalation_levels: _ignoredLevels,
                            escalation_routing: _ignoredRouting,
                            ...detailWithoutLadder
                        } = flat as Partial<Role> & { id: string };
                        return normalizeRoleForUi({
                            ...r,
                            ...detailWithoutLadder,
                            is_transfer_role: isTransferRole,
                            department: resolvedDept,
                            escalation_levels: r.escalation_levels,
                            escalation_routing: r.escalation_routing,
                            sign_in_allowed_user_ids: Array.isArray(allow) ? allow as string[] : (r.sign_in_allowed_user_ids || []),
                            sign_in_restricted: Boolean(flat.sign_in_restricted) || (Array.isArray(allow) && allow.length > 0),
                        } as Role, departmentIdToName);
                    })()
                    : r)));
            })
            .catch(() => {
                // best effort
            });
    }, [selectedId, departmentIdToName]);

    useEffect(() => {
        if (showAddForm && addStep === 3 && !newRoleMandatory) setAddStep(2);
    }, [showAddForm, addStep, newRoleMandatory]);

    useEffect(() => {
        if (editingRole && editStep === 2 && !editMandatory) setEditStep(1);
    }, [editingRole, editStep, editMandatory]);

    useEffect(() => {
        if (!editingRole || editStep !== 2) return;
        const primary = buildRoleName(editPrefix, editName) || editingRole.name;
        setEditEscLevels(prev => {
            const level1 = prev.find(l => l.level === 1);
            if (level1?.target?.trim() === primary.trim()) return prev;
            return ensurePrimaryEscalationLevel(prev, primary);
        });
    }, [editingRole, editStep, editPrefix, editName]);

    useEffect(() => {
        if (!showAddForm || addStep !== 3 || !newRoleName.trim()) return;
        const primary = buildRoleName('', newRoleName);
        setNewEscLevels(prev => {
            const level1 = prev.find(l => l.level === 1);
            if (level1?.target?.trim() === primary.trim()) return prev;
            return ensurePrimaryEscalationLevel(prev, primary);
        });
    }, [showAddForm, addStep, newRoleName]);

    const resetAddForm = () => {
        setNewRoleName('');
        setNewRoleDesc('');
        setNewRoleDept('');
        setNewRoleMandatory(false);
        setNewRestricted(false);
        setNewRoleExternalMessaging(false);
        setNewRoleIsTransferRole(false);
        setNewAllowedUserIds([]);
        setNewRouting([]);
        setNewEscLevels([]);
        setPendingNewRole(null);
        setAddStep(2);
        setShowAddForm(false);
    };

    const selectTemplate = (template: RoleTemplate) => {
        setSelectedTemplate(template);
        setTemplateDept('');
        setAddStep(1);
    };

    const selectCustomRole = () => {
        setSelectedTemplate(roleTemplates[0]);
        setNewRoleName('');
        setNewRoleDesc('');
        setNewRoleMandatory(false);
        setNewRoleIsTransferRole(false);
        setNewEscLevels([]);
        setAddStep(2);
    };

    const handleCreateFromTemplate = async () => {
        if (!selectedTemplate) return;
        setTemplateCreating(true);
        try {
            const existingNames = new Set(roles.map(r => r.name.toLowerCase()));
            const createdRoles: Role[] = [];
            const skippedNames: string[] = [];

            // 1. Create all roles with Critical priority
            for (const tr of selectedTemplate.roles) {
                if (existingNames.has(tr.name.toLowerCase())) {
                    skippedNames.push(tr.name);
                    continue;
                }
                const res = await fetch('/api/proxy/roles', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        name: tr.name,
                        description: tr.description,
                        ...placeFieldsFor(templateDept),
                        priority: 'critical',
                    }),
                });
                if (res.ok) {
                    const role = await res.json();
                    createdRoles.push({
                        ...normalizeRoleForUi(role as Role, departmentIdToName),
                        escalation_routing: [],
                        escalation_levels: [],
                    });
                }
            }

            // 2. Create escalation policy for the first role and add steps
            if (createdRoles.length > 0) {
                const policyRes = await fetch('/api/proxy/escalation-policies', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        role_id: createdRoles[0].id,
                        initial_timeout_seconds: clampEscalationDelaySeconds(delayToSeconds(selectedTemplate.roles[0]?.delay || '3 min')),
                    }),
                });
                if (policyRes.ok) {
                    const policy = await policyRes.json();
                    // Build steps: for each template role, find the created or existing role ID
                    const stepRows = selectedTemplate.roles
                        .map(tr => {
                            const created = createdRoles.find(r => r.name.toLowerCase() === tr.name.toLowerCase());
                            const existing = roles.find(r => r.name.toLowerCase() === tr.name.toLowerCase());
                            const roleId = created?.id || existing?.id;
                            return roleId ? { target_role_id: roleId, tr } : null;
                        })
                        .filter((row): row is { target_role_id: string; tr: (typeof selectedTemplate.roles)[number] } => Boolean(row));
                    const steps = stepRows.map((row, idx) => ({
                        target_role_id: row.target_role_id,
                        step_order: idx + 1,
                        timeout_seconds: idx < stepRows.length - 1
                            ? clampEscalationDelaySeconds(delayToSeconds(row.tr.delay))
                            : MIN_ESCALATION_DELAY_SEC,
                    }));
                    const bulkResult = await postEscalationStepsBulk(policy.id, steps);
                    if (!bulkResult.ok) {
                        showToast(bulkResult.message, 'error');
                        setTemplateCreating(false);
                        return;
                    }
                }
            }

            setRoles(prev => [...prev, ...createdRoles]);
            if (skippedNames.length > 0 && createdRoles.length > 0) {
                showToast(`${createdRoles.length} created, ${skippedNames.length} skipped (already exist)`, 'info');
            } else if (skippedNames.length > 0 && createdRoles.length === 0) {
                showToast(`All roles already exist — nothing created`, 'info');
            } else {
                showToast(`${createdRoles.length} roles created from "${selectedTemplate.name}"`);
            }
            resetAddForm();
        } catch { showToast('Failed to create roles from template', 'error'); }
        setTemplateCreating(false);
    };

    /**
     * Persist a full ladder for a role.
     * Always deletes any existing policy and creates a fresh one — reusing old
     * policies (delete-steps-then-bulk) fails for some legacy role/policy rows;
     * deleting the role and recreating works, and this mirrors that for policies.
     */
    const persistEscalationForRole = async (
        roleId: string,
        roleName: string,
        ladderLevels: EscalationLevel[],
        rolesForResolve: Role[],
        _options?: { existingPolicyId?: string | null; replaceExistingSteps?: boolean },
    ): Promise<{ ok: true; levels: EscalationLevel[] } | { ok: false; message: string }> => {
        const filledEscalationLevels = getFilledEscalationLevels(ladderLevels);
        if (filledEscalationLevels.length === 0) {
            return { ok: true, levels: ladderLevels };
        }

        const nonCriticalTarget = findNonCriticalEscalationTarget(ladderLevels, rolesForResolve);
        if (nonCriticalTarget) {
            return {
                ok: false,
                message: `"${nonCriticalTarget}" is not Critical. Only Critical roles can be in an escalation ladder.`,
            };
        }

        const { role_id, initial_timeout_seconds, steps } = ladderLevelsToPolicyPayload(
            ladderLevels,
            roleId,
            roleName,
            (targetName) => {
                if (targetName.trim().toLowerCase() === roleName.trim().toLowerCase()) return roleId;
                return resolveEscalationTargetRoleId(targetName, rolesForResolve);
            },
        );
        const extraTargets = additionalEscalationTargets(ladderLevels);
        if (extraTargets.length > 0 && steps.length < extraTargets.length) {
            return {
                ok: false,
                message: 'Could not match an escalation target to a role. Select a role from the dropdown.',
            };
        }

        // Drop any leftover/broken policy for this role, then create clean.
        try {
            const existingPolicyRes = await fetch(`/api/proxy/escalation-policies/by-role/${roleId}`);
            if (existingPolicyRes.ok) {
                const existingPolicy = await existingPolicyRes.json();
                const existingId = policyIdFromApiPayload(existingPolicy) || String(existingPolicy?.id || '').trim();
                if (existingId) {
                    await fetch(`/api/proxy/escalation-policies/${existingId}`, { method: 'DELETE' });
                }
            }
        } catch {
            // best effort — create may still succeed
        }

        const policyRes = await fetch('/api/proxy/escalation-policies', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ role_id, initial_timeout_seconds }),
        });
        const policyText = await policyRes.text();
        const policyParsed = parseFetchJsonBody(policyText);
        let policyId = policyRes.ok ? (policyIdFromApiPayload(policyParsed) || null) : null;

        // If create failed because one still exists, delete again and retry once.
        if (!policyId) {
            try {
                const byRoleRes = await fetch(`/api/proxy/escalation-policies/by-role/${roleId}`);
                if (byRoleRes.ok) {
                    const existingPolicy = await byRoleRes.json();
                    const existingId = policyIdFromApiPayload(existingPolicy) || String(existingPolicy?.id || '').trim();
                    if (existingId) {
                        await fetch(`/api/proxy/escalation-policies/${existingId}`, { method: 'DELETE' });
                    }
                }
                const retryRes = await fetch('/api/proxy/escalation-policies', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ role_id, initial_timeout_seconds }),
                });
                const retryText = await retryRes.text();
                const retryParsed = parseFetchJsonBody(retryText);
                if (retryRes.ok) {
                    policyId = policyIdFromApiPayload(retryParsed) || null;
                }
            } catch {
                // fall through
            }
        }

        if (!policyId) {
            return {
                ok: false,
                message: apiErrorMessage(policyParsed, 'Failed to create escalation policy'),
            };
        }

        const bulkResult = await postEscalationStepsBulk(policyId, steps);
        if (!bulkResult.ok) {
            return { ok: false, message: bulkResult.message };
        }

        const updatedPolicyRes = await fetch(`/api/proxy/escalation-policies/by-role/${roleId}`);
        if (!updatedPolicyRes.ok) {
            // Bulk succeeded but read-back failed — keep what we intended to save.
            return { ok: true, levels: ladderLevels };
        }
        const updatedPolicy = unwrapEscalationPolicyPayload(await updatedPolicyRes.json());
        const savedSteps = (Array.isArray(updatedPolicy?.steps) ? updatedPolicy.steps : []) as EscalationStep[];
        if (steps.length > 0 && savedSteps.length < steps.length) {
            return {
                ok: false,
                message: 'Escalation steps did not persist. Try saving again, or delete and recreate this role.',
            };
        }
        const savedInitialTimeout = typeof updatedPolicy?.initial_timeout_seconds === 'number'
            ? updatedPolicy.initial_timeout_seconds
            : initial_timeout_seconds;
        const roleNameMap = new Map(rolesForResolve.map(r => [r.id, r.name]));
        return {
            ok: true,
            levels: policyToLadderLevels(
                roleId,
                roleName,
                savedInitialTimeout,
                savedSteps,
                roleNameMap,
            ),
        };
    };

    const buildNewRolePayload = () => {
        const fullRoleName = buildRoleName('', newRoleName);
        return {
            fullRoleName,
            body: {
                name: fullRoleName,
                description: newRoleDesc.trim(),
                ...placeFieldsFor(newRoleDept),
                priority: newRoleMandatory ? 'critical' : 'standard',
                mandatory: newRoleMandatory,
                enabled: true,
                sign_in_allowed_user_ids: newRestricted ? newAllowedUserIds : undefined,
                external_messaging: Boolean(newRoleExternalMessaging || newRoleIsTransferRole),
                is_transfer_role: newRoleIsTransferRole,
            },
        };
    };

    const findExistingRoleByName = (name: string): Role | undefined => {
        const trimmed = name.trim();
        if (!trimmed) return undefined;
        const roleNameToIdLower = new Map<string, string>();
        for (const r of roles) {
            if (r.name?.trim()) roleNameToIdLower.set(r.name.trim().toLowerCase(), r.id);
        }
        return roles.find(r => r.name?.trim() && roleNamesConflictForEscalation(trimmed, r.name, roleNameToIdLower));
    };

    const resolveRoleForEscalationSave = (): Role | null => {
        if (pendingNewRole?.id) return pendingNewRole;
        const fullRoleName = buildRoleName('', newRoleName);
        const existing = findExistingRoleByName(fullRoleName);
        return existing?.id ? existing : null;
    };

    const handleCreateRoleForEscalation = async () => {
        if (!newRoleName.trim()) return;
        if (newRestricted && newAllowedUserIds.length === 0) {
            showToast(RESTRICTED_NEEDS_STAFF, 'info');
            return;
        }
        if (!newRoleMandatory) {
            showToast('Escalation is only available for Critical roles. Turn on “This role must always be filled” first.', 'info');
            return;
        }
        const { fullRoleName, body } = buildNewRolePayload();
        const existingRole = findExistingRoleByName(fullRoleName);
        if (existingRole?.id) {
            setPendingNewRole(existingRole);
            setNewEscLevels(prev => ensurePrimaryEscalationLevel(prev, fullRoleName));
            setAddStep(3);
            showToast(`Using existing role "${existingRole.name}". Add escalation levels below.`, 'info');
            return;
        }

        setAddRoleSaving(true);
        try {
            const res = await fetch('/api/proxy/roles', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            const addResponseText = await res.text();
            const addParsed = parseFetchJsonBody(addResponseText);
            if (!res.ok) {
                if (res.status === 409) {
                    try {
                        const listRes = await fetch('/api/proxy/roles');
                        if (listRes.ok) {
                            const listJson = await listRes.json();
                            const listRaw = Array.isArray(listJson)
                                ? listJson
                                : (listJson as { data?: unknown })?.data;
                            const list = Array.isArray(listRaw) ? (listRaw as Role[]) : [];
                            const roleNameToIdLower = new Map(
                                list.filter(r => r?.name?.trim()).map(r => [r.name.trim().toLowerCase(), r.id]),
                            );
                            const match = list.find(
                                r => r?.name?.trim() && roleNamesConflictForEscalation(fullRoleName, r.name, roleNameToIdLower),
                            );
                            if (match?.id) {
                                const existing = normalizeRoleForUi(match, departmentIdToName);
                                setPendingNewRole(existing);
                                setNewEscLevels(prev => ensurePrimaryEscalationLevel(prev, fullRoleName));
                                setAddStep(3);
                                showToast(`"${existing.name}" already exists — add escalation levels below.`, 'info');
                                return;
                            }
                        }
                    } catch {
                        // fall through to generic error
                    }
                }
                const msg = apiErrorMessage(
                    addParsed,
                    res.status === 409 ? 'Role already exists at this facility' : 'Failed to add role',
                );
                showToast(msg, 'error');
                return;
            }
            const createdId = roleIdFromApiPayload(addParsed);
            if (!createdId) {
                showToast('Role was created but the response did not include an id. Refresh and try Save Escalation again.', 'error');
                await fetchData();
                return;
            }
            const flat = unwrapRoleApiPayload(addParsed) || {};
            const role = normalizeRoleForUi({ ...flat, id: createdId } as Role, departmentIdToName);
            const roleWithMeta: Role = {
                ...role,
                id: createdId,
                sign_in_restricted: Boolean(role.sign_in_restricted),
                sign_in_allowed_user_ids: Array.isArray(role.sign_in_allowed_user_ids) ? role.sign_in_allowed_user_ids : [],
                external_messaging: Boolean(role.external_messaging ?? newRoleExternalMessaging),
                is_transfer_role: Boolean(role.is_transfer_role ?? newRoleIsTransferRole),
                escalation_routing: role.escalation_routing || newRouting,
                escalation_levels: [],
            };
            setPendingNewRole(roleWithMeta);
            setRoles(prev => (prev.some(r => r.id === roleWithMeta.id) ? prev : [...prev, roleWithMeta]));
            setNewEscLevels(prev => ensurePrimaryEscalationLevel(prev, fullRoleName));
            setAddStep(3);
            showToast(`"${fullRoleName}" created — add escalation levels below.`, 'info');
        } catch {
            showToast('Failed to add role', 'error');
        } finally {
            setAddRoleSaving(false);
        }
    };

    const handleSaveNewRoleEscalation = async () => {
        const roleForSave = resolveRoleForEscalationSave();
        if (!roleForSave?.id) {
            showToast('Go back one step and click Next: Escalation Settings to create the role first.', 'info');
            return;
        }
        const fullRoleName = buildRoleName('', newRoleName) || roleForSave.name;
        const ladderLevels = clampEscalationLevels(newEscLevels);
        if (escalationLevelMissingTarget(ladderLevels, fullRoleName)) {
            showToast('Select a role for each additional escalation level before saving.', 'info');
            return;
        }

        setAddRoleSaving(true);
        try {
            const rolesForResolve = roles.some(r => r.id === roleForSave.id)
                ? roles
                : [...roles, roleForSave];
            const escalationResult = await persistEscalationForRole(
                roleForSave.id,
                fullRoleName,
                ladderLevels,
                rolesForResolve,
                { replaceExistingSteps: true },
            );
            if (!escalationResult.ok) {
                showToast(escalationResult.message, 'error');
                return;
            }

            setRoles(prev => prev.map(r => (
                r.id === roleForSave.id
                    ? { ...r, escalation_levels: escalationResult.levels }
                    : r
            )));
            showToast(`Escalation saved for "${fullRoleName}"`);
            resetAddForm();
            fetchData();
        } catch {
            showToast('Failed to save escalation', 'error');
        } finally {
            setAddRoleSaving(false);
        }
    };

    /** Create role only (step 2 — skip escalation). */
    const handleAddRoleWithoutEscalation = async () => {
        if (!newRoleName.trim()) return;
        if (newRestricted && newAllowedUserIds.length === 0) {
            showToast(RESTRICTED_NEEDS_STAFF, 'info');
            return;
        }
        const { fullRoleName, body } = buildNewRolePayload();
        const duplicateName = findDuplicateRoleName(fullRoleName, roles);
        if (duplicateName) {
            showToast(
                `"${duplicateName}" already exists. Use a different name, or edit that role to add an escalation ladder.`,
                'error',
            );
            return;
        }

        setAddRoleSaving(true);
        try {
            const res = await fetch('/api/proxy/roles', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            const addResponseText = await res.text();
            const addParsed = parseFetchJsonBody(addResponseText);
            if (!res.ok) {
                showToast(
                    apiErrorMessage(
                        addParsed,
                        res.status === 409 ? 'Role already exists at this facility' : 'Failed to add role',
                    ),
                    'error',
                );
                return;
            }
            const createdId = roleIdFromApiPayload(addParsed);
            const flat = unwrapRoleApiPayload(addParsed) || {};
            const role = normalizeRoleForUi(
                { ...flat, id: createdId || String(flat.id ?? '') } as Role,
                departmentIdToName,
            );
            setRoles(prev => [...prev, {
                ...role,
                id: createdId || role.id,
                sign_in_restricted: Boolean(role.sign_in_restricted),
                sign_in_allowed_user_ids: Array.isArray(role.sign_in_allowed_user_ids) ? role.sign_in_allowed_user_ids : [],
                external_messaging: Boolean(role.external_messaging ?? newRoleExternalMessaging),
                is_transfer_role: Boolean(role.is_transfer_role ?? newRoleIsTransferRole),
                escalation_routing: role.escalation_routing || newRouting,
                escalation_levels: [],
            }]);
            showToast(`"${fullRoleName}" created`);
            resetAddForm();
            fetchData();
        } catch {
            showToast('Failed to add role', 'error');
        } finally {
            setAddRoleSaving(false);
        }
    };

    const handleRemoveRole = async (role: Role) => {
        try {
            const res = await fetch(`/api/proxy/roles/${role.id}`, { method: 'DELETE' });
            if (res.ok) {
                setRoles(prev => prev.filter(r => r.id !== role.id));
                showToast(`"${role.name}" removed`);
                setConfirmDelete(null);
            }
        } catch { showToast('Failed to remove role', 'error'); }
    };

    const handleToggleMandatory = async (role: Role) => {
        const newMandatory = !role.mandatory;
        // Optimistic update
        setRoles(prev => prev.map(r => r.id === role.id ? normalizeRoleForUi({ ...r, mandatory: newMandatory }, departmentIdToName) : r));
        try {
            const res = await fetch(`/api/proxy/roles/${role.id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    priority: newMandatory ? 'critical' : 'standard',
                }),
            });
            if (res.ok) {
                const updated = await res.json();
                setRoles(prev => prev.map(r => r.id === role.id ? normalizeRoleForUi({ ...r, ...updated } as Role, departmentIdToName) : r));
            } else {
                // Rollback on failure
                setRoles(prev => prev.map(r => r.id === role.id ? normalizeRoleForUi({ ...r, mandatory: role.mandatory }, departmentIdToName) : r));
                showToast('Failed to update role', 'error');
            }
        } catch {
            // Rollback on error
            setRoles(prev => prev.map(r => r.id === role.id ? normalizeRoleForUi({ ...r, mandatory: role.mandatory }, departmentIdToName) : r));
            showToast('Failed to update role', 'error');
        }
    };

    const openEditModal = (role: Role) => {
        editTransferRoleTouchedRef.current = false;
        setEditingRole(role);
        setEditStep(1);
        const { prefix, suffix } = splitRoleName(role.name);
        setEditPrefix(prefix);
        setEditName(prefix ? suffix : role.name);
        setEditDesc(role.description || '');
        setEditDept(placeKeyForRole(role));
        setEditMandatory(Boolean(role.mandatory));
        const baseAllowed = Array.isArray(role.sign_in_allowed_user_ids) ? role.sign_in_allowed_user_ids : [];
        setEditRestricted(Boolean(role.sign_in_restricted) || baseAllowed.length > 0);
        setEditAllowedUserIds(baseAllowed);
        const roleRec = role as unknown as Record<string, unknown>;
        setEditIsTransferRole(readIsTransferRoleFromRaw(roleRec) ?? Boolean(role.is_transfer_role));
        setEditRouting((role.escalation_routing || []).map(r => ({ ...r })));
        // Pre-fill level 1 with the role being edited if no levels exist
        const existing = (role.escalation_levels || []).map(l => ({ ...l }));
        setEditEscLevels(ensurePrimaryEscalationLevel(existing, role.name));
        // Pull full role details (includes full allowlist when restricted).
        fetch(`/api/proxy/roles/${role.id}`)
            .then(async (res) => {
                if (!res.ok) return null;
                const detail = await res.json();
                return detail && typeof detail === 'object'
                    ? detail as { sign_in_restricted?: boolean; sign_in_allowed_user_ids?: string[]; is_transfer_role?: boolean }
                    : null;
            })
            .then((detail) => {
                if (!detail) return;
                const flat = unwrapRoleApiPayload(detail);
                if (!flat) return;
                const ids = Array.isArray(flat.sign_in_allowed_user_ids) ? (flat.sign_in_allowed_user_ids as string[]) : [];
                setEditRestricted(Boolean(flat.sign_in_restricted) || ids.length > 0);
                setEditAllowedUserIds(ids);
                const t = readIsTransferRoleFromRaw(flat);
                const detailId = typeof flat.id === 'string' && flat.id ? flat.id : role.id;
                if (!editTransferRoleTouchedRef.current && t !== undefined) {
                    setEditIsTransferRole(t);
                    setRoles(prev => prev.map(r => (r.id === detailId ? { ...r, is_transfer_role: t } : r)));
                }
            })
            .catch(() => {
                // best effort
            });
    };

    const handleSaveEdit = async (withEscalations = true) => {
        if (!editingRole || !editName.trim()) return;
        if (editRestricted && editAllowedUserIds.length === 0) {
            showToast(RESTRICTED_NEEDS_STAFF, 'info');
            return;
        }
        const nextName = buildRoleName(editPrefix, editName);
        const ladderLevels = clampEscalationLevels(editEscLevels);
        const filledEscalationLevels = getFilledEscalationLevels(ladderLevels);
        const editPrimaryName = buildRoleName(editPrefix, editName) || editingRole.name;
        if (withEscalations && escalationLevelMissingTarget(ladderLevels, editPrimaryName)) {
            showToast('Select a role for each additional escalation level before saving.', 'info');
            return;
        }
        setEditSaving(true);
        try {
            const currentName = editingRole.name.trim();
            const nameChanged = nextName.trim() !== currentName;
            const deptChanged = Boolean(editDept) && editDept !== placeKeyForRole(editingRole);

            const roleUpdatePayload: Record<string, unknown> = {
                description: editDesc.trim(),
                priority: editMandatory ? 'critical' : 'standard',
                mandatory: editMandatory,
                sign_in_allowed_user_ids: editRestricted ? editAllowedUserIds : [],
                is_transfer_role: editIsTransferRole,
                // Transfer roles must be external contacts so they appear in Explore.
                ...(editIsTransferRole ? { external_messaging: true } : {}),
            };
            if (nameChanged) roleUpdatePayload.name = nextName;
            // unit_id links a workstation and clears the department; department_id does the reverse.
            if (deptChanged) Object.assign(roleUpdatePayload, placeFieldsFor(editDept));

            // 1. Update the role itself (omit unchanged name — backend 409s on duplicate names)
            const res = await fetch(`/api/proxy/roles/${editingRole.id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(roleUpdatePayload),
            });
            const responseText = await res.text();
            const parsedBody = parseFetchJsonBody(responseText);
            if (!res.ok) {
                showToast(apiErrorMessage(parsedBody, 'Failed to save changes'), 'error');
                setEditSaving(false);
                return;
            }
            const updated = (parsedBody && typeof parsedBody === 'object' ? parsedBody : {}) as Role;
            console.log('[roles-ui][saveEdit] Update response department:', {
                department: updated?.department,
                department_id: updated?.department_id,
                department_name: updated?.department_name,
            });

            // 2. Escalation policy: only Critical roles may have a chain; demoting to Standard removes it.
            let finalLevels = editingRole.escalation_levels || [];
            if (!editMandatory) {
                try {
                    const existingPolicyRes = await fetch(`/api/proxy/escalation-policies/by-role/${editingRole.id}`);
                    if (existingPolicyRes.ok) {
                        const existingPolicy = await existingPolicyRes.json();
                        if (existingPolicy?.id) {
                            await fetch(`/api/proxy/escalation-policies/${existingPolicy.id}`, { method: 'DELETE' });
                        }
                    }
                } catch {
                    // best effort
                }
                finalLevels = [];
            } else if (
                withEscalations
                && filledEscalationLevels.length === 0
                && ladderLevels.length === 0
                && (editingRole.escalation_levels?.length ?? 0) > 0
            ) {
                // User removed all escalation rows — drop existing policy.
                try {
                    const existingPolicyRes = await fetch(`/api/proxy/escalation-policies/by-role/${editingRole.id}`);
                    if (existingPolicyRes.ok) {
                        const existingPolicy = await existingPolicyRes.json();
                        if (existingPolicy?.id) {
                            await fetch(`/api/proxy/escalation-policies/${existingPolicy.id}`, { method: 'DELETE' });
                        }
                    }
                } catch { /* best effort */ }
                finalLevels = [];
            } else if (withEscalations && filledEscalationLevels.length > 0) {
                const editRoleFullName = buildRoleName(editPrefix, editName);
                const rolesForEscalation = applyEscalationRoleOverrides(roles, [
                    {
                        id: editingRole.id,
                        mandatory: editMandatory,
                        priority: editMandatory ? 'Critical' : 'Standard',
                        name: editRoleFullName,
                    },
                ]);
                const escalationResult = await persistEscalationForRole(
                    editingRole.id,
                    editRoleFullName,
                    ladderLevels,
                    rolesForEscalation,
                );
                if (!escalationResult.ok) {
                    showToast(escalationResult.message, 'error');
                    setEditSaving(false);
                    return;
                }
                finalLevels = escalationResult.levels;
            }

            setRoles(prev => prev.map(r => {
                if (r.id !== editingRole.id) return r;
                const updatedRec = (updated && typeof updated === 'object') ? updated as Record<string, unknown> : {};
                const prevDeptStr = typeof r.department === 'string'
                    ? r.department
                    : resolveRoleDepartment({ department: r.department as unknown } as Record<string, unknown>, departmentIdToName);
                const responseDeptName =
                    resolveRoleDepartment(updatedRec, departmentIdToName)
                    || placeNameFor(editDept)
                    || prevDeptStr;
                return {
                    ...normalizeRoleForUi({ ...r, ...updated } as Role, departmentIdToName),
                    department: responseDeptName,
                    sign_in_restricted: updated.sign_in_restricted !== undefined ? Boolean(updated.sign_in_restricted) : editRestricted,
                    sign_in_allowed_user_ids: Array.isArray(updated.sign_in_allowed_user_ids) ? updated.sign_in_allowed_user_ids : (editRestricted ? editAllowedUserIds : []),
                    escalation_routing: updated.escalation_routing || editRouting,
                    escalation_levels: finalLevels,
                    is_transfer_role: typeof (updated as Role).is_transfer_role === 'boolean'
                        ? (updated as Role).is_transfer_role
                        : editIsTransferRole,
                    ...(editIsTransferRole
                        ? { external_messaging: true }
                        : typeof (updated as Role).external_messaging === 'boolean'
                            ? { external_messaging: (updated as Role).external_messaging }
                            : {}),
                };
            }));
            showToast(`"${editName}" updated`);
            setEditingRole(null);
            fetchData();
        } catch { showToast('Failed to save changes', 'error'); }
        setEditSaving(false);
    };

    const criticalRoles = useMemo(() => roles.filter(isCriticalRole), [roles]);

    const roleTargetOptions = useMemo(() => {
        const names = criticalRoles.map(r => r.name).filter(Boolean);
        return names.length > 0 ? Array.from(new Set(names)) : [];
    }, [criticalRoles]);

    const roleNameToIdLowerForEscalation = useMemo(() => {
        const m = new Map<string, string>();
        for (const r of criticalRoles) {
            if (r.name?.trim()) m.set(r.name.trim().toLowerCase(), r.id);
        }
        return m;
    }, [criticalRoles]);

    const editEscalationLevelCount = useMemo(() => {
        if (!editingRole) return 0;
        return countFilledEscalationLevels(editEscLevels);
    }, [editingRole, editEscLevels]);

    const newEscalationLevelCount = useMemo(() => {
        return countFilledEscalationLevels(newEscLevels);
    }, [newEscLevels]);

    // Hydrate Transfer toggle from merged roles[] until the user changes it (list row may omit the flag at open).
    useEffect(() => {
        if (!editingRole || editTransferRoleTouchedRef.current) return;
        const row = roles.find(r => r.id === editingRole.id);
        if (!row) return;
        const tr = readIsTransferRoleFromRaw(row as unknown as Record<string, unknown>);
        if (tr === undefined) return;
        setEditIsTransferRole(prev => (prev === tr ? prev : tr));
    }, [editingRole?.id, roles]);

    // Restricted sign-in is on but no one is allowed: the dialogs hold Save and Next until that's fixed.
    const editNeedsStaff = editRestricted && editAllowedUserIds.length === 0;
    const newNeedsStaff = newRestricted && newAllowedUserIds.length === 0;

    const renderSignInRestriction = (
        restricted: boolean,
        setRestricted: (value: boolean) => void,
        allowedUserIds: string[],
        setAllowedUserIds: (ids: string[]) => void
    ) => (
        <OptionRow
            icon={restricted ? 'lock' : 'lock_open'}
            title="Restricted sign-in"
            text="Only the staff you choose can sign in to this role."
            on={restricted}
            tag={restricted && allowedUserIds.length > 0 ? <span className="sd-count">{allowedUserIds.length}</span> : undefined}
            control={(
                <Switch
                    label="Restricted sign-in"
                    checked={restricted}
                    onChange={next => {
                        setRestricted(next);
                        if (next) ensureStaff();
                        else setAllowedUserIds([]);
                    }}
                />
            )}
        >
            {restricted && (
                <>
                    {staffPeople.length === 0 ? staffMissingNote : (
                        <PeoplePicker
                            label="Staff allowed to hold this role"
                            people={staffPeople}
                            value={allowedUserIds}
                            onChange={setAllowedUserIds}
                            placeholder="Add staff by name or job title…"
                        />
                    )}
                    {allowedUserIds.length === 0
                        ? <div className="rl-opt__need" role="alert"><Icon name="error_outline" size={14} />{RESTRICTED_NEEDS_STAFF}</div>
                        : staffPeople.length === 0 && <div className="rl-opt__none">{allowedUserIds.length} staff allowed. Their names show once the staff list loads.</div>}
                </>
            )}
        </OptionRow>
    );

    const renderEscalationLadder = (
        levels: EscalationLevel[],
        setLevels: (levels: EscalationLevel[]) => void,
        fixedFirstTarget?: string,
    ) => {
        const sorted = [...levels].sort((a, b) => a.level - b.level);
        const primaryName = fixedFirstTarget?.trim() || '';

        const normalizeLevels = (next: EscalationLevel[]): EscalationLevel[] =>
            primaryName ? ensurePrimaryEscalationLevel(next, primaryName) : clampEscalationLevels(next);

        const handleAddLevel = () => {
            if (levels.length >= ESCALATION_LADDER_MAX_LEVELS) return;
            let next: EscalationLevel[];
            if (sorted.length === 0 && primaryName) {
                next = [{ level: 1, target: primaryName, delay: '5 min' }];
            } else {
                const nextLevel = sorted.length > 0 ? sorted[sorted.length - 1].level + 1 : 1;
                next = [...levels, { level: nextLevel, target: '', delay: '5 min' }];
            }
            setLevels(normalizeLevels(next));
        };

        const handleRemoveLevel = (levelNum: number) => {
            if (levelNum === 1 && primaryName) return;
            const filtered = levels.filter(l => l.level !== levelNum);
            setLevels(filtered.length === 0 && !primaryName ? [] : normalizeLevels(filtered));
        };

        const rowHasEscalationTarget = (lvl: EscalationLevel) => {
            if (lvl.level === 1 && primaryName) return true;
            return Boolean(lvl.target?.trim());
        };
        const rolesByName = new Map(roles.map(r => [r.name.toLowerCase(), r]));
        return (
            <div className="rl-ed">
                <Callout icon="info">
                    Step 1 is always this role. Add up to two more <strong>Critical</strong> roles for a message to move on to. The last role in the chain has no timer.
                </Callout>
                <ol className="rl-ladder">
                    {sorted.map((lvl, i) => {
                        const showDelay = ladderRowShowsDelay(sorted, i, (_, idx) => rowHasEscalationTarget(sorted[idx]));
                        const occupiedForRow = [
                            ...(primaryName ? [primaryName] : []),
                            ...levels
                                .filter(l => l.level !== lvl.level && l.target.trim())
                                .map(l => l.target.trim()),
                        ];
                        const fixed = lvl.level === 1 && !!primaryName;
                        // Who is signed in to the chosen role right now, so a vacant step is plain to see.
                        const targetRole = rolesByName.get((fixed ? primaryName : lvl.target).trim().toLowerCase());
                        const holder = targetRole ? holderOf(targetRole, peopleById) : null;
                        return (
                        <li key={ladderLevelReactKey(lvl, i)} className={`rl-step${fixed ? ' is-current' : ''}${targetRole?.enabled && !holder ? ' is-vacant' : ''}`}>
                            <span className="rl-step__rail"><span className="rl-step__num">{lvl.level}</span></span>
                            <div className="rl-step__card">
                                {fixed ? (
                                    <div className="rl-step__top" title="Step 1 is fixed to this role">
                                        <span className="rl-step__name">{primaryName}</span>
                                        <span className="rl-step__here">This role</span>
                                    </div>
                                ) : (
                                    <div className="rl-ed__pick">
                                    <CustomSelect
                                        value={lvl.target}
                                        onChange={v => {
                                            const roleId = resolveEscalationTargetRoleId(v, roles);
                                            const updated = levels.map(l =>
                                                l.level === lvl.level
                                                    ? {
                                                        ...l,
                                                        target: v,
                                                        ...(roleId ? { target_role_id: roleId } : {}),
                                                    }
                                                    : l,
                                            );
                                            setLevels(normalizeLevels(updated));
                                        }}
                                        options={roleTargetOptions.filter(t => (
                                            t === lvl.target
                                            || !escalationTargetsConflict(t, occupiedForRow, roleNameToIdLowerForEscalation)
                                        )).map(t => ({ label: t, value: t }))}
                                        placeholder="Choose a role…"
                                        style={{ flex: 1, minWidth: 0 }}
                                        dropdownMinWidth={380}
                                    />
                                    <button type="button" className="btn btn-ghost btn-xs rl-ed__remove" onClick={() => handleRemoveLevel(lvl.level)} title="Remove step" aria-label={`Remove step ${lvl.level}`}>
                                        <Icon name="close" size={16} />
                                    </button>
                                    </div>
                                )}
                                {targetRole && (
                                    <div className="rl-step__who">
                                        {!targetRole.enabled ? (
                                            <span className="rl-step__none"><Icon name="block" size={13} />Disabled</span>
                                        ) : holder ? (
                                            <>
                                                <PersonAvatar id={holder.id} name={holder.name} photo={holder.photo} size={20} />
                                                <span className="rl-step__person">{holder.name}</span>
                                                {holder.job && <span className="rl-step__job">{holder.job}</span>}
                                            </>
                                        ) : (
                                            <span className="rl-step__vacant"><Icon name="person_off" size={13} />No one signed in</span>
                                        )}
                                    </div>
                                )}
                            </div>
                            {showDelay && (
                                <div className="rl-step__wait">
                                    <Icon name="schedule" size={14} />
                                    <span>No reply in</span>
                                <CustomSelect
                                    value={lvl.delay}
                                    onChange={v => {
                                        const updated = levels.map(l =>
                                            l.level === lvl.level
                                                ? {
                                                    ...l,
                                                    delay: v,
                                                    ...(l.level === 1 && primaryName ? { target: primaryName } : {}),
                                                }
                                                : l
                                        );
                                        setLevels(normalizeLevels(updated));
                                    }}
                                        options={ESCALATION_DELAY_OPTIONS.map(d => ({ label: d, value: d }))}
                                    placeholder="Delay"
                                    style={{ width: 124, minWidth: 124 }}
                                    maxH={200}
                                    allowCustom
                                    customPlaceholder="e.g. 45 sec, 2 min"
                                    dropdownMinWidth={260}
                                />
                                    <span>then</span>
                                </div>
                            )}
                        </li>
                        );
                    })}
                </ol>
                {sorted.length < ESCALATION_LADDER_MAX_LEVELS ? (
                    <button type="button" className="rl-ed__add" onClick={handleAddLevel}>
                        <Icon name="add" size={16} />
                        {sorted.length === 0 ? 'Start the chain' : 'Add escalation step'}
                    </button>
                ) : (
                    <p className="rl-ed__max">A chain has up to {ESCALATION_LADDER_MAX_LEVELS} steps.</p>
                )}
            </div>
        );
    };

    if (loading) {
        const shimmer = {
            background: 'linear-gradient(90deg, var(--surface-2) 25%, var(--border-subtle) 50%, var(--surface-2) 75%)',
            backgroundSize: '400% 100%',
            animation: 'shimmer 1.4s ease infinite',
            borderRadius: 'var(--radius-md)',
        };
        return (
                <div className="app-main" style={{ height: '100vh', maxHeight: '100vh', overflow: 'hidden' }}>
                    <TopBar title="Roles" subtitle="Role Management" />
                    <main style={{ flex: 1, minWidth: 0, minHeight: 0, overflow: 'auto', padding: '24px 28px', background: 'var(--bg-900)' }}>
                        <div className="fade-in card">
                            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 20 }}>
                                <div style={{ ...shimmer, width: 200, height: 16 }} />
                                <div style={{ ...shimmer, width: 100, height: 32 }} />
                            </div>
                            <div style={{ ...shimmer, width: '100%', height: 36, marginBottom: 16 }} />
                            {[1, 2, 3, 4, 5, 6].map(i => <div key={i} style={{ ...shimmer, height: 48, marginBottom: 8, width: '100%' }} />)}
                        </div>
                    </main>
                </div>
        );
    }

    return (
        <>
            {toast && (
                <MacVibrancyToastPortal>
                    <MacVibrancyToast
                        message={toast.message}
                        variant={toast.variant}
                        leading={macToastLeading(toast.variant)}
                        dismissible={false}
                    />
                </MacVibrancyToastPortal>
            )}

            {/* Edit a role */}
            {editingRole && (
                <RoleDialog
                    icon="edit"
                    title="Edit role"
                    subtitle={editingRole.name}
                    step={editStep}
                    onClose={() => setEditingRole(null)}
                    footer={editStep === 1 ? (
                        <>
                            <button className="btn btn-secondary btn-sm" onClick={() => setEditingRole(null)}>Cancel</button>
                            <span className="rl-dialog__spacer" />
                            {editNeedsStaff && <span className="rl-dialog__need"><Icon name="error_outline" size={14} />Choose who can sign in</span>}
                            <button
                                className="btn btn-secondary btn-sm"
                                onClick={() => handleSaveEdit(false)}
                                disabled={editSaving || !editName.trim() || editNeedsStaff}
                            >
                                {editSaving ? 'Saving...' : 'Save changes'}
                            </button>
                            <button
                                className="btn btn-primary btn-sm"
                                onClick={() => {
                                    if (!editMandatory) {
                                        showToast('Escalation is only available for Critical roles. Turn on “This role must always be filled” first.', 'info');
                                        return;
                                    }
                                    const primary = buildRoleName(editPrefix, editName) || editingRole.name;
                                    setEditEscLevels(prev => ensurePrimaryEscalationLevel(prev, primary));
                                    setEditStep(2);
                                }}
                                disabled={!editName.trim() || editNeedsStaff}
                            >
                                Next: Escalation
                                <Icon name="arrow_forward" size={15} />
                            </button>
                        </>
                    ) : (
                        <>
                            <button className="btn btn-secondary btn-sm" onClick={() => setEditStep(1)}>
                                <Icon name="arrow_back" size={15} />
                                Back
                            </button>
                            <span className="rl-dialog__spacer" />
                            <button className="btn btn-primary btn-sm" onClick={() => handleSaveEdit()} disabled={editSaving || !editName.trim()}>
                                <Icon name="check" size={15} />
                                {editSaving ? 'Saving...' : 'Save changes'}
                            </button>
                        </>
                    )}
                >
                    {editStep === 1 && (
                        <>
                            <div className="rl-fields">
                                <div className="rl-field--wide">
                                    <Field label="Role name">
                                        {editPrefix ? (
                                            <div className="rl-name">
                                                <input className="input" value={editPrefix} disabled aria-label="Facility prefix" />
                                                <input
                                                    className="input"
                                                    value={editName}
                                                    onChange={e => setEditName(e.target.value)}
                                                    placeholder="e.g. CEO"
                                                />
                                            </div>
                                        ) : (
                                            <input
                                                className="input"
                                                value={editName}
                                                onChange={e => setEditName(e.target.value)}
                                                placeholder="e.g. Charge Nurse"
                                            />
                                        )}
                                    </Field>
                                </div>
                                <div className="rl-field--wide">
                                    <Field label="Description" aside={`${editDesc.length}/${DESC_LIMIT}`}>
                                        <textarea
                                            className="input"
                                            value={editDesc}
                                            maxLength={DESC_LIMIT}
                                            onChange={e => setEditDesc(e.target.value.slice(0, DESC_LIMIT))}
                                            placeholder="Describe this role..."
                                        />
                                    </Field>
                                </div>
                                <div className="rl-field--wide">
                                    <Field label="Workstation or department">
                                        <CustomSelect
                                            value={editDept}
                                            onChange={v => setEditDept(v)}
                                            options={placeOptions}
                                            placeholder="-- Select Department --"
                                        />
                                    </Field>
                                </div>
                            </div>

                            <OptionList title="Sign-in and rules">
                                {renderSignInRestriction(editRestricted, setEditRestricted, editAllowedUserIds, setEditAllowedUserIds)}
                                <OptionRow
                                    icon="priority_high"
                                    tone="crit"
                                    title="This role must always be filled"
                                    text="Someone must be signed in at all times. Makes the role Critical; escalation chains are only for Critical roles."
                                    on={editMandatory}
                                    tag={<span className={`sd-tag rl-pri rl-pri--${editMandatory ? 'crit' : 'plain'}`}>{editMandatory ? 'Critical' : 'Standard'}</span>}
                                    control={<Switch label="This role must always be filled" checked={editMandatory} onChange={setEditMandatory} />}
                                />
                                <OptionRow
                                    icon="swap_horiz"
                                    tone="info"
                                    title="Transfer role"
                                    text="Used for patient transfers, and shown as an external contact."
                                    on={editIsTransferRole}
                                    control={(
                                        <Switch
                                            label="Transfer role"
                                            checked={editIsTransferRole}
                                            onChange={next => {
                                                editTransferRoleTouchedRef.current = true;
                                                setEditIsTransferRole(next);
                                            }}
                                        />
                                    )}
                                />
                            </OptionList>
                        </>
                    )}

                    {editStep === 2 && renderEscalationLadder(
                        editEscLevels,
                        setEditEscLevels,
                        buildRoleName(editPrefix, editName) || editingRole?.name,
                    )}
                </RoleDialog>
            )}

            {/* Remove a role */}
            {confirmDelete && (
                <RoleDialog
                    icon="delete_outline"
                    tone="danger"
                    width={440}
                    title="Remove role"
                    subtitle={confirmDelete.name}
                    onClose={() => setConfirmDelete(null)}
                    footer={(
                        <>
                            <span className="rl-dialog__spacer" />
                            <button className="btn btn-secondary btn-sm" onClick={() => setConfirmDelete(null)}>Cancel</button>
                            <button className="btn btn-danger btn-sm" onClick={() => handleRemoveRole(confirmDelete)}>
                                <Icon name="delete_outline" size={15} />
                                Remove
                            </button>
                        </>
                    )}
                >
                    <p className="rl-dialog__lead">
                        Remove <strong>{confirmDelete.name}</strong>? This can’t be undone.
                    </p>
                </RoleDialog>
            )}

            {/* Add a role: the details, then its escalation chain */}
            {showAddForm && (
                <RoleDialog
                    icon="badge"
                    title="New role"
                    subtitle={addStep === 3 && pendingNewRole ? `${pendingNewRole.name} is created. Now set its escalation chain.` : 'A single role with its own settings.'}
                    step={addStep === 3 ? 2 : 1}
                    onClose={resetAddForm}
                    footer={addStep === 3 ? (
                        <>
                            <button className="btn btn-secondary btn-sm" onClick={() => setAddStep(2)} disabled={addRoleSaving}>
                                <Icon name="arrow_back" size={15} />
                                Back
                            </button>
                            <span className="rl-dialog__spacer" />
                            <button
                                className="btn btn-primary btn-sm"
                                onClick={() => { void handleSaveNewRoleEscalation(); }}
                                disabled={!newRoleName.trim() || addRoleSaving}
                            >
                                <Icon name="check" size={15} />
                                {addRoleSaving ? 'Saving…' : 'Save escalation'}
                            </button>
                        </>
                    ) : (
                        <>
                            <button className="btn btn-secondary btn-sm" onClick={resetAddForm}>Cancel</button>
                            <span className="rl-dialog__spacer" />
                            {newNeedsStaff && <span className="rl-dialog__need"><Icon name="error_outline" size={14} />Choose who can sign in</span>}
                            <button
                                className="btn btn-secondary btn-sm"
                                onClick={() => { void handleAddRoleWithoutEscalation(); }}
                                disabled={!newRoleName.trim() || addRoleSaving || newNeedsStaff}
                                title="Create the role without an escalation chain"
                            >
                                {addRoleSaving ? 'Creating…' : 'Create without escalation'}
                            </button>
                            <button
                                className="btn btn-primary btn-sm"
                                onClick={() => { void handleCreateRoleForEscalation(); }}
                                disabled={!newRoleName.trim() || addRoleSaving || newNeedsStaff}
                            >
                                {addRoleSaving ? 'Creating…' : 'Next: Escalation'}
                                <Icon name="arrow_forward" size={15} />
                            </button>
                        </>
                    )}
                >
                            {/* Step 0: Template Selection */}
                            {false && addStep === 0 && (
                                <>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 8, marginBottom: 14 }}>
                                        <p style={{ fontSize: 12, color: 'var(--text-muted)' }}>Select a template or create a custom role.</p>
                                        <span className="material-icons-round" title="Templates create multiple linked roles in an escalation chain. The first role is the primary responder — if they don't respond, it escalates to the next role." style={{ fontSize: 15, color: 'var(--text-disabled)', cursor: 'help' }}>info</span>
                                    </div>
                                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 14 }}>
                                        {roleTemplates.map(t => (
                                            <button
                                                key={t.id}
                                                onClick={() => selectTemplate(t)}
                                                style={{
                                                    textAlign: 'left', padding: '12px 14px', borderRadius: 'var(--radius-md)',
                                                    background: 'var(--surface-2)', border: '1px solid var(--border-subtle)',
                                                    cursor: 'pointer', transition: 'all 0.15s',
                                                }}
                                                onMouseEnter={e => { e.currentTarget.style.borderColor = 'var(--helix-primary)'; e.currentTarget.style.background = 'var(--surface-card)'; }}
                                                onMouseLeave={e => { e.currentTarget.style.borderColor = 'var(--border-subtle)'; e.currentTarget.style.background = 'var(--surface-2)'; }}
                                            >
                                                <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-primary)', marginBottom: 4 }}>{t.name}</div>
                                                <div style={{ fontSize: 10.5, color: 'var(--text-muted)', lineHeight: 1.4 }}>
                                                    {t.roles.map(r => r.name).join(' \u2192 ')}
                                                </div>
                                            </button>
                                        ))}
                                        <button
                                            onClick={selectCustomRole}
                                            style={{
                                                textAlign: 'left', padding: '12px 14px', borderRadius: 'var(--radius-md)',
                                                background: 'var(--surface-2)', border: '2px dashed var(--border-default)',
                                                cursor: 'pointer', transition: 'all 0.15s',
                                                display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', gap: 6,
                                            }}
                                            onMouseEnter={e => { e.currentTarget.style.borderColor = 'var(--helix-primary)'; e.currentTarget.style.background = 'var(--surface-card)'; }}
                                            onMouseLeave={e => { e.currentTarget.style.borderColor = 'var(--border-default)'; e.currentTarget.style.background = 'var(--surface-2)'; }}
                                        >
                                            <span className="material-icons-round" style={{ fontSize: 20, color: 'var(--text-muted)' }}>add_circle_outline</span>
                                            <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-primary)' }}>Custom Role</div>
                                            <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>Create a single role manually</div>
                                        </button>
                                    </div>
                                </>
                            )}

                            {/* Step 1: Template Confirmation — shows which roles will be created */}
                            {false && addStep === 1 && selectedTemplate && (() => {
                                const existingNames = new Set(roles.map(r => r.name.toLowerCase()));
                                const newCount = selectedTemplate.roles.filter(tr => !existingNames.has(tr.name.toLowerCase())).length;
                                const allExist = newCount === 0;
                                return (
                                <>
                                    <p style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 8, marginBottom: 16 }}>
                                        {allExist
                                            ? <>All roles in this template <strong style={{ color: 'var(--text-primary)' }}>already exist</strong>.</>
                                            : <>This will create <strong style={{ color: 'var(--text-primary)' }}>{newCount} role{newCount !== 1 ? 's' : ''}</strong>{newCount < selectedTemplate.roles.length ? ` (${selectedTemplate.roles.length - newCount} already exist)` : ''} linked in an escalation chain.</>
                                        }
                                    </p>

                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 0, marginBottom: 18 }}>
                                        {selectedTemplate.roles.map((tr, i) => {
                                            const alreadyExists = existingNames.has(tr.name.toLowerCase());
                                            return (
                                            <div key={i} style={{ display: 'flex', alignItems: 'stretch', gap: 10, opacity: alreadyExists ? 0.5 : 1 }}>
                                                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: 26, flexShrink: 0 }}>
                                                    <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 24, height: 24, borderRadius: '50%', background: alreadyExists ? 'var(--surface-3)' : i === 0 ? 'var(--helix-primary)' : 'var(--surface-3)', color: alreadyExists ? 'var(--text-disabled)' : i === 0 ? '#fff' : 'var(--text-secondary)', fontSize: 10, fontWeight: 700, flexShrink: 0, zIndex: 1 }}>{i + 1}</span>
                                                    {i < selectedTemplate.roles.length - 1 && (
                                                        <div style={{ width: 2, flex: 1, background: 'var(--border-default)', minHeight: 10 }} />
                                                    )}
                                                </div>
                                                <div style={{ flex: 1, padding: '8px 14px', borderRadius: 'var(--radius-md)', background: alreadyExists ? 'transparent' : 'var(--surface-2)', border: `1px solid ${alreadyExists ? 'var(--border-subtle)' : 'var(--border-subtle)'}`, marginTop: i === 0 ? 0 : 4 }}>
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 2 }}>
                                                        <span style={{ fontSize: 13, fontWeight: 600, color: alreadyExists ? 'var(--text-disabled)' : 'var(--text-primary)', textDecoration: alreadyExists ? 'line-through' : 'none' }}>{tr.name}</span>
                                                        {alreadyExists
                                                            ? <span className="badge badge-neutral" style={{ fontSize: 9 }} title="This role already exists and will be part of the escalation chain — it won't be created again.">Already exists</span>
                                                            : <>
                                                                {i === 0 && <span className="badge badge-critical" style={{ fontSize: 9 }}>Primary</span>}
                                                                {i > 0 && i < selectedTemplate.roles.length - 1 && <span className="badge badge-warning" style={{ fontSize: 9 }}>Escalation Level {i}</span>}
                                                                {i === selectedTemplate.roles.length - 1 && i > 0 && <span className="badge badge-info" style={{ fontSize: 9 }}>Final Escalation</span>}
                                                            </>
                                                        }
                                                    </div>
                                                    {!alreadyExists && <div style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.4 }}>{tr.description}</div>}
                                                    {!alreadyExists && i > 0 && i < selectedTemplate.roles.length - 1 && (
                                                        <div style={{ fontSize: 10, color: 'var(--text-disabled)', marginTop: 3 }}>Escalates after +{tr.delay}</div>
                                                    )}
                                                </div>
                                            </div>
                                            );
                                        })}
                                    </div>

                                    <div style={{ marginBottom: 18 }}>
                                        <label className="label">Workstation or department (optional)</label>
                                        <CustomSelect
                                            value={templateDept}
                                            onChange={v => setTemplateDept(v)}
                                            options={placeOptions}
                                            placeholder="-- Select Department --"
                                        />
                                        <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 4 }}>All roles in the chain will be assigned to this department.</div>
                                    </div>

                                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                        <button className="btn btn-secondary btn-sm" onClick={() => { setSelectedTemplate(roleTemplates[0]); setAddStep(0); }}>
                                            <span className="material-icons-round" style={{ fontSize: 14 }}>arrow_back</span>
                                            Back
                                        </button>
                                        <button className="btn btn-primary btn-sm" onClick={handleCreateFromTemplate} disabled={templateCreating || allExist} style={{ opacity: (templateCreating || allExist) ? 0.5 : 1 }}>
                                            <span className="material-icons-round" style={{ fontSize: 14 }}>check</span>
                                            {templateCreating ? 'Creating...' : allExist ? 'All Roles Exist' : `Create ${newCount} Role${newCount !== 1 ? 's' : ''}`}
                                        </button>
                                    </div>
                                </>
                                );
                            })()}

                    {addStep === 2 && (
                        <>
                            <div className="rl-fields">
                                <Field label="Role name">
                                    <input
                                        className="input"
                                        value={newRoleName}
                                        onChange={e => setNewRoleName(e.target.value)}
                                        placeholder="e.g. Charge Nurse"
                                    />
                                </Field>
                                <Field label="Workstation or department">
                                    <CustomSelect
                                        value={newRoleDept}
                                        onChange={v => setNewRoleDept(v)}
                                        options={placeOptions}
                                        placeholder="-- Select --"
                                    />
                                </Field>
                                <div className="rl-field--wide">
                                    <Field label="Description" aside={`${newRoleDesc.length}/${DESC_LIMIT}`}>
                                        <textarea
                                            className="input"
                                            value={newRoleDesc}
                                            maxLength={DESC_LIMIT}
                                            onChange={e => setNewRoleDesc(e.target.value.slice(0, DESC_LIMIT))}
                                            placeholder="Describe this role..."
                                        />
                                    </Field>
                                </div>
                            </div>

                            <OptionList title="Sign-in and rules">
                                {renderSignInRestriction(newRestricted, setNewRestricted, newAllowedUserIds, setNewAllowedUserIds)}
                                <OptionRow
                                    icon="priority_high"
                                    tone="crit"
                                    title="This role must always be filled"
                                    text="Someone must be signed in at all times. Makes the role Critical; escalation chains are only for Critical roles."
                                    on={newRoleMandatory}
                                    tag={<span className={`sd-tag rl-pri rl-pri--${newRoleMandatory ? 'crit' : 'plain'}`}>{newRoleMandatory ? 'Critical' : 'Standard'}</span>}
                                    control={<Switch label="This role must always be filled" checked={newRoleMandatory} onChange={setNewRoleMandatory} />}
                                />
                                <OptionRow
                                    icon="forum"
                                    tone="info"
                                    title="External communication"
                                    text={newRoleIsTransferRole
                                        ? 'On for transfer roles, so the contact appears in Explore.'
                                        : 'Other facilities can message this role, when your facility has external communication on.'}
                                    on={newRoleExternalMessaging || newRoleIsTransferRole}
                                    control={(
                                        <Switch
                                            label="External communication"
                                            checked={newRoleExternalMessaging || newRoleIsTransferRole}
                                            disabled={newRoleIsTransferRole}
                                            onChange={setNewRoleExternalMessaging}
                                        />
                                    )}
                                />
                                <OptionRow
                                    icon="swap_horiz"
                                    tone="info"
                                    title="Transfer role"
                                    text="Used for patient transfers, and shown as an external contact."
                                    on={newRoleIsTransferRole}
                                    control={(
                                        <Switch
                                            label="Transfer role"
                                            checked={newRoleIsTransferRole}
                                            onChange={next => {
                                                setNewRoleIsTransferRole(next);
                                                if (next) setNewRoleExternalMessaging(true);
                                            }}
                                        />
                                    )}
                                />
                            </OptionList>
                        </>
                    )}

                    {addStep === 3 && renderEscalationLadder(newEscLevels, setNewEscLevels, buildRoleName('', newRoleName))}
                </RoleDialog>
            )}

            <div className="app-main" style={{ height: '100vh', maxHeight: '100vh', overflow: 'hidden' }}>
                <TopBar
                    title="Roles"
                    subtitle="Role Management"
                    search={{ placeholder: 'Search roles...', value: search, onChange: setSearch }}
                    actions={
                        <button className="btn btn-primary btn-sm" onClick={() => { ensureStaff(); setShowAddForm(true); setAddStep(2); setNewEscLevels([]); }}>
                            <span className="material-icons-round" style={{ fontSize: 14 }}>add</span>
                            Add Role
                        </button>
                    }
                />

                <main className="rl-main">

                    {/* How many roles are covered, and the ones that need attention; each tile filters the list. */}
                    <div className="rl-top">
                        <RolesSummary stats={stats} filter={roleFilter} onFilter={setRoleFilter} />
                    </div>

                    <div className={`rl-cols${selectedRole ? '' : ' rl-cols--solo'}`}>
                        {/* Roles — scrolls independently of the detail panel */}
                        <RolesList
                            roles={visibleRoles}
                            shownFrom={rolesPageStart}
                            matching={filteredRoles.length}
                            total={roles.length}
                            selectedId={selectedId}
                            people={peopleById}
                            chainCount={role => (chainsByRole.get(role.name.toLowerCase()) || []).length}
                            filter={roleFilter}
                            counts={{ vacant: stats.vacant.length, noPolicy: stats.noPolicy.length }}
                            searching={search.trim() !== ''}
                            onFilter={setRoleFilter}
                            onSelect={role => { ensureStaff(); setSelectedId(role.id); setShowOtherChains(false); }}
                            onEdit={role => { ensureStaff(); openEditModal(role); }}
                            onDelete={setConfirmDelete}
                            onShowChains={role => { setSelectedId(role.id); setShowOtherChains(true); }}
                            page={currentRolesPage}
                            pageCount={rolesPageCount}
                            onPage={setRolesPage}
                        />

                        {/* Detail panel — scrolls independently of the roles list */}
                        {selectedRole && (
                            <div ref={detailPanelRef} className="rl-side">
                                <RoleDetail
                                    key={selectedRole.id}
                                    role={selectedRole}
                                    roles={roles}
                                    people={staffPeople}
                                    peopleById={peopleById}
                                    externalEnabled={facilityExternalEnabled}
                                    signingIn={signInLoading}
                                    showOtherChains={showOtherChains}
                                    onSignIn={(userId, name) => signInStaff(selectedRole, userId, name)}
                                    onEdit={() => { ensureStaff(); openEditModal(selectedRole); }}
                                    peopleNote={staffPeople.length === 0 ? staffMissingNote : undefined}
                                    onDelete={() => setConfirmDelete(selectedRole)}
                                    onSelectRole={id => { setSelectedId(id); setShowOtherChains(false); }}
                                    onToggleOtherChains={() => setShowOtherChains(prev => !prev)}
                                    onClose={() => { setSelectedId(null); setShowOtherChains(false); }}
                                />
                            </div>
                        )}
                    </div>
                </main>
            </div>
        </>
    );
}
