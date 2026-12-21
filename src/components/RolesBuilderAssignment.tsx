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

type StaffOption = {
    id: string;
    label: string;
};

function staffNameOnly(label: string): string {
    return label.replace(/\s*\([^)]*\)\s*$/, '').trim();
}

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

function extractStaffOptions(raw: unknown): StaffOption[] {
    let list: unknown = Array.isArray(raw)
        ? raw
        : (raw && typeof raw === 'object'
            ? ((raw as {
                items?: unknown;
                data?: unknown;
                staff?: unknown;
                results?: unknown;
                users?: unknown;
                rows?: unknown;
                records?: unknown;
            }).items
                || (raw as {
                    items?: unknown;
                    data?: unknown;
                    staff?: unknown;
                    results?: unknown;
                    users?: unknown;
                    rows?: unknown;
                    records?: unknown;
                }).data
                || (raw as {
                    items?: unknown;
                    data?: unknown;
                    staff?: unknown;
                    results?: unknown;
                    users?: unknown;
                    rows?: unknown;
                    records?: unknown;
                }).staff
                || (raw as {
                    items?: unknown;
                    data?: unknown;
                    staff?: unknown;
                    results?: unknown;
                    users?: unknown;
                    rows?: unknown;
                    records?: unknown;
                }).results
                || (raw as {
                    items?: unknown;
                    data?: unknown;
                    staff?: unknown;
                    results?: unknown;
                    users?: unknown;
                    rows?: unknown;
                    records?: unknown;
                }).users
                || (raw as {
                    items?: unknown;
                    data?: unknown;
                    staff?: unknown;
                    results?: unknown;
                    users?: unknown;
                    rows?: unknown;
                    records?: unknown;
                }).rows
                || (raw as {
                    items?: unknown;
                    data?: unknown;
                    staff?: unknown;
                    results?: unknown;
                    users?: unknown;
                    rows?: unknown;
                    records?: unknown;
                }).records)
            : []);
    if ((!Array.isArray(list) || list.length === 0) && raw && typeof raw === 'object' && !Array.isArray(raw)) {
        const firstArray = Object.values(raw as Record<string, unknown>).find(v => Array.isArray(v));
        if (firstArray) list = firstArray;
    }
    if (!Array.isArray(list)) return [];
    const rows = list
        .map((item): StaffOption | null => {
            if (!item || typeof item !== 'object') return null;
            const r = item as Record<string, unknown>;
            const id = String(r.id || r.staff_id || '').trim();
            if (!id) return null;
            const first = String(r.first_name || '').trim();
            const last = String(r.last_name || '').trim();
            const full = String(r.name || `${first} ${last}`.trim()).trim();
            const email = String(r.email || '').trim();
            const label = full || email || id;
            return { id, label: email ? `${label} (${email})` : label };
        })
        .filter((s): s is StaffOption => Boolean(s));
    const seen = new Set<string>();
    return rows.filter(s => {
        if (seen.has(s.id)) return false;
        seen.add(s.id);
        return true;
    });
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
    const [staffOptions, setStaffOptions] = useState<StaffOption[]>([]);
    const [facilityExternalEnabled, setFacilityExternalEnabled] = useState(true);

    // Expanded chain indicator in table
    const [expandedChainRoleId, setExpandedChainRoleId] = useState<string | null>(null);
    // Expanded "other chains" in detail panel
    const [showOtherChains, setShowOtherChains] = useState(false);
    // Sign-in staff state
    const [showSignIn, setShowSignIn] = useState(false);
    const [signInUserId, setSignInUserId] = useState<string | null>(null);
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
                setStaffOptions(extractStaffOptions(parsed.staff));
            } else if (!ok.staff) {
                setStaffOptions([]);
            }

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
        r.name.toLowerCase().includes(search.toLowerCase()) ||
        r.department.toLowerCase().includes(search.toLowerCase())
    );

    const rolesPageCount = Math.max(1, Math.ceil(filteredRoles.length / ROLES_PER_PAGE));
    /** Clamped rather than stored, so deleting or filtering roles can never leave the list on an empty page. */
    const currentRolesPage = Math.min(rolesPage, rolesPageCount);
    const rolesPageStart = (currentRolesPage - 1) * ROLES_PER_PAGE;
    const visibleRoles = filteredRoles.slice(rolesPageStart, rolesPageStart + ROLES_PER_PAGE);

    useEffect(() => { setRolesPage(1); }, [search]);

    const selectedRole = roles.find(r => r.id === selectedId) || null;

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

    const renderSignInRestriction = (
        restricted: boolean,
        setRestricted: (value: boolean) => void,
        allowedUserIds: string[],
        setAllowedUserIds: (ids: string[]) => void
    ) => {
        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 14 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 14px', borderRadius: 'var(--radius-md)', background: 'var(--surface-2)', border: '1px solid var(--border-subtle)' }}>
                    <div>
                        <div style={{ fontSize: 13, fontWeight: 600 }}>Restricted Sign-in</div>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 1 }}>
                            If enabled, only selected staff can sign into this facility role.
                        </div>
                    </div>
                    <label className="toggle">
                        <input
                            type="checkbox"
                            checked={restricted}
                            onChange={() => {
                                const next = !restricted;
                                setRestricted(next);
                                if (!next) setAllowedUserIds([]);
                            }}
                        />
                        <span className="toggle-slider" />
                    </label>
                </div>

                {restricted && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '10px 12px', borderRadius: 'var(--radius-md)', background: 'rgba(59,130,246,0.04)', border: '1px solid rgba(59,130,246,0.15)' }}>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                            Select staff members allowed to hold this role.
                        </div>
                        <CustomSelect
                            value=""
                            onChange={(v) => {
                                if (!v) return;
                                if (!allowedUserIds.includes(v)) {
                                    setAllowedUserIds([...allowedUserIds, v]);
                                }
                            }}
                            options={staffOptions
                                .filter(s => !allowedUserIds.includes(s.id))
                                .map(s => ({ label: s.label, value: s.id }))}
                            placeholder={staffOptions.length > 0 ? '-- Add staff to allowlist --' : '-- No staff available --'}
                        />
                        {allowedUserIds.length > 0 ? (
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                                {allowedUserIds.map(uid => {
                                    const staff = staffOptions.find(s => s.id === uid);
                                    return (
                                        <span key={uid} className="badge badge-info" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, paddingRight: 4 }}>
                                            {staff?.label || uid}
                                            <button
                                                type="button"
                                                onClick={() => setAllowedUserIds(allowedUserIds.filter(id => id !== uid))}
                                                style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: 'inherit', display: 'inline-flex', alignItems: 'center', padding: 0 }}
                                                title="Remove"
                                            >
                                                <span className="material-icons-round" style={{ fontSize: 12 }}>close</span>
                                            </button>
                                        </span>
                                    );
                                })}
                            </div>
                        ) : (
                            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                                No staff selected yet.
                            </div>
                        )}
                    </div>
                )}
            </div>
        );
    };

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
        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 16 }}>
                <div style={{ marginBottom: 2 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 2 }}>Escalation Ladder</div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        Level 1 is always this role (cannot be changed). Use <strong style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>Add escalation level</strong> for up to two more <strong style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>Critical</strong> targets. The <strong style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>last role</strong> in the chain has no timer — only roles above it do.
                    </div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
                    {sorted.map((lvl, i) => {
                        const showDelay = ladderRowShowsDelay(sorted, i, (_, idx) => rowHasEscalationTarget(sorted[idx]));
                        const occupiedForRow = [
                            ...(primaryName ? [primaryName] : []),
                            ...levels
                                .filter(l => l.level !== lvl.level && l.target.trim())
                                .map(l => l.target.trim()),
                        ];
                        return (
                        <div key={ladderLevelReactKey(lvl, i)} style={{ display: 'flex', alignItems: 'stretch', gap: 10 }}>
                            {/* Level number + connector line */}
                            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: 28, flexShrink: 0 }}>
                                <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 26, height: 26, borderRadius: '50%', background: 'var(--helix-primary)', color: '#fff', fontSize: 11, fontWeight: 700, flexShrink: 0, zIndex: 1 }}>{lvl.level}</span>
                                {i < sorted.length - 1 && (
                                    <div style={{ width: 2, flex: 1, background: 'var(--border-default)', minHeight: 12 }} />
                                )}
                            </div>
                            {/* Row content */}
                            <div style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', marginBottom: i < sorted.length - 1 ? 0 : 0, borderRadius: 'var(--radius-md)', background: 'var(--surface-2)', border: '1px solid var(--border-subtle)', marginTop: i === 0 ? 0 : 4 }}>
                                {lvl.level === 1 && primaryName ? (
                                    <div
                                        style={{
                                            flex: 1,
                                            height: 36,
                                            padding: '0 10px',
                                            display: 'flex',
                                            alignItems: 'center',
                                            border: '1px solid var(--border-default)',
                                            borderRadius: 'var(--radius-md)',
                                            background: 'var(--surface-3)',
                                            color: 'var(--text-secondary)',
                                            fontSize: 13,
                                            fontWeight: 600,
                                        }}
                                        title="Level 1 is fixed to this role"
                                    >
                                        {primaryName}
                                    </div>
                                ) : (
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
                                        placeholder="-- Select Role --"
                                        style={{ flex: 1, minWidth: 200 }}
                                        dropdownMinWidth={380}
                                    />
                                )}
                                {!showDelay ? (
                                    <span style={{ fontSize: 10, color: 'var(--text-muted)', width: 100, flexShrink: 0, textAlign: 'center' }} title="Final role — no timer">—</span>
                                ) : (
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
                                    style={{ width: 112, minWidth: 112 }}
                                    maxH={200}
                                    allowCustom
                                    customPlaceholder="e.g. 45 sec, 2 min"
                                    dropdownMinWidth={260}
                                />
                                )}
                                {!(lvl.level === 1 && primaryName) && (
                                    <button
                                        type="button"
                                        onClick={() => handleRemoveLevel(lvl.level)}
                                        style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 2, display: 'inline-flex', alignItems: 'center', color: 'var(--text-muted)', borderRadius: 'var(--radius-sm)', transition: 'color 0.15s' }}
                                        title="Remove level"
                                        onMouseEnter={e => (e.currentTarget.style.color = 'var(--danger)')}
                                        onMouseLeave={e => (e.currentTarget.style.color = 'var(--text-muted)')}
                                    >
                                        <span className="material-icons-round" style={{ fontSize: 15 }}>close</span>
                                    </button>
                                )}
                            </div>
                        </div>
                        );
                    })}
                </div>
                {sorted.length < ESCALATION_LADDER_MAX_LEVELS && (
                    <button
                        type="button"
                        className="btn btn-secondary btn-xs"
                        onClick={handleAddLevel}
                        style={{ alignSelf: 'flex-start', marginTop: 4 }}
                    >
                        <span className="material-icons-round" style={{ fontSize: 13 }}>add</span>
                        Add escalation level
                    </button>
                )}
            </div>
        );
    };

    // --- Step indicators ---
    const renderStepIndicator = (currentStep: number, isCritical: boolean) => {

        return (
            <div style={{ display: 'flex', alignItems: 'center', gap: 0, marginBottom: 20 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{
                        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                        width: 26, height: 26, borderRadius: '50%', fontSize: 12, fontWeight: 700,
                        background: currentStep >= 1 ? 'var(--helix-primary)' : 'var(--surface-2)',
                        color: currentStep >= 1 ? '#fff' : 'var(--text-muted)',
                        border: `2px solid ${currentStep >= 1 ? 'var(--helix-primary)' : 'var(--border-default)'}`,
                    }}>1</span>
                    <span style={{ fontSize: 12, fontWeight: currentStep === 1 ? 700 : 500, color: currentStep === 1 ? 'var(--text-primary)' : 'var(--text-muted)' }}>Basic Info</span>
                </div>
                <div style={{ flex: '0 0 40px', height: 2, background: currentStep >= 2 ? 'var(--helix-primary)' : 'var(--border-subtle)', margin: '0 8px', borderRadius: 1 }} />
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{
                        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                        width: 26, height: 26, borderRadius: '50%', fontSize: 12, fontWeight: 700,
                        background: currentStep >= 2 ? 'var(--helix-primary)' : 'var(--surface-2)',
                        color: currentStep >= 2 ? '#fff' : 'var(--text-muted)',
                        border: `2px solid ${currentStep >= 2 ? 'var(--helix-primary)' : 'var(--border-default)'}`,
                    }}>2</span>
                    <span style={{ fontSize: 12, fontWeight: currentStep === 2 ? 700 : 500, color: currentStep === 2 ? 'var(--text-primary)' : 'var(--text-muted)' }}>Escalation Settings</span>
                </div>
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

            {/* Edit Modal */}
            {editingRole && (
                <div style={{ position: 'fixed', inset: 0, zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.4)' }}>
                    <div className="fade-in card" style={{ width: 540, maxHeight: '85vh', overflow: 'auto', padding: '28px 28px 24px', boxShadow: '0 8px 32px rgba(0,0,0,0.18)' }} onClick={e => e.stopPropagation()}>
                        <h3 style={{ fontSize: 16, marginBottom: 16 }}>Edit Role</h3>

                        {renderStepIndicator(editStep, editMandatory)}

                        {editStep === 1 && (
                            <>
                                <div style={{ marginBottom: 14 }}>
                                    <label className="label">Role Name</label>
                                    {editPrefix ? (
                                        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 0.45fr) minmax(0, 1fr)', gap: 8 }}>
                                            <input
                                                className="input"
                                                value={editPrefix}
                                                disabled
                                                style={{ fontSize: 13, backgroundColor: 'var(--surface-2)', cursor: 'not-allowed' }}
                                            />
                                            <input
                                                className="input"
                                                value={editName}
                                                onChange={e => setEditName(e.target.value)}
                                                placeholder="e.g. CEO"
                                                style={{ fontSize: 13 }}
                                            />
                                        </div>
                                    ) : (
                                        <input
                                            className="input"
                                            value={editName}
                                            onChange={e => setEditName(e.target.value)}
                                            placeholder="e.g. Charge Nurse"
                                            style={{ fontSize: 13 }}
                                        />
                                    )}
                                </div>

                                <div style={{ marginBottom: 14 }}>
                                    <label className="label">Description</label>
                                    <textarea
                                        className="input"
                                        value={editDesc}
                                        maxLength={DESC_LIMIT}
                                        onChange={e => setEditDesc(e.target.value.slice(0, DESC_LIMIT))}
                                        style={{ fontSize: 13, minHeight: 60, resize: 'vertical' }}
                                        placeholder="Describe this role..."
                                    />
                                    <div style={{ marginTop: 6, fontSize: 10.5, color: 'var(--text-muted)', textAlign: 'right' }}>
                                        {editDesc.length}/{DESC_LIMIT}
                                    </div>
                                </div>

                                <div style={{ marginBottom: 14 }}>
                                    <label className="label">Workstation or department</label>
                                    <CustomSelect
                                        value={editDept}
                                        onChange={v => setEditDept(v)}
                                        options={placeOptions}
                                        placeholder="-- Select Department --"
                                    />
                                </div>

                                {renderSignInRestriction(editRestricted, setEditRestricted, editAllowedUserIds, setEditAllowedUserIds)}

                                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 20 }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', borderRadius: 'var(--radius-md)', background: editMandatory ? 'rgba(239,68,68,0.06)' : 'var(--surface-2)', border: `1px solid ${editMandatory ? 'rgba(239,68,68,0.25)' : 'var(--border-subtle)'}`, transition: 'all 0.2s' }}>
                                        <input type="checkbox" className="checkbox" checked={editMandatory} onChange={() => setEditMandatory(!editMandatory)} />
                                        <div style={{ flex: 1 }}>
                                            <div style={{ fontSize: 13, fontWeight: 600 }}>This role must always be filled</div>
                                            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 1 }}>Require at least one person assigned and signed in at all times. Escalation chains are only available for Critical roles.</div>
                                        </div>
                                        <span className={`badge ${editMandatory ? 'badge-critical' : 'badge-neutral'}`} style={{ fontSize: 10, flexShrink: 0 }}>
                                            {editMandatory ? 'Critical' : 'Standard'}
                                        </span>
                                    </div>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 14px', borderRadius: 'var(--radius-md)', background: 'var(--surface-2)', border: '1px solid var(--border-subtle)' }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, minWidth: 0 }}>
                                            <span className="material-icons-round" style={{ fontSize: 18, color: editIsTransferRole ? '#7c3aed' : 'var(--text-muted)', flexShrink: 0 }}>swap_horiz</span>
                                            <div style={{ minWidth: 0 }}>
                                                <div style={{ fontSize: 13, fontWeight: 600 }}>Transfer role</div>
                                                <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 1 }}>
                                                    Marks this role for patient transfer workflows and enables it as an external contact.
                                                </div>
                                            </div>
                                        </div>
                                        <label className="toggle">
                                            <input
                                                type="checkbox"
                                                checked={editIsTransferRole}
                                                onChange={() => {
                                                    editTransferRoleTouchedRef.current = true;
                                                    setEditIsTransferRole(!editIsTransferRole);
                                                }}
                                            />
                                            <span className="toggle-slider" />
                                        </label>
                                    </div>
                                </div>

                                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                                    <button className="btn btn-secondary btn-sm" onClick={() => setEditingRole(null)}>Cancel</button>
                                        <>
                                            <button
                                                className="btn btn-secondary btn-sm"
                                                onClick={() => handleSaveEdit(false)}
                                                disabled={editSaving || !editName.trim()}
                                            >
                                                {editSaving ? 'Saving...' : 'Save Changes'}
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
                                            disabled={!editName.trim()}
                                        >
                                                Next: Escalation Settings
                                                <span className="material-icons-round" style={{ fontSize: 14 }}>arrow_forward</span>
                                            </button>
                                        </>
                                </div>
                            </>
                        )}

                        {editStep === 2 && (
                            <>
                                {renderEscalationLadder(
                                    editEscLevels,
                                    setEditEscLevels,
                                    buildRoleName(editPrefix, editName) || editingRole?.name,
                                )}

                                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginTop: 20 }}>
                                    <button className="btn btn-secondary btn-sm" onClick={() => setEditStep(1)}>
                                        <span className="material-icons-round" style={{ fontSize: 14 }}>arrow_back</span>
                                        Back
                                    </button>
                                    <button className="btn btn-primary btn-sm" onClick={() => handleSaveEdit()} disabled={editSaving || !editName.trim()} style={{ opacity: editSaving ? 0.7 : 1 }}>
                                        {editSaving ? 'Saving...' : 'Save Changes'}
                                    </button>
                                </div>
                            </>
                        )}
                    </div>
                </div>
            )}

            {/* Confirm Delete Modal */}
            {confirmDelete && (
                <div style={{ position: 'fixed', inset: 0, zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.4)' }} onClick={() => setConfirmDelete(null)}>
                    <div className="fade-in card" style={{ width: 400, padding: '24px 28px', boxShadow: '0 8px 32px rgba(0,0,0,0.18)' }} onClick={e => e.stopPropagation()}>
                        <h3 style={{ fontSize: 16, marginBottom: 8 }}>Remove Role</h3>
                        <p style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 20, lineHeight: 1.5 }}>
                            Are you sure you want to remove <strong style={{ color: 'var(--text-primary)' }}>{confirmDelete.name}</strong>? This action cannot be undone.
                        </p>
                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                            <button className="btn btn-secondary btn-sm" onClick={() => setConfirmDelete(null)}>Cancel</button>
                            <button className="btn btn-danger btn-sm" onClick={() => handleRemoveRole(confirmDelete)}>Remove</button>
                        </div>
                    </div>
                </div>
            )}

            <div className="app-main" style={{ height: '100vh', maxHeight: '100vh', overflow: 'hidden' }}>
                <TopBar
                    title="Roles"
                    subtitle="Role Management"
                    search={{ placeholder: 'Search roles...', value: search, onChange: setSearch }}
                    actions={
                        <button className="btn btn-primary btn-sm" onClick={() => { if (showAddForm) resetAddForm(); else { setShowAddForm(true); setAddStep(2); setNewEscLevels([]); } }}>
                            <span className="material-icons-round" style={{ fontSize: 14 }}>{showAddForm ? 'close' : 'add'}</span>
                            {showAddForm ? 'Cancel' : 'Add Role'}
                        </button>
                    }
                />

                <main
                    style={{
                        flex: 1,
                        minWidth: 0,
                        minHeight: 0,
                        overflow: 'hidden',
                        display: 'flex',
                        flexDirection: 'column',
                        padding: '24px 28px',
                        background: 'var(--bg-900)',
                    }}
                >

                    {/* Add Role Multi-Step Form */}
                    {showAddForm && (
                        <div className="fade-in card" style={{ marginBottom: 18, padding: '22px 24px', flexShrink: 0, maxHeight: '45vh', overflowY: 'auto' }}>
                            <h4 style={{ fontSize: 15, fontWeight: 700, marginBottom: 4 }}>Create New Role</h4>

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

                            {/* Step 2: Custom Role — Basic Info */}
                            {addStep === 2 && (
                                <>
                                    <p style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 8, marginBottom: 16 }}>Create a single custom role with its own settings.</p>

                                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14, marginBottom: 14 }}>
                                        <div>
                                            <label className="label">Role Name</label>
                                            <input
                                                className="input"
                                                value={newRoleName}
                                                onChange={e => setNewRoleName(e.target.value)}
                                                style={{ fontSize: 13 }}
                                            />
                                        </div>
                                        <div>
                                            <label className="label">Workstation or department</label>
                                            <CustomSelect
                                                value={newRoleDept}
                                                onChange={v => setNewRoleDept(v)}
                                                options={placeOptions}
                                                placeholder="-- Select --"
                                            />
                                        </div>
                                    </div>

                                    <div style={{ marginBottom: 14 }}>
                                        <label className="label">Description</label>
                                        <textarea
                                            className="input"
                                            value={newRoleDesc}
                                            maxLength={DESC_LIMIT}
                                            onChange={e => setNewRoleDesc(e.target.value.slice(0, DESC_LIMIT))}
                                            style={{ fontSize: 13, minHeight: 60, resize: 'vertical' }}
                                            placeholder="Describe this role..."
                                        />
                                        <div style={{ marginTop: 6, fontSize: 10.5, color: 'var(--text-muted)', textAlign: 'right' }}>
                                            {newRoleDesc.length}/{DESC_LIMIT}
                                        </div>
                                    </div>

                                    {renderSignInRestriction(newRestricted, setNewRestricted, newAllowedUserIds, setNewAllowedUserIds)}

                                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', borderRadius: 'var(--radius-md)', background: newRoleExternalMessaging || newRoleIsTransferRole ? 'rgba(14,165,233,0.06)' : 'var(--surface-2)', border: `1px solid ${newRoleExternalMessaging || newRoleIsTransferRole ? 'rgba(14,165,233,0.22)' : 'var(--border-subtle)'}`, marginBottom: 14, transition: 'all 0.2s' }}>
                                        <input
                                            type="checkbox"
                                            className="checkbox"
                                            checked={newRoleExternalMessaging || newRoleIsTransferRole}
                                            disabled={newRoleIsTransferRole}
                                            onChange={() => {
                                                if (newRoleIsTransferRole) {
                                                    showToast('Transfer roles stay external contacts. Turn off Transfer role to disable external communication.', 'info');
                                                    return;
                                                }
                                                setNewRoleExternalMessaging(!newRoleExternalMessaging);
                                            }}
                                        />
                                        <span className="material-icons-round" style={{ fontSize: 18, color: newRoleExternalMessaging || newRoleIsTransferRole ? '#0ea5e9' : 'var(--text-muted)', flexShrink: 0 }}>forum</span>
                                        <div style={{ flex: 1 }}>
                                            <div style={{ fontSize: 13, fontWeight: 600 }}>External communication</div>
                                            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 1 }}>
                                                {newRoleIsTransferRole
                                                    ? 'Required for transfer roles so the contact appears in Explore.'
                                                    : 'Allow cross-facility messaging for this role when your facility has external communication enabled.'}
                                            </div>
                                        </div>
                                        <span className={`badge ${newRoleExternalMessaging || newRoleIsTransferRole ? 'badge-info' : 'badge-neutral'}`} style={{ fontSize: 10, flexShrink: 0 }}>
                                            {newRoleExternalMessaging || newRoleIsTransferRole ? 'On' : 'Off'}
                                        </span>
                                    </div>

                                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', borderRadius: 'var(--radius-md)', background: newRoleIsTransferRole ? 'rgba(124,58,237,0.06)' : 'var(--surface-2)', border: `1px solid ${newRoleIsTransferRole ? 'rgba(124,58,237,0.22)' : 'var(--border-subtle)'}`, marginBottom: 14, transition: 'all 0.2s' }}>
                                        <input
                                            type="checkbox"
                                            className="checkbox"
                                            checked={newRoleIsTransferRole}
                                            onChange={() => {
                                                const next = !newRoleIsTransferRole;
                                                setNewRoleIsTransferRole(next);
                                                if (next) setNewRoleExternalMessaging(true);
                                            }}
                                        />
                                        <span className="material-icons-round" style={{ fontSize: 18, color: newRoleIsTransferRole ? '#7c3aed' : 'var(--text-muted)', flexShrink: 0 }}>swap_horiz</span>
                                        <div style={{ flex: 1 }}>
                                            <div style={{ fontSize: 13, fontWeight: 600 }}>Transfer role</div>
                                            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 1 }}>
                                                Marks this role for patient transfer workflows and enables it as an external contact.
                                            </div>
                                        </div>
                                        <span className={`badge ${newRoleIsTransferRole ? 'badge-info' : 'badge-neutral'}`} style={{ fontSize: 10, flexShrink: 0 }}>
                                            {newRoleIsTransferRole ? 'Yes' : 'No'}
                                        </span>
                                    </div>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', borderRadius: 'var(--radius-md)', background: newRoleMandatory ? 'rgba(239,68,68,0.06)' : 'var(--surface-2)', border: `1px solid ${newRoleMandatory ? 'rgba(239,68,68,0.25)' : 'var(--border-subtle)'}`, marginBottom: 18, transition: 'all 0.2s' }}>
                                        <input type="checkbox" className="checkbox" checked={newRoleMandatory} onChange={() => setNewRoleMandatory(!newRoleMandatory)} />
                                        <div style={{ flex: 1 }}>
                                            <div style={{ fontSize: 13, fontWeight: 600 }}>This role must always be filled</div>
                                            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 1 }}>Marking as mandatory sets priority to Critical. Escalation chains are only available for Critical roles.</div>
                                        </div>
                                        <span className={`badge ${newRoleMandatory ? 'badge-critical' : 'badge-neutral'}`} style={{ fontSize: 10, flexShrink: 0 }}>
                                            {newRoleMandatory ? 'Critical' : 'Standard'}
                                        </span>
                                    </div>

                                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                        <button className="btn btn-secondary btn-sm" onClick={resetAddForm}>
                                            <span className="material-icons-round" style={{ fontSize: 14 }}>arrow_back</span>
                                            Cancel
                                        </button>
                                            <div style={{ display: 'flex', gap: 8 }}>
                                                <button
                                                    className="btn btn-secondary btn-sm"
                                                    onClick={() => { void handleAddRoleWithoutEscalation(); }}
                                                    disabled={!newRoleName.trim() || addRoleSaving}
                                                >
                                                    <span className="material-icons-round" style={{ fontSize: 14 }}>skip_next</span>
                                                    {addRoleSaving ? 'Creating…' : 'Skip Escalation'}
                                                </button>
                                            <button
                                                className="btn btn-primary btn-sm"
                                                onClick={() => { void handleCreateRoleForEscalation(); }}
                                                disabled={!newRoleName.trim() || addRoleSaving}
                                            >
                                                    {addRoleSaving ? 'Creating…' : 'Next: Escalation Settings'}
                                                    <span className="material-icons-round" style={{ fontSize: 14 }}>arrow_forward</span>
                                                </button>
                                            </div>
                                    </div>
                                </>
                            )}

                            {/* Step 3: Custom Role — Escalation Settings */}
                            {addStep === 3 && (
                                <>
                                    {pendingNewRole ? (
                                        <p style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 0, marginBottom: 12 }}>
                                            Role <strong>{pendingNewRole.name}</strong> is created. Save escalation settings below (PUT policy + steps only).
                                        </p>
                                    ) : null}
                                    {renderEscalationLadder(newEscLevels, setNewEscLevels, buildRoleName('', newRoleName))}

                                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginTop: 20 }}>
                                        <button className="btn btn-secondary btn-sm" onClick={() => setAddStep(2)} disabled={addRoleSaving}>
                                            <span className="material-icons-round" style={{ fontSize: 14 }}>arrow_back</span>
                                            Back
                                        </button>
                                        <button
                                            className="btn btn-primary btn-sm"
                                            onClick={() => { void handleSaveNewRoleEscalation(); }}
                                            disabled={!newRoleName.trim() || addRoleSaving}
                                        >
                                            <span className="material-icons-round" style={{ fontSize: 14 }}>check</span>
                                            {addRoleSaving ? 'Saving…' : 'Save Escalation'}
                                        </button>
                                    </div>
                                </>
                            )}
                        </div>
                    )}

                    <div
                        style={{
                            display: 'grid',
                            gridTemplateColumns: selectedRole ? 'minmax(0, 1fr) minmax(300px, 340px)' : '1fr',
                            gap: 20,
                            alignItems: 'stretch',
                            width: '100%',
                            minWidth: 0,
                            flex: 1,
                            minHeight: 0,
                        }}
                    >
                        {/* Roles Table — scrolls independently of the detail panel */}
                        <div
                            className="card"
                            style={{
                                padding: 0,
                                minWidth: 0,
                                maxWidth: '100%',
                                minHeight: 0,
                                height: '100%',
                                overflow: 'hidden',
                                display: 'flex',
                                flexDirection: 'column',
                            }}
                        >
                            <div
                                style={{
                                    flex: '1 1 auto',
                                    overflowX: 'auto',
                                    overflowY: 'auto',
                                    WebkitOverflowScrolling: 'touch',
                                    width: '100%',
                                    maxWidth: '100%',
                                    minWidth: 0,
                                    minHeight: 0,
                                }}
                            >
                            <table style={{ width: 'max-content', minWidth: '100%', borderCollapse: 'separate', borderSpacing: 0, tableLayout: 'auto' }}>
                                <thead>
                                    <tr>
                                        <th
                                            style={{
                                                padding: '12px 16px',
                                                textAlign: 'left',
                                                fontSize: 11,
                                                fontWeight: 600,
                                                color: 'var(--text-muted)',
                                                textTransform: 'uppercase',
                                                letterSpacing: '0.05em',
                                                whiteSpace: 'nowrap',
                                                position: 'sticky',
                                                left: 0,
                                                zIndex: 5,
                                                background: '#ffffff',
                                                boxShadow: '4px 0 10px -4px rgba(15, 23, 42, 0.12)',
                                                borderBottom: '1px solid var(--border-default)',
                                            }}
                                        >
                                            Role Name
                                        </th>
                                        <th style={{ padding: '12px 16px', textAlign: 'left', fontSize: 11, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', whiteSpace: 'nowrap', background: '#ffffff', borderBottom: '1px solid var(--border-default)' }}>Department</th>
                                        <th style={{ padding: '12px 16px', textAlign: 'left', fontSize: 11, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', whiteSpace: 'nowrap', background: '#ffffff', borderBottom: '1px solid var(--border-default)' }}>Priority</th>
                                        <th style={{ padding: '12px 16px', textAlign: 'center', fontSize: 11, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', whiteSpace: 'nowrap', background: '#ffffff', borderBottom: '1px solid var(--border-default)' }}>Escalation</th>
                                        <th style={{ padding: '12px 16px', textAlign: 'right', fontSize: 11, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', whiteSpace: 'nowrap', background: '#ffffff', borderBottom: '1px solid var(--border-default)' }}>Actions</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {filteredRoles.length === 0 ? (
                                        <tr>
                                            <td colSpan={5} style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)', fontSize: 13 }}>
                                                {search ? 'No roles match your search.' : 'No roles configured yet. Click "Add Role" to get started.'}
                                            </td>
                                        </tr>
                                    ) : (
                                        visibleRoles.map(role => {
                                            const activeRules = (role.escalation_routing || []).filter(r => r.enabled).length;
                                            const totalRules = (role.escalation_routing || []).length;
                                            const associatedChains = chainsByRole.get(role.name.toLowerCase()) || [];
                                            const chainCount = associatedChains.length;
                                            const isChainExpanded = expandedChainRoleId === role.id;
                                            return (
                                                <tr
                                                    key={role.id}
                                                    onClick={() => { setSelectedId(role.id); setShowOtherChains(false); setShowSignIn(false); setSignInUserId(null); }}
                                                    style={{ cursor: 'pointer' }}
                                                >
                                                    <td
                                                        style={{
                                                            padding: '12px 16px',
                                                            position: 'sticky',
                                                            left: 0,
                                                            zIndex: 2,
                                                            whiteSpace: 'nowrap',
                                                            verticalAlign: 'middle',
                                                            background: selectedId === role.id ? '#edf1f7' : '#ffffff',
                                                            boxShadow: '4px 0 10px -4px rgba(15, 23, 42, 0.1)',
                                                            borderBottom: '1px solid var(--border-subtle)',
                                                        }}
                                                    >
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'nowrap' }}>
                                                            <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>{role.name}</div>
                                                            {!role.enabled && <span className="badge badge-neutral" style={{ fontSize: 9 }}>Disabled</span>}
                                                            {chainCount > 1 && (
                                                                <button
                                                                    onClick={e => { e.stopPropagation(); setExpandedChainRoleId(isChainExpanded ? null : role.id); }}
                                                                    style={{
                                                                        display: 'inline-flex', alignItems: 'center', gap: 4,
                                                                        background: 'rgba(59,130,246,0.08)', border: '1px solid rgba(59,130,246,0.2)',
                                                                        borderRadius: 10, padding: '2px 8px', cursor: 'pointer',
                                                                        fontSize: 10, fontWeight: 600, color: 'var(--helix-primary)',
                                                                        transition: 'all 0.15s',
                                                                    }}
                                                                    title={`Used in ${chainCount} escalation chains`}
                                                                >
                                                                    <span className="material-icons-round" style={{ fontSize: 12 }}>device_hub</span>
                                                                    {chainCount} Chains
                                                                </button>
                                                            )}
                                                        </div>
                                                        {isChainExpanded && chainCount > 1 && (
                                                            <div
                                                                onClick={e => e.stopPropagation()}
                                                                style={{
                                                                    position: 'absolute', top: '100%', left: 16, zIndex: 30,
                                                                    background: 'var(--surface-card)', border: '1px solid var(--border-default)',
                                                                    borderRadius: 'var(--radius-md)', boxShadow: '0 4px 16px rgba(0,0,0,0.10)',
                                                                    padding: '8px 0', minWidth: 220, marginTop: 2,
                                                                }}
                                                            >
                                                                <div style={{ padding: '4px 12px 6px', fontSize: 10, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                                                                    Escalation Chains ({chainCount})
                                                                </div>
                                                                {associatedChains.map((chain, ci) => {
                                                                    const isSelf = chain.sourceId === role.id;
                                                                    return (
                                                                        <button
                                                                            key={ci}
                                                                            onClick={e => {
                                                                                e.stopPropagation();
                                                                                setExpandedChainRoleId(null);
                                                                                setShowOtherChains(false);
                                                                                setSelectedId(chain.sourceId);
                                                                            }}
                                                                            style={{
                                                                                display: 'flex', alignItems: 'center', gap: 8,
                                                                                width: '100%', textAlign: 'left', padding: '7px 12px',
                                                                                background: 'transparent', border: 'none', cursor: 'pointer',
                                                                                fontSize: 12, color: 'var(--text-primary)', transition: 'background 0.1s',
                                                                            }}
                                                                            onMouseEnter={e => { e.currentTarget.style.background = 'var(--surface-2)'; }}
                                                                            onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; }}
                                                                        >
                                                                            <span className="material-icons-round" style={{ fontSize: 14, color: 'var(--text-muted)' }}>
                                                                                {isSelf ? 'radio_button_checked' : 'arrow_forward'}
                                                                            </span>
                                                                            <span style={{ flex: 1, fontWeight: isSelf ? 600 : 400 }}>
                                                                                {chain.source} chain
                                                                            </span>
                                                                            {isSelf && <span style={{ fontSize: 9, color: 'var(--text-muted)', fontWeight: 500 }}>Current</span>}
                                                                        </button>
                                                                    );
                                                                })}
                                                            </div>
                                                        )}
                                                    </td>
                                                    <td style={{ padding: '12px 16px', whiteSpace: 'nowrap', verticalAlign: 'middle', background: selectedId === role.id ? '#edf1f7' : '#ffffff', borderBottom: '1px solid var(--border-subtle)' }}>
                                                        <span style={{ fontSize: 13, color: role.department ? 'var(--text-secondary)' : 'var(--text-disabled)', whiteSpace: 'nowrap' }}>
                                                            {role.department || 'Unassigned'}
                                                        </span>
                                                    </td>
                                                    <td style={{ padding: '12px 16px', whiteSpace: 'nowrap', verticalAlign: 'middle', background: selectedId === role.id ? '#edf1f7' : '#ffffff', borderBottom: '1px solid var(--border-subtle)' }}>
                                                        <span className={`badge ${role.priority === 'Critical' ? 'badge-critical' : role.priority === 'High' ? 'badge-warning' : 'badge-neutral'}`} style={{ fontSize: 10 }}>
                                                            {role.priority || 'Standard'}
                                                        </span>
                                                    </td>
                                                    <td style={{ padding: '12px 16px', textAlign: 'center', whiteSpace: 'nowrap', verticalAlign: 'middle', background: selectedId === role.id ? '#edf1f7' : '#ffffff', borderBottom: '1px solid var(--border-subtle)' }}>
                                                        {role.priority === 'Critical' ? (
                                                            role.escalation_levels?.length > 0 ? (
                                                                <span className="badge badge-info" style={{ fontSize: 10 }}>
                                                                    {role.escalation_levels.length} steps
                                                                </span>
                                                            ) : (
                                                                <span style={{ fontSize: 11, color: 'var(--text-disabled)' }}>No policy</span>
                                                            )
                                                        ) : (
                                                            <span style={{ fontSize: 11, color: 'var(--text-disabled)' }}>N/A</span>
                                                        )}
                                                    </td>
                                                    <td style={{ padding: '12px 16px', textAlign: 'right', whiteSpace: 'nowrap', verticalAlign: 'middle', background: selectedId === role.id ? '#edf1f7' : '#ffffff', borderBottom: '1px solid var(--border-subtle)' }}>
                                                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, flexWrap: 'nowrap' }}>
                                                            <button className="btn btn-secondary btn-xs" onClick={e => { e.stopPropagation(); openEditModal(role); }}>
                                                                <span className="material-icons-round" style={{ fontSize: 13 }}>edit</span>
                                                            </button>
                                                            <button className="btn btn-danger btn-xs" onClick={e => { e.stopPropagation(); setConfirmDelete(role); }}>
                                                                <span className="material-icons-round" style={{ fontSize: 13 }}>delete</span>
                                                            </button>
                                                        </div>
                                                    </td>
                                                </tr>
                                            );
                                        })
                                    )}
                                </tbody>
                            </table>
                            </div>
                            {filteredRoles.length > 0 && (
                                <div style={{ padding: '10px 16px', borderTop: '1px solid var(--border-subtle)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', flexShrink: 0 }}>
                                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                                        Showing {rolesPageStart + 1}–{rolesPageStart + visibleRoles.length} of {filteredRoles.length} roles
                                        {filteredRoles.length !== roles.length && ` (filtered from ${roles.length})`}
                                    </div>
                                    {rolesPageCount > 1 && (
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                            <button
                                                className="btn btn-secondary btn-xs"
                                                onClick={() => setRolesPage(Math.max(currentRolesPage - 1, 1))}
                                                disabled={currentRolesPage <= 1}
                                            >
                                                Previous
                                            </button>
                                            <span style={{ fontSize: 12, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                                                Page {currentRolesPage} of {rolesPageCount}
                                            </span>
                                            <button
                                                className="btn btn-secondary btn-xs"
                                                onClick={() => setRolesPage(Math.min(currentRolesPage + 1, rolesPageCount))}
                                                disabled={currentRolesPage >= rolesPageCount}
                                            >
                                                Next
                                            </button>
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>

                        {/* Detail Panel — always visible; scrolls independently of the roles list */}
                        {selectedRole && (
                            <div
                                ref={detailPanelRef}
                                style={{
                                    display: 'flex',
                                    flexDirection: 'column',
                                    gap: 16,
                                    minWidth: 0,
                                    minHeight: 0,
                                    height: '100%',
                                    overflowY: 'auto',
                                    WebkitOverflowScrolling: 'touch',
                                }}
                            >
                                {/* Role Header */}
                                <div className="card" style={{ padding: '18px 20px' }}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, marginBottom: 14 }}>
                                        <div style={{ flex: 1, minWidth: 0 }}>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                                <h3 style={{ fontSize: 16, fontWeight: 700, wordBreak: 'break-word', margin: 0 }}>{selectedRole.name}</h3>
                                                {(chainsByRole.get(selectedRole.name.toLowerCase()) || []).length > 1 && (
                                                    <span style={{
                                                        display: 'inline-flex', alignItems: 'center', gap: 3,
                                                        background: 'rgba(59,130,246,0.08)', border: '1px solid rgba(59,130,246,0.2)',
                                                        borderRadius: 10, padding: '1px 7px',
                                                        fontSize: 10, fontWeight: 600, color: 'var(--helix-primary)',
                                                    }}>
                                                        <span className="material-icons-round" style={{ fontSize: 11 }}>device_hub</span>
                                                        {(chainsByRole.get(selectedRole.name.toLowerCase()) || []).length} Chains
                                                    </span>
                                                )}
                                            </div>
                                            <p style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 3 }}>{selectedRole.department || 'No department'}</p>
                                            {selectedRole.description && (
                                                <p style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 6, lineHeight: 1.4 }}>{selectedRole.description}</p>
                                            )}
                                        </div>
                                        <button className="btn btn-primary btn-xs" style={{ flexShrink: 0 }} onClick={() => openEditModal(selectedRole)}>
                                            <span className="material-icons-round" style={{ fontSize: 13 }}>edit</span>Edit
                                        </button>
                                    </div>
                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                                        <span className={`badge ${selectedRole.priority === 'Critical' ? 'badge-critical' : selectedRole.priority === 'High' ? 'badge-warning' : 'badge-neutral'}`}>{selectedRole.priority || 'Standard'}</span>
                                        <span className={`badge ${selectedRole.enabled ? 'badge-success' : 'badge-neutral'}`}>{selectedRole.enabled ? 'Active' : 'Disabled'}</span>
                                        {selectedRole.mandatory && <span className="badge badge-info">Mandatory</span>}
                                        {(selectedRole.sign_in_restricted || (selectedRole.sign_in_allowed_user_ids || []).length > 0) && <span className="badge badge-warning">Restricted Sign-in</span>}
                                    </div>
                                </div>

                                {/* Configuration Summary */}
                                <div className="card" style={{ padding: '16px 20px' }}>
                                    <h4 style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 12 }}>Configuration</h4>
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                                        {[
                                            { label: 'Priority', value: selectedRole.priority || 'Standard', icon: 'flag' },
                                            { label: 'Status', value: selectedRole.enabled ? 'Active' : 'Disabled', icon: selectedRole.enabled ? 'check_circle' : 'cancel' },
                                            { label: 'Mandatory', value: selectedRole.mandatory ? 'Required' : 'Optional', icon: selectedRole.mandatory ? 'verified' : 'remove_circle_outline' },
                                            { label: 'Sign-in', value: (selectedRole.sign_in_restricted || (selectedRole.sign_in_allowed_user_ids || []).length > 0) ? 'Restricted' : 'Open', icon: 'security' },
                                            {
                                                label: 'External comm',
                                                value: !facilityExternalEnabled
                                                    ? 'Disabled'
                                                    : selectedRole.external_messaging ? 'Enabled' : 'Disabled',
                                                icon: 'forum',
                                            },
                                            {
                                                label: 'Transfer',
                                                value: selectedRole.is_transfer_role ? 'Yes' : 'No',
                                                icon: 'swap_horiz',
                                            },
                                        ].map(row => (
                                            <div key={row.label} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                                <span className="material-icons-round" style={{ fontSize: 16, color: 'var(--text-muted)', width: 20 }}>{row.icon}</span>
                                                <span style={{ fontSize: 12, color: 'var(--text-muted)', width: 80 }}>{row.label}</span>
                                                <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>{row.value}</span>
                                            </div>
                                        ))}
                                    </div>
                                </div>

                                {/* Sign-in Assignment Summary */}
                                <div className="card" style={{ padding: '16px 20px' }}>
                                    <h4 style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 12 }}>Sign-in Assignment</h4>
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                                        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                                            <span className="material-icons-round" style={{ fontSize: 16, color: 'var(--text-muted)', width: 20 }}>person_pin</span>
                                            <div style={{ minWidth: 0 }}>
                                                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Currently signed in</div>
                                                <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)', marginTop: 1 }}>
                                                    {(() => {
                                                        const su = selectedRole.signed_in_user;
                                                        if (su) {
                                                            const full = (su.name || `${su.first_name || ''} ${su.last_name || ''}`.trim() || '').trim();
                                                            return full || su.email || su.id || '—';
                                                        }
                                                        if (selectedRole.signed_in_by) {
                                                            const matched = staffOptions.find(s => s.id === selectedRole.signed_in_by);
                                                            return matched ? staffNameOnly(matched.label) : selectedRole.signed_in_by;
                                                        }
                                                        return 'No one signed in';
                                                    })()}
                                                </div>
                                            </div>
                                        </div>

                                        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                                            <span className="material-icons-round" style={{ fontSize: 16, color: 'var(--text-muted)', width: 20 }}>verified_user</span>
                                            <div style={{ minWidth: 0 }}>
                                                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Allowed staff</div>
                                                {(selectedRole.sign_in_allowed_user_ids || []).length > 0 ? (
                                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
                                                        {(selectedRole.sign_in_allowed_user_ids || []).map(uid => {
                                                            const matched = staffOptions.find(s => s.id === uid);
                                                            return (
                                                                <span key={uid} className="badge badge-info">
                                                                    {matched ? staffNameOnly(matched.label) : uid}
                                                                </span>
                                                            );
                                                        })}
                                                    </div>
                                                ) : (
                                                    <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)', marginTop: 1 }}>
                                                        {(selectedRole.sign_in_restricted || false) ? 'No staff assigned' : 'Open to eligible staff'
                                                        }
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    </div>
                                </div>

                                {/* Sign In Staff Action */}
                                <div className="card" style={{ padding: '16px 20px' }}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: showSignIn ? 12 : 0 }}>
                                        <h4 style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', margin: 0 }}>Sign In Staff</h4>
                                        <button
                                            className={`btn ${showSignIn ? 'btn-secondary' : 'btn-primary'} btn-xs`}
                                            onClick={() => { setShowSignIn(!showSignIn); setSignInUserId(null); }}
                                        >
                                            <span className="material-icons-round" style={{ fontSize: 13 }}>{showSignIn ? 'close' : 'login'}</span>
                                            {showSignIn ? 'Cancel' : 'Sign In'}
                                        </button>
                                    </div>
                                    {showSignIn && (
                                        <div className="fade-in" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                                                Select a staff member to sign into this role. If someone is already signed in, they will be replaced.
                                            </div>
                                            <CustomSelect
                                                value={signInUserId || ''}
                                                onChange={v => setSignInUserId(v || null)}
                                                options={(() => {
                                                    const allowed = selectedRole.sign_in_allowed_user_ids || [];
                                                    const isRestricted = selectedRole.sign_in_restricted || allowed.length > 0;
                                                    const filtered = isRestricted ? staffOptions.filter(s => allowed.includes(s.id)) : staffOptions;
                                                    return filtered.map(s => ({ label: s.label, value: s.id }));
                                                })()}
                                                placeholder={(() => {
                                                    const allowed = selectedRole.sign_in_allowed_user_ids || [];
                                                    const isRestricted = selectedRole.sign_in_restricted || allowed.length > 0;
                                                    if (isRestricted && allowed.length === 0) return '-- No allowed staff configured --';
                                                    return '-- Select staff member --';
                                                })()}
                                            />
                                            {signInUserId && (() => {
                                                const staff = staffOptions.find(s => s.id === signInUserId);
                                                return (
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 'var(--radius-md)', background: 'var(--surface-2)', border: '1px solid var(--helix-primary)' }}>
                                                        <div style={{ width: 28, height: 28, borderRadius: '50%', background: 'var(--helix-primary)', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, fontWeight: 700, flexShrink: 0 }}>
                                                            {staffNameOnly(staff?.label || '').split(' ').map(n => n[0]).join('').slice(0, 2)}
                                                        </div>
                                                        <div style={{ flex: 1, minWidth: 0 }}>
                                                            <div style={{ fontSize: 12.5, fontWeight: 600 }}>{staffNameOnly(staff?.label || signInUserId)}</div>
                                                        </div>
                                                        <button
                                                            className="btn btn-primary btn-xs"
                                                            disabled={signInLoading}
                                                            onClick={async () => {
                                                                setSignInLoading(true);
                                                                try {
                                                                    const res = await fetch(`/api/proxy/roles/${selectedRole.id}/sign-in-user`, {
                                                                        method: 'POST',
                                                                        headers: { 'Content-Type': 'application/json' },
                                                                        body: JSON.stringify({ user_id: signInUserId }),
                                                                    });
                                                                    if (!res.ok) {
                                                                        showToast('Failed to sign in staff', 'error');
                                                                        setSignInLoading(false);
                                                                        return;
                                                                    }
                                                                    const updated = await res.json();
                                                                    setRoles(prev => prev.map(r => r.id === selectedRole.id ? {
                                                                        ...r,
                                                                        signed_in_user: updated.signed_in_user || { id: signInUserId, first_name: staffNameOnly(staff?.label || '').split(' ')[0], last_name: staffNameOnly(staff?.label || '').split(' ').slice(1).join(' ') },
                                                                        signed_in_by: updated.signed_in_by || undefined,
                                                                    } : r));
                                                                    showToast(`${staffNameOnly(staff?.label || 'Staff')} signed into ${selectedRole.name}`);
                                                                    setShowSignIn(false);
                                                                    setSignInUserId(null);
                                                                } catch {
                                                                    showToast('Failed to sign in staff', 'error');
                                                                }
                                                                setSignInLoading(false);
                                                            }}
                                                            style={{ padding: '4px 12px' }}
                                                        >
                                                            <span className="material-icons-round" style={{ fontSize: 12 }}>login</span>
                                                            {signInLoading ? 'Signing in...' : 'Confirm'}
                                                        </button>
                                                    </div>
                                                );
                                            })()}
                                        </div>
                                    )}
                                </div>

                                {/* Escalation Summary — own chain + collapsible other chains */}
                                {(() => {
                                    // Standard priority + not mandatory → no escalation
                                    if (selectedRole.priority !== 'Critical' && !selectedRole.mandatory) {
                                        return (
                                            <div className="card" style={{ padding: '24px 20px', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center', background: 'var(--surface-2)', border: '1px dashed var(--border-subtle)', boxShadow: 'none' }}>
                                                <span className="material-icons-round" style={{ fontSize: 28, color: 'var(--text-disabled)', marginBottom: 10 }}>notifications_off</span>
                                                <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-secondary)' }}>Escalation Disabled</div>
                                                <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4, maxWidth: 200, lineHeight: 1.4 }}>Only critical or mandatory roles can have escalation chains.</div>
                                            </div>
                                        );
                                    }
                                    const roleName = selectedRole.name.toLowerCase();
                                    const allChains: { source: string; sourceId: string; levels: EscalationLevel[] }[] = [];
                                    const seen = new Set<string>();
                                    for (const r of roles) {
                                        const levels = r.escalation_levels?.length ? r.escalation_levels : [];
                                        if (levels.length === 0) continue;
                                        const mentions = levels.some(l => l.target.toLowerCase() === roleName);
                                        if (!mentions && r.id !== selectedRole.id) continue;
                                        const key = levels.map(l => `${l.target}|${l.delay}`).join(';;');
                                        if (seen.has(key)) continue;
                                        seen.add(key);
                                        allChains.push({ source: r.name, sourceId: r.id, levels: levels.slice().sort((a, b) => a.level - b.level) });
                                    }
                                    if (allChains.length === 0) {
                                        if (selectedRole.escalation_levels?.length) {
                                            allChains.push({ source: selectedRole.name, sourceId: selectedRole.id, levels: selectedRole.escalation_levels.slice().sort((a, b) => a.level - b.level) });
                                        } else {
                                            return (
                                                <div className="card" style={{ padding: '24px 20px', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center', background: 'var(--surface-2)', border: '1px dashed var(--border-subtle)', boxShadow: 'none' }}>
                                                    <span className="material-icons-round" style={{ fontSize: 28, color: 'var(--text-disabled)', marginBottom: 10 }}>link_off</span>
                                                    <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-secondary)' }}>No Escalation Policy</div>
                                                    <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4, maxWidth: 220, lineHeight: 1.4 }}>This role has no escalation policy configured yet. Create one in the Escalation Config page.</div>
                                                </div>
                                            );
                                        }
                                    }
                                    // Separate own chain from others
                                    const ownIdx = allChains.findIndex(c => c.sourceId === selectedRole.id);
                                    const ownChain = ownIdx >= 0 ? allChains[ownIdx] : allChains[0];
                                    const otherChains = allChains.filter((_, i) => i !== (ownIdx >= 0 ? ownIdx : 0));

                                    const renderLadder = (levels: EscalationLevel[]) => (
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
                                            {levels.map((lvl, i, arr) => {
                                                const isCurrentRole = lvl.target.toLowerCase() === roleName;
                                                return (
                                                    <div key={ladderLevelReactKey(lvl, i)} style={{ display: 'flex', alignItems: 'stretch', gap: 10 }}>
                                                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: 26, flexShrink: 0 }}>
                                                            <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 24, height: 24, borderRadius: '50%', background: isCurrentRole ? 'var(--helix-primary)' : 'var(--surface-3)', color: isCurrentRole ? '#fff' : 'var(--text-secondary)', fontSize: 10, fontWeight: 700, flexShrink: 0, zIndex: 1 }}>{lvl.level}</span>
                                                            {i < arr.length - 1 && (
                                                                <div style={{ width: 2, flex: 1, background: 'var(--border-default)', minHeight: 10 }} />
                                                            )}
                                                        </div>
                                                        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 12px', borderRadius: 'var(--radius-md)', background: isCurrentRole ? 'rgba(59,130,246,0.08)' : 'var(--surface-2)', border: `1px solid ${isCurrentRole ? 'rgba(59,130,246,0.25)' : 'var(--border-subtle)'}`, marginTop: i === 0 ? 0 : 4 }}>
                                                            <span style={{ fontSize: 12, fontWeight: 600, color: isCurrentRole ? 'var(--helix-primary)' : 'var(--text-primary)' }}>
                                                                {lvl.target}
                                                                {isCurrentRole && <span style={{ fontSize: 10, fontWeight: 400, marginLeft: 6, color: 'var(--text-muted)' }}>(this role)</span>}
                                                            </span>
                                                            {ladderRowShowsDelay(arr, i, (_, idx) => Boolean(arr[idx]?.target?.trim())) && lvl.delay ? (
                                                                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                                                                    {lvl.level === 1 ? lvl.delay : `+${lvl.delay}`}
                                                                </span>
                                                            ) : null}
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    );

                                    return (
                                        <>
                                            {/* Primary escalation chain */}
                                            <div className="card" style={{ padding: '16px 20px' }}>
                                                <h4 style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 12 }}>
                                                    Escalation Chain
                                                </h4>
                                                {allChains.length > 1 && (
                                                    <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 10, display: 'flex', alignItems: 'center', gap: 6 }}>
                                                        <span className="material-icons-round" style={{ fontSize: 14, color: 'var(--text-muted)' }}>device_hub</span>
                                                        {ownChain.source} chain
                                                        <span style={{ fontSize: 9, fontWeight: 500, color: 'var(--text-muted)' }}>(Current)</span>
                                                    </div>
                                                )}
                                                {renderLadder(ownChain.levels)}
                                            </div>

                                            {/* Other chains indicator */}
                                            {otherChains.length > 0 && (
                                                <div className="card" style={{ padding: '14px 20px' }}>
                                                    <button
                                                        onClick={() => setShowOtherChains(prev => !prev)}
                                                        style={{
                                                            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                                                            width: '100%', background: 'none', border: 'none', cursor: 'pointer', padding: 0,
                                                        }}
                                                    >
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                                            <span className="material-icons-round" style={{ fontSize: 16, color: 'var(--helix-primary)' }}>device_hub</span>
                                                            <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-primary)' }}>
                                                                Also used in {otherChains.length} other escalation chain{otherChains.length !== 1 ? 's' : ''}
                                                            </span>
                                                        </div>
                                                        <span className="material-icons-round" style={{ fontSize: 18, color: 'var(--text-muted)', transition: 'transform 0.2s', transform: showOtherChains ? 'rotate(180deg)' : 'rotate(0deg)' }}>expand_more</span>
                                                    </button>

                                                    {showOtherChains && (
                                                        <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 14 }}>
                                                            {otherChains.map((chain, ci) => (
                                                                <div key={ci}>
                                                                    <div
                                                                        style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 8, display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}
                                                                        onClick={() => { setSelectedId(chain.sourceId); setShowOtherChains(false); }}
                                                                    >
                                                                        <span className="material-icons-round" style={{ fontSize: 14, color: 'var(--text-muted)' }}>arrow_forward</span>
                                                                        {chain.source} chain
                                                                        <span className="material-icons-round" style={{ fontSize: 12, color: 'var(--text-disabled)' }}>open_in_new</span>
                                                                    </div>
                                                                    {renderLadder(chain.levels)}
                                                                </div>
                                                            ))}
                                                        </div>
                                                    )}
                                                </div>
                                            )}
                                        </>
                                    );
                                })()}

                                {/* Quick Actions */}
                                <div className="card" style={{ padding: '16px 20px' }}>
                                    <h4 style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 12 }}>Actions</h4>
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                        <button className="btn btn-secondary btn-sm" style={{ width: '100%', justifyContent: 'center' }} onClick={() => openEditModal(selectedRole)}>
                                            <span className="material-icons-round" style={{ fontSize: 14 }}>edit</span>Edit Role
                                        </button>
                                        <button className="btn btn-danger btn-sm" style={{ width: '100%', justifyContent: 'center' }} onClick={() => setConfirmDelete(selectedRole)}>
                                            <span className="material-icons-round" style={{ fontSize: 14 }}>delete</span>Remove Role
                                        </button>
                                    </div>
                                </div>
                            </div>
                        )}
                    </div>
                </main>
            </div>
        </>
    );
}
