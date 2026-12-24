'use client';

import { Fragment, useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'react';
import TopBar from '@/components/TopBar';
import { DEPARTMENT_DESCRIPTION_MAX_LENGTH, DEPARTMENT_NAME_MAX_LENGTH, UNIT_DESCRIPTION_MAX_LENGTH } from '@/lib/departmentName';
import {
    parseCareUnit,
    parseCareUnits,
    type CareUnit,
} from '@/lib/care-units';
import CustomSelect from '@/components/CustomSelect';
import { MacVibrancyToast, MacVibrancyToastPortal } from '@/components/MacVibrancyToast';
import { readCachedJson, writeCachedJson } from '@/lib/getJsonCache';
import { API_ENDPOINTS } from '@/lib/config';
import { appendFacilityIdForProxy } from '@/lib/facility-client';
import './departments/add-unit.css';
import './departments/department-units.css';
import { fetchAllStaffPayload, STAFF_CACHE_LIST_KEY } from '@/lib/fetch-all-staff';
import { parseStaffWorkstations } from '@/lib/staff-workstations';
import MoveWorkstationDialog, { type MoveResult, type MoveTarget } from './departments/MoveWorkstationDialog';
import UnitBedsPanel from './departments/UnitBedsPanel';
import WorkstationPeople from './departments/WorkstationPeople';
import { FACILITY_PRODUCT_EVENT, readCachedFacilityProduct, type FacilityProduct } from '@/lib/facility-product';
import {
    GENDER_RESTRICTIONS,
    WARD_TYPES,
    genderLabel,
    hierarchyApiMessage,
    optionalForApi,
    optionalFromApi,
    parseBlock,
    parseBlocks,
    parseFloor,
    wardTypeLabel,
    type Block,
    type Room,
} from '@/lib/bed-hierarchy';

const DEPTS_PAGE_CACHE_TTL_MS = 120_000;
const DEPTS_CACHE_HOSPITAL = '/api/proxy/hospital';

/** Lock main column to the viewport so only inner panes scroll (not the document). */
const departmentsAppMainStyle = {
    height: '100vh' as const,
    minHeight: 0,
    display: 'flex' as const,
    flexDirection: 'column' as const,
    overflow: 'hidden' as const,
};

type FloorItem = { id: string; name: string };
type WardItem = { id: string; name: string };
type UnitItem = CareUnit;

/** Building / floor from bed management (block → floor → unit), not the old unit floors[] list. */
function unitBedLocationLabel(
    unit: Pick<UnitItem, 'block_id' | 'block_name' | 'floor_id' | 'floor_name'>,
    blocks: Block[],
): string {
    if (unit.floor_id) {
        for (const block of blocks) {
            const floor = block.floors.find(item => item.id === unit.floor_id);
            if (!floor) continue;
            if (isHiddenFloor(floor.name)) return block.name;
            return `${block.name} · Floor ${floor.name}`;
        }
    }
    const blockName = (unit.block_name || '').trim();
    const floorName = (unit.floor_name || '').trim();
    if (blockName && floorName && !isHiddenFloor(floorName)) return `${blockName} · Floor ${floorName}`;
    if (blockName) return blockName;
    if (unit.block_id) {
        const block = blocks.find(item => item.id === unit.block_id);
        if (block) return block.name;
    }
    return 'No location';
}

/** "Main Block, floor 2" for the units table; '' when the unit has no saved location. */
function unitLocationText(
    unit: Pick<UnitItem, 'block_id' | 'block_name' | 'floor_id' | 'floor_name'>,
    blocks: Block[],
): string {
    const label = unitBedLocationLabel(unit, blocks);
    if (label === 'No location') return '';
    const [block, floor] = label.split(' · Floor ');
    return floor ? `${block}, floor ${floor}` : block;
}

/** Building (block) name a unit sits in; '' when it has none. */
function unitBuildingName(
    unit: Pick<UnitItem, 'block_id' | 'block_name' | 'floor_id' | 'floor_name'>,
    blocks: Block[],
): string {
    const label = unitBedLocationLabel(unit, blocks);
    return label === 'No location' ? '' : label.split(' · Floor ')[0];
}

/** Room name as shown under a unit: "Room 2" for bare numbers/letters, the saved name otherwise. */
function roomRosterLabel(room: Pick<Room, 'number' | 'name'>): string {
    const number = room.number.trim();
    const base = /^[\w-]{1,4}$/.test(number) ? `Room ${number}` : number;
    return room.name ? `${base} (${room.name})` : base;
}

const UNIT_TYPE_FILTER_OPTIONS = [
    { label: 'All types', value: 'all' },
    { label: 'With beds', value: 'beds' },
    { label: 'Workstation', value: 'workstation' },
];

const UNIT_FILTER_SELECT_STYLE: React.CSSProperties = { width: 172, height: 38, fontSize: 13 };

function withTypedOption(options: { label: string; value: string }[], current: string) {
    const typed = current.trim();
    if (!typed || options.some(option => option.value === typed || option.label.trim().toLowerCase() === typed.toLowerCase())) {
        return options;
    }
    return [{ label: typed, value: typed }, ...options];
}

function matchedOption(value: string, options: { label: string; value: string }[]) {
    const typed = value.trim().toLowerCase();
    return options.find(option => option.value === value || option.value.toLowerCase() === typed || option.label.trim().toLowerCase() === typed);
}

function unitTypeOptions(current: string) {
    const listed = WARD_TYPES.map(type => ({ label: wardTypeLabel(type), value: type }));
    const typed = current.trim();
    if (typed && !(WARD_TYPES as readonly string[]).includes(typed)) {
        return [{ label: typed, value: typed }, ...listed];
    }
    return listed;
}

type PendingDelete =
    | { kind: 'department'; id: string; label: string }
    | { kind: 'unit'; id: string; label: string }
    | { kind: 'move-to-other'; id: string; label: string };

/** Names compare case- and space-insensitively: one name lives in one section only. */
const nameKey = (name: string) => name.trim().toLowerCase();
type Department = {
    id: string;
    name: string;
    description: string;
    /** Authoritative count from API; floors[] may be synthetic labels (Floor 1…N) when API omits named floors. */
    number_of_floors: number;
    floors: FloorItem[];
    wards: WardItem[];
    /** Staff in this department, when the API sends it. */
    member_count?: number;
    /** beds / roster_only = a primary workstation; other = Other Departments. Missing on older backends. */
    workstation_type?: 'beds' | 'roster_only' | 'other';
    /** Set when the department itself is a workstation (it is then listed with the units). */
    workstation_id?: string;
};

/** Row ⋯ menus: width matches .du-menu; height is the tallest (with hints and divider), for flipping up. */
const ROW_MENU_WIDTH = 260;
const ROW_MENU_HEIGHT = 150;

/** Staff count as a pill in the tables; a dash while it's unknown. */
function staffPill(count: number | null | undefined) {
    if (typeof count !== 'number') return <span className="du-muted">—</span>;
    return (
        <span className={`du-staff${count === 0 ? ' is-zero' : ''}`} title={`${count} staff`}>
            {count.toLocaleString()}
        </span>
    );
}

/** A building typed in (not picked from the list) is kept to this many characters. */
const BUILDING_NAME_MAX_LENGTH = 50;

/** Dropdown trigger style for the add unit/workstation form (matches .au inputs). */
const AU_SELECT_STYLE: React.CSSProperties = {
    width: '100%', height: 40, fontSize: 13, borderRadius: 10, borderColor: '#dfe3ea', background: '#fff',
};

/**
 * Roster fields for a new unit: whether each room gets its own roster, and the rooms as
 * `rooms: [{ name }]` (only when they do). The API ignores field names it doesn't know.
 */
function unitRoomsForApi(separateRosters: boolean, roomNames: string[]): Record<string, unknown> {
    return {
        separate_room_rosters: separateRosters,
        ...(separateRosters && roomNames.length ? { rooms: roomNames.map(name => ({ name })) } : {}),
    };
}

/** The Yes / No answer to a set-up question. */
function YesNo({ value, onChange, disabled, labelledBy }: {
    value: boolean;
    onChange: (next: boolean) => void;
    disabled?: boolean;
    labelledBy: string;
}) {
    return (
        <div className="settings-pill-group" role="radiogroup" aria-labelledby={labelledBy}>
            {([true, false] as const).map(option => (
                <button
                    key={String(option)}
                    type="button"
                    role="radio"
                    aria-checked={value === option}
                    className={`settings-pill${value === option ? ' active' : ''}`}
                    disabled={disabled}
                    onClick={() => onChange(option)}
                >
                    {option ? 'Yes' : 'No'}
                </button>
            ))}
        </div>
    );
}

/** Separate room rosters only make sense with at least this many rooms. */
const MIN_SEPARATE_ROSTER_ROOMS = 2;

/** A workstation with more saved rooms than this folds its room list in the edit form. */
const ROOMS_FOLD_OVER = 12;
/** How many rooms a folded list shows before "Show all". */
const ROOMS_FOLDED_SHOWN = 8;

/** A room row in the edit form: `id` is '' for one not saved yet; `original` is the saved name. */
type RosterRoomDraft = { id: string; name: string; original: string; beds: number; remove?: boolean };

function rosterRoomDrafts(unit: Partial<CareUnit>): RosterRoomDraft[] {
    return (unit.rooms || []).map(room => {
        const name = (room.number || room.name || '').trim();
        return { id: room.id, name, original: name, beds: room.bed_count || 0 };
    });
}

/**
 * Makes sure every listed room exists under the unit. Create routes may ignore `rooms`, so
 * add any that are missing with POST /units/{id}/rooms, one per room. Returns names that failed.
 */
async function ensureUnitRooms(unitId: string, roomNames: string[]): Promise<string[]> {
    if (!roomNames.length) return [];
    const have = new Set<string>();
    try {
        const res = await fetch(`/api/proxy/units/${unitId}/rooms`, { credentials: 'include' });
        if (res.ok) {
            const raw = await res.json().catch(() => null) as unknown;
            const rec = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
            const list = Array.isArray(raw) ? raw : Array.isArray(rec.rooms) ? rec.rooms : Array.isArray(rec.data) ? rec.data : [];
            for (const item of list as Array<Record<string, unknown>>) {
                const label = String(item?.name ?? item?.number ?? '').trim().toLowerCase();
                if (label) have.add(label);
            }
        }
    } catch { /* fall through and try to add them all */ }
    const failed: string[] = [];
    for (const name of roomNames) {
        if (have.has(name.toLowerCase())) continue;
        try {
            const res = await fetch(`/api/proxy/units/${unitId}/rooms`, {
                method: 'POST',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name }),
            });
            if (!res.ok) failed.push(name);
        } catch {
            failed.push(name);
        }
    }
    return failed;
}


function isHiddenFloor(name: string): boolean {
    const key = name.trim().toLowerCase();
    return key === 'unassigned' || key === 'attached units';
}

function apiError(raw: unknown, fallback: string): string {
    if (!raw || typeof raw !== 'object') return fallback;
    const rec = raw as Record<string, unknown>;
    const message = rec.message || rec.error || rec.detail;
    return typeof message === 'string' && message.trim() ? message : fallback;
}

function createdId(raw: unknown, kind: 'block' | 'floor'): string {
    if (!raw || typeof raw !== 'object') return '';
    const rec = raw as Record<string, unknown>;
    const parse = kind === 'block' ? parseBlock : parseFloor;
    return parse(raw)?.id || parse(rec[kind])?.id || parse(rec.data)?.id || '';
}

function locationFromUnit(
    unit: Pick<UnitItem, 'block_id' | 'block_name' | 'floor_id' | 'floor_name'>,
    allBlocks: Block[],
): { building: string; floor: string } {
    // "Unassigned" isn't offered as a building, so a unit there starts with no building chosen.
    const blocks = allBlocks.filter(block => block.name.trim().toLowerCase() !== 'unassigned');
    if (unit.block_id && allBlocks.some(block => block.id === unit.block_id && !blocks.includes(block))) {
        return { building: '', floor: '' };
    }
    if (unit.floor_id) {
        for (const block of blocks) {
            const floor = block.floors.find(item => item.id === unit.floor_id);
            if (!floor) continue;
            return {
                building: block.id,
                floor: isHiddenFloor(floor.name) ? (unit.floor_name || '') : floor.name,
            };
        }
    }
    if (unit.block_id) {
        const block = blocks.find(item => item.id === unit.block_id);
        // Never put the raw id in the field: it would show as the building's name and, on save,
        // create a building called that id. Fall back to the saved name until the list loads.
        if (block) return { building: block.id, floor: unit.floor_name || '' };
    }
    const blockName = (unit.block_name || '').trim().toLowerCase();
    if (blockName) {
        const block = blocks.find(item => item.name.trim().toLowerCase() === blockName);
        if (block) return { building: block.id, floor: unit.floor_name || '' };
    }
    const name = (unit.block_name || '').trim();
    return { building: name.toLowerCase() === 'unassigned' ? '' : name, floor: unit.floor_name || '' };
}

function floorSelectOptions(building: Block | null | undefined, currentFloor: string) {
    const existing = (building?.floors || [])
        .filter(floor => !isHiddenFloor(floor.name))
        .sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true, sensitivity: 'base' }));
    const used = new Set(existing.map(floor => floor.name.trim().toLowerCase()));
    const numbers = Array.from({ length: 10 }, (_, i) => String(i + 1))
        .filter(value => !used.has(value));
    const options = [
        ...existing.map(floor => ({ label: floor.name, value: floor.name })),
        ...numbers.map(value => ({ label: value, value })),
    ];
    const typed = currentFloor.trim();
    if (typed && !options.some(option => option.value.toLowerCase() === typed.toLowerCase())) {
        return [{ label: typed, value: typed }, ...options];
    }
    return options;
}

function normalizeDepartment(raw: Partial<Department> & Record<string, unknown>): Department {
    const desc = raw.description;
    const apiFloors = Array.isArray(raw.floors) ? (raw.floors as FloorItem[]) : [];
    let number_of_floors: number;
    if (apiFloors.length > 0) {
        number_of_floors = apiFloors.length;
    } else {
        const n = raw.number_of_floors;
        number_of_floors = typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
    }
    const deptId = String(raw.id || 'dept');
    const floors = apiFloors.length > 0
        ? apiFloors
        : Array.from({ length: number_of_floors }, (_, i) => ({
            id: `${deptId}-floor-${i + 1}`,
            name: `Floor ${i + 1}`,
        }));
    return {
        id: deptId,
        name: raw.name || 'Unnamed Department',
        description: typeof desc === 'string' ? desc : '',
        number_of_floors,
        floors,
        wards: Array.isArray(raw.wards) ? raw.wards : [],
        ...(typeof raw.member_count === 'number' ? { member_count: raw.member_count } : {}),
        ...(raw.workstation_type === 'beds' || raw.workstation_type === 'roster_only' || raw.workstation_type === 'other'
            ? { workstation_type: raw.workstation_type }
            : {}),
        ...(typeof raw.workstation_id === 'string' && raw.workstation_id ? { workstation_id: raw.workstation_id } : {}),
    };
}

export default function DepartmentsManagement() {
    const [hospitalId, setHospitalId] = useState('');
    const [departments, setDepartments] = useState<Department[]>([]);
    const [toast, setToast] = useState<string | null>(null);
    const [editingDept, setEditingDept] = useState<string | null>(null);
    const [activeTab, setActiveTab] = useState<'departments' | 'units'>('units');
    const [newUnitName, setNewUnitName] = useState('');
    const [newUnitDescription, setNewUnitDescription] = useState('');
    const [newUnitCode, setNewUnitCode] = useState('');
    const [newUnitType, setNewUnitType] = useState('');
    const [newUnitGender, setNewUnitGender] = useState('');
    const [newUnitBuilding, setNewUnitBuilding] = useState('');
    const [newUnitFloor, setNewUnitFloor] = useState('');
    /** Answer to "Does this unit/workstation have inpatient beds?"; null until answered. */
    const [newUnitHasInpatientBeds, setNewUnitHasInpatientBeds] = useState<boolean | 'other' | null>(null);
    /** Set while moving an Other Departments entry to Primary Work Stations: that department's id. */
    const [newUnitFromDeptId, setNewUnitFromDeptId] = useState('');
    /** Department the unit belongs to; required for it to have a roster. */
    /** Does each room in the workstation need its own roster? null until answered. */
    const [newUnitSeparateRosters, setNewUnitSeparateRosters] = useState<boolean | null>(null);
    const [newUnitRosterRooms, setNewUnitRosterRooms] = useState<string[]>(['']);
    /** Scheduling-only facilities never see bed management, so every new unit is a workstation. */
    const [schedulingOnly, setSchedulingOnly] = useState(false);
    const [layoutBlocks, setLayoutBlocks] = useState<Block[]>([]);
    const [showAddUnit, setShowAddUnit] = useState(false);
    const [units, setUnits] = useState<UnitItem[]>([]);
    const [unitsLoading, setUnitsLoading] = useState(false);
    /** False until the first units response, so the table doesn't flash its empty state. */
    const [unitsLoaded, setUnitsLoaded] = useState(false);
    const [addingUnit, setAddingUnit] = useState(false);
    const [unitsSearch, setUnitsSearch] = useState('');
    const [unitTypeFilter, setUnitTypeFilter] = useState('all');
    const [unitBuildingFilter, setUnitBuildingFilter] = useState('all');
    const [expandedUnits, setExpandedUnits] = useState<Set<string>>(() => new Set());
    const [rowMenu, setRowMenu] = useState<{ id: string; top: number; left: number; kind?: 'unit' | 'dept' } | null>(null);
    /** Other Departments: a department's details are open instead of the table. */
    const [deptOpen, setDeptOpen] = useState(false);
    /** Staff per unit id (anyone with the unit among their workstations); null until loaded. */
    const [staffCounts, setStaffCounts] = useState<Map<string, number> | null>(null);
    const [editingUnit, setEditingUnit] = useState<string | null>(null);
    const [unitDetailName, setUnitDetailName] = useState('');
    const [unitDetailDescription, setUnitDetailDescription] = useState('');
    const [unitDetailCode, setUnitDetailCode] = useState('');
    const [unitDetailType, setUnitDetailType] = useState('');
    const [unitDetailGender, setUnitDetailGender] = useState('');
    const [unitDetailBuilding, setUnitDetailBuilding] = useState('');
    const [unitDetailFloor, setUnitDetailFloor] = useState('');
    const [unitDetailHasInpatientBeds, setUnitDetailHasInpatientBeds] = useState(true);
    /** The setup question "Do the rooms here need separate rosters?", and the rooms, while editing. */
    const [unitDetailSeparateRosters, setUnitDetailSeparateRosters] = useState(false);
    const [unitDetailRooms, setUnitDetailRooms] = useState<RosterRoomDraft[]>([]);
    const [unitRoomsShowAll, setUnitRoomsShowAll] = useState(false);
    const [unitRoomFilter, setUnitRoomFilter] = useState('');
    const [unitDetailLoading, setUnitDetailLoading] = useState(false);
    const [savingUnitDetails, setSavingUnitDetails] = useState(false);
    const [deleteInProgress, setDeleteInProgress] = useState(false);
    const [loading, setLoading] = useState(true);
    const [deptSearch, setDeptSearch] = useState('');
    const [detailName, setDetailName] = useState('');
    const [detailDescription, setDetailDescription] = useState('');
    const [savingDeptDetails, setSavingDeptDetails] = useState(false);
    const [detailLoading, setDetailLoading] = useState(false);
    const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
    /** Moving between Primary Work Stations and Other Departments (backends with workstation_type). */
    const [moveTarget, setMoveTarget] = useState<MoveTarget | null>(null);
    const departmentsRef = useRef(departments);
    departmentsRef.current = departments;
    const unitsRef = useRef(units);
    unitsRef.current = units;

    const showToast = useCallback((msg: string) => {
        setToast(msg);
        setTimeout(() => setToast(null), 2500);
    }, []);

    // Newer backends tag each unit and department with workstation_type; older ones don't, and
    // then the old rules apply (every unit is primary; a department matching a unit is hidden).
    const hasWorkstationTypes = useMemo(
        () => units.some(u => u.workstation_type) || departments.some(d => d.workstation_type),
        [units, departments],
    );
    const primaryUnits = useMemo(
        () => (hasWorkstationTypes ? units.filter(u => u.workstation_type !== 'other') : units),
        [units, hasWorkstationTypes],
    );
    /** Units/wards moved to Other Departments: they stay units, with no roster. */
    const otherUnits = useMemo(
        () => (hasWorkstationTypes ? units.filter(u => u.workstation_type === 'other') : []),
        [units, hasWorkstationTypes],
    );
    const unitNameKeys = useMemo(() => new Set(primaryUnits.map(u => nameKey(u.name))), [primaryUnits]);
    const unitIds = useMemo(() => new Set(units.map(u => u.id)), [units]);
    /** Departments that aren't workstations (and, on older backends, don't share a unit's name). */
    const otherDepartments = useMemo(
        () => departments.filter(d => {
            if (d.workstation_type === 'other') return true;
            // A department that is a workstation is listed with the units. If GET /units leaves its
            // workstation out (a beds unit with no floor), keep it here rather than lose it.
            if (d.workstation_id && unitIds.has(d.workstation_id)) return false;
            return !unitNameKeys.has(nameKey(d.name));
        }),
        [departments, unitNameKeys, unitIds],
    );
    const filteredDepartments = useMemo(() => {
        const query = deptSearch.toLowerCase().trim();
        if (!query) return otherDepartments;
        return otherDepartments.filter(d =>
            d.name.toLowerCase().includes(query),
        );
    }, [otherDepartments, deptSearch]);
    const filteredOtherUnits = useMemo(() => {
        const query = deptSearch.toLowerCase().trim();
        return query ? otherUnits.filter(u => u.name.toLowerCase().includes(query)) : otherUnits;
    }, [otherUnits, deptSearch]);
    const otherTotal = otherDepartments.length + otherUnits.length;
    const otherShown = filteredDepartments.length + filteredOtherUnits.length;

    const filteredUnits = useMemo(() => {
        const q = unitsSearch.toLowerCase().trim();
        return primaryUnits.filter(u => {
            if (q && !u.name.toLowerCase().includes(q) && !optionalFromApi(u.code).toLowerCase().includes(q)) return false;
            if (unitTypeFilter === 'beds' && u.has_inpatient_beds === false) return false;
            if (unitTypeFilter === 'workstation' && u.has_inpatient_beds !== false) return false;
            if (unitBuildingFilter !== 'all' && unitBuildingName(u, layoutBlocks) !== unitBuildingFilter) return false;
            return true;
        });
    }, [primaryUnits, unitsSearch, unitTypeFilter, unitBuildingFilter, layoutBlocks]);
    const bedUnitCount = useMemo(() => primaryUnits.filter(u => u.has_inpatient_beds !== false).length, [primaryUnits]);
    const unitBuildingOptions = useMemo(() => {
        const names = new Set<string>();
        for (const u of primaryUnits) {
            const name = unitBuildingName(u, layoutBlocks);
            if (name) names.add(name);
        }
        if (unitBuildingFilter !== 'all') names.add(unitBuildingFilter);
        return [
            { label: 'All buildings', value: 'all' },
            ...[...names].sort((a, b) => a.localeCompare(b)).map(name => ({ label: name, value: name })),
        ];
    }, [primaryUnits, layoutBlocks, unitBuildingFilter]);
    const unitFiltersActive = Boolean(unitsSearch.trim()) || unitTypeFilter !== 'all' || unitBuildingFilter !== 'all';
    const clearUnitFilters = () => {
        setUnitsSearch('');
        setUnitTypeFilter('all');
        setUnitBuildingFilter('all');
    };
    const toggleUnitExpanded = (unitId: string) => {
        setExpandedUnits(prev => {
            const next = new Set(prev);
            if (next.has(unitId)) next.delete(unitId);
            else next.add(unitId);
            return next;
        });
    };
    const openUnit = (unitId: string) => {
        setRowMenu(null);
        setShowAddUnit(false);
        setEditingUnit(unitId);
        setActiveTab('units');
    };

    // A link from elsewhere (the back button in Scheduling → Schedulers) opens one unit or
    // department: /departments?unit={id} or ?department={id}. The query is dropped once read.
    useEffect(() => {
        const query = new URLSearchParams(window.location.search);
        const unitId = query.get('unit');
        const deptId = query.get('department');
        if (!unitId && !deptId) return;
        if (unitId) {
            setShowAddUnit(false);
            setEditingUnit(unitId);
            setActiveTab('units');
        } else if (deptId) {
            setActiveTab('departments');
            setEditingDept(deptId);
            setDeptOpen(true);
        }
        window.history.replaceState(null, '', window.location.pathname);
    }, []);

    // A menu from one section shouldn't stay open over the other.
    useEffect(() => { setRowMenu(null); }, [activeTab]);

    // Row menu is position: fixed, so close it whenever its anchor could move.
    useEffect(() => {
        if (!rowMenu) return;
        const close = () => setRowMenu(null);
        const onDown = (e: MouseEvent) => {
            const target = e.target as Element | null;
            if (target?.closest?.('.du-menu, .du-more')) return;
            close();
        };
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);
        window.addEventListener('scroll', close, true);
        window.addEventListener('resize', close);
        return () => {
            document.removeEventListener('mousedown', onDown);
            document.removeEventListener('keydown', onKey);
            window.removeEventListener('scroll', close, true);
            window.removeEventListener('resize', close);
        };
    }, [rowMenu]);

    // Staff column: the units API has no headcount, so count workstations across the staff list.
    useEffect(() => {
        let cancelled = false;
        const apply = (payload: unknown) => {
            const items = payload && typeof payload === 'object' ? (payload as { items?: unknown }).items : null;
            if (!Array.isArray(items)) return;
            const counts = new Map<string, number>();
            for (const row of items) {
                const ids = new Set(parseStaffWorkstations(row).map(w => w.id).filter(Boolean));
                for (const id of ids) counts.set(id, (counts.get(id) || 0) + 1);
            }
            setStaffCounts(counts);
        };
        apply(readCachedJson(STAFF_CACHE_LIST_KEY, DEPTS_PAGE_CACHE_TTL_MS));
        (async () => {
            try {
                const { ok, data } = await fetchAllStaffPayload({ credentials: 'include' });
                if (!cancelled && ok) apply(data);
            } catch { /* column stays "—" */ }
        })();
        return () => { cancelled = true; };
    }, []);
    const unitsPerDept = useMemo(() => {
        const counts = new Map<string, number>();
        for (const u of primaryUnits) {
            const id = String(u.department_id || '');
            if (id) counts.set(id, (counts.get(id) || 0) + 1);
        }
        return counts;
    }, [primaryUnits]);
    const selectedDepartmentUnits = useMemo(() => {
        if (!editingDept) return [];
        return primaryUnits.filter(u => String(u.department_id || '') === editingDept);
    }, [primaryUnits, editingDept]);
    const loadLayoutBlocks = useCallback(async (): Promise<Block[]> => {
        try {
            const url = await appendFacilityIdForProxy(`${API_ENDPOINTS.BLOCKS}?depth=full`);
            const res = await fetch(url, { credentials: 'include' });
            if (!res.ok) return [];
            const next = parseBlocks(await res.json()).filter(block => block.name.trim().toLowerCase() !== 'unassigned');
            setLayoutBlocks(next);
            return next;
        } catch {
            return [];
        }
    }, []);

    useEffect(() => {
        if (activeTab !== 'units') return;
        void loadLayoutBlocks();
    }, [activeTab, loadLayoutBlocks]);

    const fetchUnits = useCallback(async () => {
        setUnitsLoading(true);
        try {
            const res = await fetch('/api/proxy/units');
            if (res.ok) {
                const data = await res.json();
                setUnits(parseCareUnits(data));
            }
        } catch { /* ignore */ }
        setUnitsLoading(false);
        setUnitsLoaded(true);
    }, []);

    const fetchData = useCallback(async () => {
        try {
            const hRes = await fetch(DEPTS_CACHE_HOSPITAL);
            let facilityId = '';
            let hospitalJson: unknown = null;
            if (hRes.ok) {
                hospitalJson = await hRes.json();
                const h = hospitalJson as { id?: string };
                facilityId = h.id || '';
                setHospitalId(facilityId);
                writeCachedJson(DEPTS_CACHE_HOSPITAL, hospitalJson);
            }
            const deptUrl = facilityId
                ? `/api/proxy/departments?facility_id=${facilityId}`
                : '/api/proxy/departments';
            const dRes = await fetch(deptUrl);
            if (dRes.ok) {
                const d = await dRes.json();
                writeCachedJson(deptUrl, d);
                setDepartments(Array.isArray(d) ? d.map(normalizeDepartment) : []);
            }
            await fetchUnits();
        } catch { showToast('Failed to load departments'); }
        setLoading(false);
    }, [showToast, fetchUnits]);

    useLayoutEffect(() => {
        const hospitalJ = readCachedJson(DEPTS_CACHE_HOSPITAL, DEPTS_PAGE_CACHE_TTL_MS);
        if (!hospitalJ || typeof hospitalJ !== 'object') return;
        const fid = String((hospitalJ as Record<string, unknown>).id || '');
        const deptUrl = fid ? `/api/proxy/departments?facility_id=${fid}` : '/api/proxy/departments';
        const deptsJ = readCachedJson(deptUrl, DEPTS_PAGE_CACHE_TTL_MS);
        if (deptsJ == null) return;
        setHospitalId(fid);
        setDepartments(Array.isArray(deptsJ) ? deptsJ.map(normalizeDepartment) : []);
        setLoading(false);
    }, []);

    useEffect(() => { fetchData(); }, [fetchData]);

    // Keep a valid selection: first visible row, or none when list / filter is empty.
    useEffect(() => {
        if (loading) return;
        if (otherDepartments.length === 0) {
            setEditingDept(null);
            return;
        }
        if (filteredDepartments.length === 0) {
            setEditingDept(null);
            return;
        }
        if (!editingDept || !filteredDepartments.some(d => d.id === editingDept)) {
            setEditingDept(filteredDepartments[0].id);
        }
    }, [loading, otherDepartments.length, filteredDepartments, editingDept]);

    // Show list row immediately, then load full details from GET /departments/{id} (authoritative name/description).
    useEffect(() => {
        if (!editingDept) {
            setDetailName('');
            setDetailDescription('');
            setDetailLoading(false);
            return;
        }
        setNewUnitName('');
        setNewUnitDescription('');
        const local = departmentsRef.current.find(d => d.id === editingDept);
        if (local) {
            setDetailName(local.name);
            setDetailDescription(local.description || '');
        }
        const ac = new AbortController();
        let cancelled = false;
        setDetailLoading(true);
        (async () => {
            try {
                const res = await fetch(`/api/proxy/departments/${editingDept}`, { signal: ac.signal });
                if (!res.ok) throw new Error('bad status');
                const raw = (await res.json()) as Record<string, unknown>;
                if (cancelled) return;
                const normalized = normalizeDepartment(raw as Partial<Department>);
                setDetailName(normalized.name);
                setDetailDescription(normalized.description || '');
                setDepartments(prev => prev.map(d => {
                    if (d.id !== editingDept) return d;
                    return {
                        ...d,
                        name: normalized.name,
                        description: normalized.description,
                        floors: Array.isArray(raw.floors) ? normalized.floors : d.floors,
                        wards: Array.isArray(raw.wards) ? normalized.wards : d.wards,
                    };
                }));
            } catch (e) {
                const aborted = cancelled || (e instanceof Error && e.name === 'AbortError');
                if (aborted) return;
                const fallback = departmentsRef.current.find(d => d.id === editingDept);
                if (fallback) {
                    setDetailName(fallback.name);
                    setDetailDescription(fallback.description || '');
                } else {
                    setDetailName('');
                    setDetailDescription('');
                    showToast('Could not load department details');
                }
            } finally {
                if (!cancelled) setDetailLoading(false);
            }
        })();
        return () => {
            cancelled = true;
            ac.abort();
        };
    }, [editingDept, showToast, fetchUnits]);

    const applyUnitDetail = (
        unit: Partial<UnitItem>,
        blocks: Block[] = layoutBlocks,
    ) => {
        setUnitDetailName(unit.name || '');
        setUnitDetailDescription(unit.description || '');
        setUnitDetailCode(optionalFromApi(unit.code));
        setUnitDetailType(optionalFromApi(unit.type));
        setUnitDetailGender(unit.gender_restriction || '');
        setUnitDetailHasInpatientBeds(unit.has_inpatient_beds !== false);
        setUnitDetailSeparateRosters(unit.separate_room_rosters === true);
        setUnitDetailRooms(rosterRoomDrafts(unit));
        const loc = locationFromUnit({
            block_id: unit.block_id,
            block_name: unit.block_name,
            floor_id: unit.floor_id,
            floor_name: unit.floor_name,
        }, blocks);
        setUnitDetailBuilding(loc.building);
        setUnitDetailFloor(loc.floor);
    };

    useEffect(() => {
        if (!editingUnit) {
            applyUnitDetail({});
            setUnitDetailLoading(false);
            return;
        }
        setUnitRoomsShowAll(false);
        setUnitRoomFilter('');
        const local = unitsRef.current.find(u => u.id === editingUnit);
        if (local) applyUnitDetail(local);
        const ac = new AbortController();
        let cancelled = false;
        setUnitDetailLoading(true);
        (async () => {
            try {
                const res = await fetch(`/api/proxy/units/${editingUnit}`, { signal: ac.signal });
                if (!res.ok) throw new Error('bad status');
                const parsed = parseCareUnit(await res.json());
                if (cancelled || !parsed) return;
                applyUnitDetail(parsed);
                setUnits(prev => prev.map(u => (u.id === editingUnit ? { ...u, ...parsed, name: parsed.name || u.name } : u)));
            } catch (e) {
                const aborted = cancelled || (e instanceof Error && e.name === 'AbortError');
                if (aborted) return;
                const fallback = unitsRef.current.find(u => u.id === editingUnit);
                if (fallback) applyUnitDetail(fallback);
                else {
                    applyUnitDetail({});
                    showToast('Could not load unit details');
                }
            } finally {
                if (!cancelled) setUnitDetailLoading(false);
            }
        })();
        return () => {
            cancelled = true;
            ac.abort();
        };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- hydrate fields when the selected unit changes
    }, [editingUnit, showToast]);

    useEffect(() => {
        if (!editingUnit || layoutBlocks.length === 0) return;
        const unit = unitsRef.current.find(u => u.id === editingUnit);
        if (!unit) return;
        const loc = locationFromUnit(unit, layoutBlocks);
        if (loc.building) {
            setUnitDetailBuilding(prev => (
                !prev || prev.trim().toLowerCase() === (unit.block_name || '').trim().toLowerCase() ? loc.building : prev
            ));
        }
        if (loc.floor) setUnitDetailFloor(prev => prev || loc.floor);
    }, [editingUnit, layoutBlocks]);

    // The sidebar loads the facility product and publishes it; follow the cache and live changes.
    useEffect(() => {
        setSchedulingOnly(readCachedFacilityProduct() === 'scheduling_only');
        const onProduct = (e: Event) => setSchedulingOnly((e as CustomEvent<FacilityProduct>).detail === 'scheduling_only');
        window.addEventListener(FACILITY_PRODUCT_EVENT, onProduct);
        return () => window.removeEventListener(FACILITY_PRODUCT_EVENT, onProduct);
    }, []);

    /** "Neither" (no beds, no roster): it goes under Other Departments as a plain department. */
    const newUnitIsOther = newUnitHasInpatientBeds === 'other';
    /** Scheduling-only facilities have no beds option: a unit there is always roster only. */
    const newUnitBedsAnswer: boolean | null = newUnitHasInpatientBeds === null || newUnitHasInpatientBeds === 'other'
        ? null
        : schedulingOnly ? false : newUnitHasInpatientBeds;
    const newUnitRoomNames = newUnitRosterRooms.map(room => room.trim()).filter(Boolean);
    const newUnitRostersReady = newUnitSeparateRosters === false
        || (newUnitSeparateRosters === true && newUnitRoomNames.length >= MIN_SEPARATE_ROSTER_ROOMS);
    const newUnitReady = (newUnitIsOther && !!newUnitName.trim()) || !!newUnitName.trim()
        && newUnitBedsAnswer !== null
        && (newUnitBedsAnswer === false || (!!newUnitBuilding.trim() && !!newUnitFloor.trim()))
        && newUnitRostersReady;

    /** Adds an empty room row after `index` (or at the end) and puts the cursor in it. */
    const addRosterRoomRow = (index?: number) => {
        const at = index === undefined ? newUnitRosterRooms.length : index + 1;
        setNewUnitRosterRooms(prev => [...prev.slice(0, at), '', ...prev.slice(at)]);
        requestAnimationFrame(() => {
            document.querySelector<HTMLInputElement>(`[data-roster-room="${at}"]`)?.focus();
        });
    };

    const resetNewUnitForm = () => {
        setNewUnitName('');
        setNewUnitDescription('');
        setNewUnitCode('');
        setNewUnitType('');
        setNewUnitGender('');
        setNewUnitBuilding('');
        setNewUnitFloor('');
        setNewUnitHasInpatientBeds(null);
        setNewUnitRosterRooms(['']);
        setNewUnitSeparateRosters(null);
        setNewUnitFromDeptId('');
    };

    /** Opens the add form for an Other Departments entry, keeping its name, to make it a workstation. */
    /** Move a unit to the other section. Older backends: the old delete-and-recreate move to Other. */
    const moveUnit = (unit: UnitItem) => {
        setRowMenu(null);
        if (!hasWorkstationTypes) {
            setPendingDelete({ kind: 'move-to-other', id: unit.id, label: unit.name });
            return;
        }
        setMoveTarget({
            kind: 'unit',
            id: unit.id,
            name: unit.name,
            to: unit.workstation_type === 'other' ? 'primary' : 'other',
            hasBeds: unit.bed_count > 0,
        });
    };

    const moveDeptToPrimary = (dept: Department) => {
        setRowMenu(null);
        if (!hasWorkstationTypes) {
            startMoveToPrimary(dept);
            return;
        }
        setMoveTarget({ kind: 'dept', id: dept.id, name: dept.name, to: 'primary' });
    };

    const handleMoved = async ({ target, type, rosterDeleted }: MoveResult) => {
        setMoveTarget(null);
        const shifts = rosterDeleted?.shifts || 0;
        showToast(type === 'other'
            ? `${target.name} moved to Other Departments${shifts > 0 ? `; ${shifts.toLocaleString()} shift${shifts === 1 ? '' : 's'} deleted` : ''}`
            : `${target.name} moved to Primary Work Stations`);
        if (type === 'other') setEditingUnit(null);
        setActiveTab(type === 'other' ? 'departments' : 'units');
        await fetchData();
    };

    const startMoveToPrimary = (dept: Department) => {
        resetNewUnitForm();
        setNewUnitName(dept.name);
        setNewUnitDescription((dept.description || '').slice(0, UNIT_DESCRIPTION_MAX_LENGTH));
        setNewUnitFromDeptId(dept.id);
        setEditingUnit(null);
        setActiveTab('units');
        setShowAddUnit(true);
    };

    const openAddForm = () => {
        resetNewUnitForm();
        setEditingUnit(null);
        setActiveTab('units');
        setShowAddUnit(true);
    };

    /** Back from the add form or a unit's details to the units table. */
    const closeUnitDetail = () => {
        if (showAddUnit) resetNewUnitForm();
        setShowAddUnit(false);
        setEditingUnit(null);
    };

    const savedBuildings = useMemo(
        () => layoutBlocks.filter(block => block.name.trim().toLowerCase() !== 'unassigned'),
        [layoutBlocks],
    );
    const selectedBuilding = savedBuildings.find(block => (
        block.id === newUnitBuilding
        || block.name.trim().toLowerCase() === newUnitBuilding.trim().toLowerCase()
    )) || null;
    const selectedEditBuilding = savedBuildings.find(block => (
        block.id === unitDetailBuilding
        || block.name.trim().toLowerCase() === unitDetailBuilding.trim().toLowerCase()
    )) || null;
    const editBuildingFloorOptions = useMemo(
        () => floorSelectOptions(selectedEditBuilding, unitDetailFloor),
        [selectedEditBuilding, unitDetailFloor],
    );
    const buildingFloorOptions = useMemo(() => {
        const options = floorSelectOptions(selectedBuilding, newUnitFloor);
        const typed = newUnitFloor.trim();
        if (typed && !options.some(option => option.value.toLowerCase() === typed.toLowerCase())) {
            return [{ label: typed, value: typed }, ...options];
        }
        return options;
    }, [selectedBuilding, newUnitFloor]);

    const updateDepartmentDetails = async () => {
        const d = departments.find(x => x.id === editingDept);
        if (!d) return;
        const trimmedName = detailName.trim();
        if (!trimmedName) {
            showToast('Department name is required');
            return;
        }
        if (trimmedName.length > DEPARTMENT_NAME_MAX_LENGTH) {
            showToast(`Department name must be ${DEPARTMENT_NAME_MAX_LENGTH} characters or fewer`);
            return;
        }
        if (detailDescription.length > DEPARTMENT_DESCRIPTION_MAX_LENGTH) {
            showToast(`Description must be ${DEPARTMENT_DESCRIPTION_MAX_LENGTH} characters or fewer`);
            return;
        }
        const descTrimmed = detailDescription.trim();
        setSavingDeptDetails(true);
        try {
            const res = await fetch(`/api/proxy/departments/${d.id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: trimmedName,
                    description: descTrimmed,
                    number_of_floors: d.number_of_floors,
                    number_of_wards: d.wards.length,
                }),
            });
            const rawText = await res.text();
            let payload: Record<string, unknown> = {};
            if (rawText) {
                try {
                    payload = JSON.parse(rawText) as Record<string, unknown>;
                } catch {
                    if (!res.ok) {
                        showToast('Failed to update department');
                        return;
                    }
                }
            }
            if (!res.ok) {
                const msg = typeof payload.error === 'string' ? payload.error : typeof payload.detail === 'string' ? payload.detail : 'Failed to update department';
                showToast(msg);
                return;
            }
            const body = Object.keys(payload).length > 0 ? payload : { name: trimmedName, description: descTrimmed };
            const merged = {
                ...d,
                ...body,
                wards: Array.isArray(body.wards) ? body.wards as WardItem[] : d.wards,
            };
            const updated = normalizeDepartment(merged);
            setDepartments(prev => prev.map(x => (x.id === d.id ? updated : x)));
            setDetailName(updated.name);
            setDetailDescription(updated.description || '');
            showToast('Department updated');
        } catch {
            showToast('Failed to update department');
        } finally {
            setSavingDeptDetails(false);
        }
    };

    const removeDepartment = async (id: string) => {
        const dept = departments.find(d => d.id === id);
        try {
            const res = await fetch(`/api/proxy/departments/${id}`, { method: 'DELETE' });
            if (res.ok) {
                setDepartments(prev => prev.filter(d => d.id !== id));
                showToast(`${dept?.name} removed`);
                if (editingDept === id) setEditingDept(null);
            }
        } catch { showToast('Failed to remove department'); }
    };

    /** "Neither": a plain department, listed under Other Departments. */
    const addOtherDepartment = async (name: string) => {
        if (departments.some(d => nameKey(d.name) === nameKey(name))) {
            showToast(`${name} is already under Other Departments`);
            return;
        }
        const description = newUnitDescription.trim().slice(0, DEPARTMENT_DESCRIPTION_MAX_LENGTH);
        setAddingUnit(true);
        try {
            const res = await fetch('/api/proxy/departments', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                // New departments default to a roster_only workstation; this one is an Other department.
                body: JSON.stringify({
                    name, description, facility_id: hospitalId || '',
                    ...(hasWorkstationTypes ? { workstation_type: 'other' } : {}),
                }),
            });
            const raw = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(apiError(raw, 'Failed to add department'));
            const dept = normalizeDepartment(raw);
            setDepartments(prev => [...prev, dept]);
            resetNewUnitForm();
            setShowAddUnit(false);
            setActiveTab('departments');
            if (dept.id) { setEditingDept(dept.id); setDeptOpen(false); }
            showToast(`${name} added to Other Departments`);
        } catch (err) {
            showToast(err instanceof Error ? err.message : 'Failed to add department');
        } finally {
            setAddingUnit(false);
        }
    };

    const addUnit = async () => {
        const name = newUnitName.trim();
        if (!name) return;
        if (name.length > DEPARTMENT_NAME_MAX_LENGTH) {
            showToast(`Name must be ${DEPARTMENT_NAME_MAX_LENGTH} characters or fewer`);
            return;
        }
        if (units.some(u => nameKey(u.name) === nameKey(name))) {
            showToast(`${name} is already under Primary Work Stations`);
            return;
        }
        if (newUnitIsOther) {
            await addOtherDepartment(name);
            return;
        }
        if (newUnitDescription.length > UNIT_DESCRIPTION_MAX_LENGTH) {
            showToast(`Description must be ${UNIT_DESCRIPTION_MAX_LENGTH} characters or fewer`);
            return;
        }
        const hasBeds = newUnitBedsAnswer;
        if (hasBeds === null) {
            showToast('Choose inpatient beds, roster only, or neither');
            return;
        }
        if (hasBeds && !newUnitBuilding.trim()) {
            showToast('Building / block is required');
            return;
        }
        if (hasBeds && !newUnitFloor.trim()) {
            showToast('Floor is required');
            return;
        }
        if (newUnitSeparateRosters === null) {
            showToast('Say whether each room needs its own roster');
            return;
        }
        if (newUnitSeparateRosters && newUnitRoomNames.length < MIN_SEPARATE_ROSTER_ROOMS) {
            showToast(`Add at least ${MIN_SEPARATE_ROSTER_ROOMS} rooms, or choose one roster for the whole workstation`);
            return;
        }
        // Keep the link to a department of the same name (always the case when moving one here),
        // which also takes it off Other Departments.
        const linkedDeptId = newUnitFromDeptId
            || departments.find(d => nameKey(d.name) === nameKey(name))?.id
            || '';
        const rosterFields = {
            ...unitRoomsForApi(newUnitSeparateRosters === true, newUnitRoomNames),
            ...(linkedDeptId ? { department_id: linkedDeptId } : {}),
        };
        setAddingUnit(true);
        try {
            const postJson = async (path: string, body: Record<string, unknown>) => {
                const url = await appendFacilityIdForProxy(path);
                const res = await fetch(url, {
                    method: 'POST',
                    credentials: 'include',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(body),
                });
                const raw = await res.json().catch(() => ({}));
                return { res, raw };
            };

            if (!hasBeds) {
                // Workstation only: no building or floor, just what rostering needs.
                const { res, raw } = await postJson(API_ENDPOINTS.UNITS, {
                    name,
                    facility_id: hospitalId || '',
                    has_inpatient_beds: false,
                    ...rosterFields,
                });
                if (!res.ok) throw new Error(apiError(raw, 'Failed to add workstation'));
                const rec = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
                const created = parseCareUnit(raw) || parseCareUnit(rec.unit) || parseCareUnit(rec.ward) || parseCareUnit(rec.data);
                const missingRooms = created && newUnitSeparateRosters ? await ensureUnitRooms(created.id, newUnitRoomNames) : [];
                if (missingRooms.length) showToast(`Saved, but couldn't add: ${missingRooms.join(', ')}`);
                await fetchUnits();
                if (created) setEditingUnit(created.id);
                if (!missingRooms.length) showToast(`Workstation "${name}" added`);
                resetNewUnitForm();
                setShowAddUnit(false);
                setAddingUnit(false);
                return;
            }

            let blockId = savedBuildings.find(block => block.id === newUnitBuilding)?.id || '';
            if (!blockId) {
                const named = savedBuildings.find(block => block.name.trim().toLowerCase() === newUnitBuilding.trim().toLowerCase());
                blockId = named?.id || '';
            }
            if (!blockId) {
                const { res, raw } = await postJson(API_ENDPOINTS.BLOCKS, { name: newUnitBuilding.trim() });
                blockId = createdId(raw, 'block');
                if (!blockId && (res.status === 409 || /already exists/i.test(apiError(raw, '')))) {
                    const refreshed = await loadLayoutBlocks();
                    blockId = refreshed.find(block => block.name.trim().toLowerCase() === newUnitBuilding.trim().toLowerCase())?.id || '';
                }
                if (!res.ok && !blockId) throw new Error(apiError(raw, 'Failed to add building'));
                if (!blockId) throw new Error('Building was created, but its id could not be read');
            }

            const knownBlocks = layoutBlocks.some(block => block.id === blockId) ? layoutBlocks : await loadLayoutBlocks();
            const parent = knownBlocks.find(block => block.id === blockId);
            let floorId = (parent?.floors || []).find(floor => (
                !isHiddenFloor(floor.name) && floor.name.trim().toLowerCase() === newUnitFloor.trim().toLowerCase()
            ))?.id || '';
            if (!floorId) {
                const { res, raw } = await postJson(API_ENDPOINTS.BLOCK_FLOORS(blockId), { name: newUnitFloor.trim() });
                floorId = createdId(raw, 'floor');
                if (!floorId && (res.status === 409 || /already exists/i.test(apiError(raw, '')))) {
                    const refreshed = await loadLayoutBlocks();
                    floorId = refreshed
                        .find(block => block.id === blockId)?.floors
                        .find(floor => floor.name.trim().toLowerCase() === newUnitFloor.trim().toLowerCase())?.id || '';
                }
                if (!res.ok && !floorId) throw new Error(apiError(raw, 'Failed to add floor'));
                if (!floorId) throw new Error('Floor was created, but its id could not be read');
            }

            const unitType = newUnitType.trim();
            const { res, raw } = await postJson(API_ENDPOINTS.FLOOR_WARDS(floorId), {
                name,
                description: newUnitDescription.trim(),
                floor_id: floorId,
                facility_id: hospitalId || '',
                has_inpatient_beds: true,
                ...rosterFields,
                ...(newUnitCode.trim() ? { code: newUnitCode.trim() } : {}),
                ...(unitType ? { type: unitType } : {}),
                ...(newUnitGender ? { gender_restriction: newUnitGender } : {}),
            });
            if (!res.ok) throw new Error(apiError(raw, 'Failed to add unit/workstation'));
            const rec = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
            const created = parseCareUnit(raw) || parseCareUnit(rec.unit) || parseCareUnit(rec.ward) || parseCareUnit(rec.data);
            const missingRooms = created && newUnitSeparateRosters ? await ensureUnitRooms(created.id, newUnitRoomNames) : [];
            if (missingRooms.length) showToast(`Saved, but couldn't add: ${missingRooms.join(', ')}`);
            await fetchUnits();
            if (created) setEditingUnit(created.id);
            if (!missingRooms.length) showToast(`Unit "${name}" added`);
            resetNewUnitForm();
            setShowAddUnit(false);
            void loadLayoutBlocks();
        } catch (err) {
            showToast(err instanceof Error ? err.message : 'Failed to add unit/workstation');
        }
        setAddingUnit(false);
    };

    const removeUnit = useCallback(async (unitId: string): Promise<boolean> => {
        const unit = unitsRef.current.find(u => u.id === unitId);
        try {
            // Cascade rooms/beds; plain DELETE /units/{id} rejects when rooms remain.
            const res = await fetch(API_ENDPOINTS.UNIT_CONTENTS(unitId), { method: 'DELETE' });
            if (res.ok || res.status === 204) {
                setUnits(prev => prev.filter(u => u.id !== unitId));
                showToast(`${unit?.name || 'Unit'} deleted`);
                setEditingUnit(prev => (prev === unitId ? null : prev));
                return true;
            }
            const err = await res.json().catch(() => ({}));
            showToast(hierarchyApiMessage(err, 'Failed to delete unit'));
        } catch {
            showToast('Failed to delete unit');
        }
        return false;
    }, [showToast]);

    const updateUnitDetails = async () => {
        const u = units.find(x => x.id === editingUnit);
        if (!u) return;
        const trimmedName = unitDetailName.trim();
        if (!trimmedName) {
            showToast('Unit name is required');
            return;
        }
        if (trimmedName.length > DEPARTMENT_NAME_MAX_LENGTH) {
            showToast(`Unit name must be ${DEPARTMENT_NAME_MAX_LENGTH} characters or fewer`);
            return;
        }
        if (unitDetailDescription.length > UNIT_DESCRIPTION_MAX_LENGTH) {
            showToast(`Description must be ${UNIT_DESCRIPTION_MAX_LENGTH} characters or fewer`);
            return;
        }
        if (!unitDetailBuilding.trim()) {
            showToast('Building is required');
            return;
        }
        if (!unitDetailFloor.trim()) {
            showToast('Floor is required');
            return;
        }
        const keptRooms = unitDetailRooms.filter(room => !room.remove && room.name.trim());
        if (unitDetailSeparateRosters) {
            if (keptRooms.length < MIN_SEPARATE_ROSTER_ROOMS) {
                showToast(`List at least ${MIN_SEPARATE_ROSTER_ROOMS} rooms, or choose No for separate rosters`);
                return;
            }
            const seen = new Set<string>();
            for (const room of keptRooms) {
                const key = room.name.trim().toLowerCase();
                if (seen.has(key)) {
                    showToast(`Room "${room.name.trim()}" is listed twice`);
                    return;
                }
                seen.add(key);
            }
        }
        const descTrimmed = unitDetailDescription.trim();
        setSavingUnitDetails(true);
        try {
            const postJson = async (path: string, body: Record<string, unknown>) => {
                const url = await appendFacilityIdForProxy(path);
                const res = await fetch(url, {
                    method: 'POST',
                    credentials: 'include',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(body),
                });
                const raw = await res.json().catch(() => ({}));
                return { res, raw };
            };

            let blockId = savedBuildings.find(block => block.id === unitDetailBuilding)?.id || '';
            if (!blockId) {
                const named = savedBuildings.find(block => block.name.trim().toLowerCase() === unitDetailBuilding.trim().toLowerCase());
                blockId = named?.id || '';
            }
            if (!blockId) {
                const { res, raw } = await postJson(API_ENDPOINTS.BLOCKS, { name: unitDetailBuilding.trim() });
                blockId = createdId(raw, 'block');
                if (!blockId && (res.status === 409 || /already exists/i.test(apiError(raw, '')))) {
                    const refreshed = await loadLayoutBlocks();
                    blockId = refreshed.find(block => block.name.trim().toLowerCase() === unitDetailBuilding.trim().toLowerCase())?.id || '';
                }
                if (!res.ok && !blockId) throw new Error(apiError(raw, 'Failed to add building'));
                if (!blockId) throw new Error('Building was created, but its id could not be read');
            }

            const knownBlocks = layoutBlocks.some(block => block.id === blockId) ? layoutBlocks : await loadLayoutBlocks();
            const parent = knownBlocks.find(block => block.id === blockId);
            let floorId = (parent?.floors || []).find(floor => (
                !isHiddenFloor(floor.name) && floor.name.trim().toLowerCase() === unitDetailFloor.trim().toLowerCase()
            ))?.id || '';
            if (!floorId) {
                const { res, raw } = await postJson(API_ENDPOINTS.BLOCK_FLOORS(blockId), { name: unitDetailFloor.trim() });
                floorId = createdId(raw, 'floor');
                if (!floorId && (res.status === 409 || /already exists/i.test(apiError(raw, '')))) {
                    const refreshed = await loadLayoutBlocks();
                    floorId = refreshed
                        .find(block => block.id === blockId)?.floors
                        .find(floor => floor.name.trim().toLowerCase() === unitDetailFloor.trim().toLowerCase())?.id || '';
                }
                if (!res.ok && !floorId) throw new Error(apiError(raw, 'Failed to add floor'));
                if (!floorId) throw new Error('Floor was created, but its id could not be read');
            }

            const res = await fetch(`/api/proxy/units/${u.id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: trimmedName,
                    description: descTrimmed,
                    code: optionalForApi(unitDetailCode),
                    type: optionalForApi(unitDetailType),
                    gender_restriction: unitDetailGender,
                    floor_id: floorId,
                    has_inpatient_beds: unitDetailHasInpatientBeds,
                    // Sent only when the answer changed, so an ordinary edit sends what it always has.
                    ...(unitDetailSeparateRosters !== (u.separate_room_rosters === true)
                        ? { separate_room_rosters: unitDetailSeparateRosters }
                        : {}),
                    ...(u.department_id ? { department_id: u.department_id } : {}),
                }),
            });
            const rawText = await res.text();
            let payload: Record<string, unknown> = {};
            if (rawText) {
                try {
                    payload = JSON.parse(rawText) as Record<string, unknown>;
                } catch {
                    if (!res.ok) {
                        showToast('Failed to update unit');
                        return;
                    }
                }
            }
            if (!res.ok) {
                const msg = typeof payload.error === 'string' ? payload.error : typeof payload.detail === 'string' ? payload.detail : 'Failed to update unit';
                showToast(msg);
                return;
            }
            const body = Object.keys(payload).length > 0 ? payload : { name: trimmedName, description: descTrimmed };
            const parsed = parseCareUnit(body);
            const updatedName = (parsed?.name || String(body.name || trimmedName)).trim();
            const updatedDesc = parsed?.description ?? (typeof body.description === 'string' ? body.description : descTrimmed);
            const updatedCode = optionalFromApi(parsed?.code ?? (typeof body.code === 'string' ? body.code : unitDetailCode));
            const updatedType = optionalFromApi(parsed?.type ?? (typeof body.type === 'string' ? body.type : unitDetailType));
            const updatedGender = parsed?.gender_restriction
                ?? (typeof body.gender_restriction === 'string' ? body.gender_restriction : unitDetailGender);
            const blockName = parent?.name
                || knownBlocks.find(block => block.id === blockId)?.name
                || unitDetailBuilding.trim();
            const floorName = unitDetailFloor.trim();
            setUnits(prev => prev.map(x => {
                if (x.id !== u.id) return x;
                if (parsed) {
                    const responseHasRooms = Array.isArray(body.rooms);
                    return {
                        ...x,
                        ...parsed,
                        name: updatedName || x.name,
                        description: updatedDesc,
                        code: updatedCode,
                        type: updatedType,
                        gender_restriction: updatedGender,
                        has_inpatient_beds: parsed.has_inpatient_beds,
                        block_id: parsed.block_id || blockId,
                        block_name: parsed.block_name || blockName,
                        floor_id: parsed.floor_id || floorId,
                        floor_name: parsed.floor_name || floorName,
                        department_name: parsed.department_name
                            || departments.find(dept => dept.id === (parsed.department_id || x.department_id))?.name
                            || x.department_name,
                        rooms: responseHasRooms ? parsed.rooms : x.rooms,
                        room_count: responseHasRooms ? parsed.room_count : x.room_count,
                        bed_count: responseHasRooms || 'total' in body || 'bed_count' in body ? parsed.bed_count : x.bed_count,
                        available_count: responseHasRooms || 'available' in body || 'available_count' in body ? parsed.available_count : x.available_count,
                        occupied_count: responseHasRooms || 'occupied' in body || 'occupied_count' in body ? parsed.occupied_count : x.occupied_count,
                        blocked_count: responseHasRooms || 'blocked' in body || 'blocked_count' in body ? parsed.blocked_count : x.blocked_count,
                    };
                }
                return {
                    ...x,
                    name: updatedName,
                    description: updatedDesc,
                    code: updatedCode,
                    type: updatedType,
                    gender_restriction: updatedGender,
                    has_inpatient_beds: unitDetailHasInpatientBeds,
                    block_id: blockId,
                    block_name: blockName,
                    floor_id: floorId,
                    floor_name: floorName,
                };
            }));
            setUnitDetailName(updatedName);
            setUnitDetailDescription(updatedDesc);
            setUnitDetailCode(updatedCode);
            setUnitDetailType(updatedType);
            setUnitDetailGender(updatedGender);
            setUnitDetailHasInpatientBeds(
                parsed?.has_inpatient_beds
                ?? (typeof body.has_inpatient_beds === 'boolean' ? body.has_inpatient_beds : unitDetailHasInpatientBeds),
            );
            setUnitDetailBuilding(blockId);
            setUnitDetailFloor(floorName);

            // Rooms: only touched while each room has its own roster.
            const roomProblems: string[] = [];
            if (unitDetailSeparateRosters) {
                for (const room of unitDetailRooms) {
                    const name = room.name.trim();
                    try {
                        if (room.id && room.remove) {
                            const del = await fetch(API_ENDPOINTS.ROOM(room.id), { method: 'DELETE', credentials: 'include' });
                            if (!del.ok && del.status !== 404) roomProblems.push(`remove ${room.original}`);
                        } else if (room.id && name && name !== room.original) {
                            const put = await fetch(API_ENDPOINTS.ROOM(room.id), {
                                method: 'PUT',
                                credentials: 'include',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ number: name }),
                            });
                            if (!put.ok) roomProblems.push(`rename ${room.original}`);
                        }
                    } catch {
                        roomProblems.push(room.remove ? `remove ${room.original}` : `rename ${room.original}`);
                    }
                }
                const added = unitDetailRooms.filter(room => !room.id && !room.remove && room.name.trim()).map(room => room.name.trim());
                for (const name of await ensureUnitRooms(u.id, added)) roomProblems.push(`add ${name}`);
            }
            // Read the unit back so the form and the table show what was actually saved.
            try {
                const fresh = await fetch(`/api/proxy/units/${u.id}`, { credentials: 'include' });
                const freshUnit = fresh.ok ? parseCareUnit(await fresh.json()) : null;
                if (freshUnit) {
                    setUnits(prev => prev.map(x => (x.id === u.id ? { ...x, ...freshUnit } : x)));
                    setUnitDetailSeparateRosters(freshUnit.separate_room_rosters === true);
                    setUnitDetailRooms(rosterRoomDrafts(freshUnit));
                } else {
                    setUnits(prev => prev.map(x => (x.id === u.id ? { ...x, separate_room_rosters: unitDetailSeparateRosters } : x)));
                }
            } catch { /* the saved values stay on screen */ }
            if (roomProblems.length) {
                showToast(`Saved, but some rooms could not be changed: ${roomProblems.join(', ')}`);
                void loadLayoutBlocks();
                return;
            }
            showToast('Unit/workstation updated');
            void loadLayoutBlocks();
        } catch (err) {
            showToast(err instanceof Error ? err.message : 'Failed to update unit');
        } finally {
            setSavingUnitDetails(false);
        }
    };

    /**
     * Primary Work Stations -> Other Departments. The API has no "convert", so this makes sure a
     * department of the same name exists, then deletes the unit (its rooms, beds and rosters).
     */
    const moveUnitToOther = useCallback(async (unitId: string): Promise<boolean> => {
        const unit = unitsRef.current.find(u => u.id === unitId);
        if (!unit) return false;
        let dept = departments.find(d => nameKey(d.name) === nameKey(unit.name));
        if (!dept) {
            try {
                const description = typeof unit.description === 'string' ? unit.description.trim().slice(0, DEPARTMENT_DESCRIPTION_MAX_LENGTH) : '';
                const res = await fetch('/api/proxy/departments', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ name: unit.name, description, facility_id: hospitalId || '' }),
                });
                const raw = await res.json().catch(() => ({}));
                if (!res.ok) {
                    showToast(apiError(raw, 'Failed to add it to Other Departments'));
                    return false;
                }
                const created = normalizeDepartment(raw);
                dept = created;
                setDepartments(prev => [...prev, created]);
            } catch {
                showToast('Failed to add it to Other Departments');
                return false;
            }
        }
        if (!(await removeUnit(unitId))) return false;
        showToast(`${unit.name} moved to Other Departments`);
        setActiveTab('departments');
        if (dept.id) { setEditingDept(dept.id); setDeptOpen(true); }
        return true;
    }, [departments, hospitalId, removeUnit, showToast]);

    const confirmPendingDelete = useCallback(async () => {
        const pending = pendingDelete;
        if (!pending || deleteInProgress) return;
        setDeleteInProgress(true);
        try {
            if (pending.kind === 'department') {
                await removeDepartment(pending.id);
            } else if (pending.kind === 'move-to-other') {
                if (!(await moveUnitToOther(pending.id))) return;
            } else {
                const ok = await removeUnit(pending.id);
                if (!ok) return;
            }
            setPendingDelete(null);
        } finally {
            setDeleteInProgress(false);
        }
    }, [pendingDelete, deleteInProgress, removeUnit, moveUnitToOther]);

    /** Helix API has no POST /departments/{id}/floors — floor count is updated incrementally on the department (PUT). */
    const putDepartmentFloorCount = async (deptId: string, nextCount: number): Promise<boolean> => {
        const d = departments.find(x => x.id === deptId);
        if (!d) return false;
        const n = Math.max(0, Math.floor(nextCount));
        try {
            const res = await fetch(`/api/proxy/departments/${deptId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: d.name,
                    description: d.description || '',
                    number_of_floors: n,
                    number_of_wards: d.wards.length,
                }),
            });
            const rawText = await res.text();
            let payload: Record<string, unknown> = {};
            if (rawText) {
                try {
                    payload = JSON.parse(rawText) as Record<string, unknown>;
                } catch {
                    if (!res.ok) {
                        showToast('Failed to update floors');
                        return false;
                    }
                }
            }
            if (!res.ok) {
                const msg = typeof payload.error === 'string' ? payload.error : typeof payload.detail === 'string' ? payload.detail : 'Failed to update floors';
                showToast(msg);
                return false;
            }

            // Keep the local floor chips in sync with the updated count so
            // repeated "Add floor" clicks actually show additional floors.
            const currentFloors = Array.isArray(d.floors) ? d.floors as FloorItem[] : [];
            let nextFloors: FloorItem[] = currentFloors;
            if (currentFloors.length !== n) {
                if (currentFloors.length > n) {
                    nextFloors = currentFloors.slice(0, n);
                } else {
                    const baseId = String(d.id || 'dept');
                    const extra: FloorItem[] = [];
                    for (let i = currentFloors.length; i < n; i += 1) {
                        const labelIndex = i + 1;
                        extra.push({
                            id: `${baseId}-floor-${labelIndex}`,
                            name: `Floor ${labelIndex}`,
                        });
                    }
                    nextFloors = [...currentFloors, ...extra];
                }
            }

            const merged = {
                ...d,
                ...payload,
                number_of_floors: n,
                floors: nextFloors,
                wards: Array.isArray(payload.wards) ? (payload.wards as WardItem[]) : d.wards,
            };
            const updated = normalizeDepartment(merged as Partial<Department> & Record<string, unknown>);
            setDepartments(prev => prev.map(x => (x.id === deptId ? updated : x)));
            return true;
        } catch {
            showToast('Failed to update floors');
            return false;
        }
    };

    const addFloor = async (deptId: string) => {
        const d = departments.find(x => x.id === deptId);
        if (!d) return;
        const ok = await putDepartmentFloorCount(deptId, d.number_of_floors + 1);
        if (ok) showToast('Floor added');
    };

    const removeFloor = async (deptId: string) => {
        const d = departments.find(x => x.id === deptId);
        if (!d || d.number_of_floors <= 0) return;
        const ok = await putDepartmentFloorCount(deptId, d.number_of_floors - 1);
        if (ok) showToast('Floor removed');
    };

    const editDept = departments.find(d => d.id === editingDept);
    const editUnit = units.find(u => u.id === editingUnit);
    const deptDetailsDirty = Boolean(
        editDept
        && (detailName.trim() !== editDept.name
            || detailDescription.trim() !== (editDept.description || '').trim()),
    );
    const editUnitLocation = editUnit ? locationFromUnit(editUnit, layoutBlocks) : { building: '', floor: '' };
    const buildingKey = (value: string) => {
        const match = savedBuildings.find(block => (
            block.id === value || block.name.trim().toLowerCase() === value.trim().toLowerCase()
        ));
        return match ? match.id : value.trim().toLowerCase();
    };
    const unitDetailsDirty = Boolean(
        editUnit
        && (unitDetailName.trim() !== editUnit.name
            || unitDetailDescription.trim() !== (editUnit.description || '').trim()
            || unitDetailCode.trim() !== optionalFromApi(editUnit.code)
            || unitDetailType.trim() !== optionalFromApi(editUnit.type)
            || unitDetailGender !== (editUnit.gender_restriction || '')
            || unitDetailHasInpatientBeds !== (editUnit.has_inpatient_beds !== false)
            || unitDetailSeparateRosters !== (editUnit.separate_room_rosters === true)
            || (unitDetailSeparateRosters && unitDetailRooms.some(room => (
                room.id ? room.remove || room.name.trim() !== room.original : !!room.name.trim()
            )))
            || buildingKey(unitDetailBuilding) !== buildingKey(editUnitLocation.building)
            || unitDetailFloor.trim().toLowerCase() !== editUnitLocation.floor.trim().toLowerCase()),
    );

    // Rooms in the edit form: what a save would add, rename and remove.
    const unitRoomState = (room: RosterRoomDraft): '' | 'new' | 'renamed' | 'removed' => (
        room.remove ? 'removed' : !room.id ? 'new' : room.name.trim() !== room.original ? 'renamed' : ''
    );
    const unitRoomsKept = unitDetailRooms.filter(room => !room.remove && room.name.trim()).length;
    const unitRoomsAdded = unitDetailRooms.filter(room => !room.id && room.name.trim()).length;
    const unitRoomsRenamed = unitDetailRooms.filter(room => unitRoomState(room) === 'renamed').length;
    const unitRoomsRemoved = unitDetailRooms.filter(room => unitRoomState(room) === 'removed').length;
    const unitRoomsShort = unitRoomsKept < MIN_SEPARATE_ROSTER_ROOMS;

    // A long list folds to its first few rooms, and opens into a scrolling list with a search.
    // Saved rooms decide whether it's long, so adding one never folds the list mid-edit.
    const unitRoomsLong = unitDetailRooms.filter(room => room.id).length > ROOMS_FOLD_OVER;
    const unitRoomQuery = unitRoomsLong ? unitRoomFilter.trim().toLowerCase() : '';
    const unitRoomsFolded = unitRoomsLong && !unitRoomsShowAll && !unitRoomQuery;
    const unitRoomsVisible = unitDetailRooms
        .map((room, index) => ({ room, index }))
        .filter(({ room, index }) => {
            // A room being added always shows. A saved one is found by its saved name too, so it
            // doesn't drop out of the results while it's being renamed.
            if (unitRoomQuery) {
                return !room.id
                    || room.original.toLowerCase().includes(unitRoomQuery)
                    || room.name.toLowerCase().includes(unitRoomQuery);
            }
            // Folded: the first few, plus any with an edit waiting to be saved.
            if (unitRoomsFolded) return index < ROOMS_FOLDED_SHOWN || unitRoomState(room) !== '';
            return true;
        });
    const unitRoomsHidden = unitDetailRooms.length - unitRoomsVisible.length;
    const unitDetailBusy = unitDetailLoading || savingUnitDetails;

    /** Adds a blank room and puts the cursor in it; a blank one already at the end is reused. */
    const addUnitDetailRoom = () => {
        const last = unitDetailRooms[unitDetailRooms.length - 1];
        const reuse = Boolean(last && !last.id && !last.name.trim());
        const at = reuse ? unitDetailRooms.length - 1 : unitDetailRooms.length;
        if (!reuse) setUnitDetailRooms(prev => [...prev, { id: '', name: '', original: '', beds: 0 }]);
        requestAnimationFrame(() => {
            document.querySelector<HTMLInputElement>(`[data-ud-room="${at}"]`)?.focus();
        });
    };

    if (loading) {
        const shimmer = {
            background: 'linear-gradient(90deg, var(--surface-2) 25%, var(--border-subtle) 50%, var(--surface-2) 75%)',
            backgroundSize: '400% 100%',
            animation: 'shimmer 1.4s ease infinite',
            borderRadius: 'var(--radius-md)',
        };
        const line = (w: string, h = 12) => <div style={{ ...shimmer, width: w, height: h, marginBottom: 8 }} />;
        return (
                <div className="app-main" style={departmentsAppMainStyle}>
                    <TopBar title="Department & Units" subtitle="Work stations and departments for this facility" />
                    <main style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden', padding: '20px 24px 24px', background: 'var(--bg-900)' }}>
                        <div className="fade-in card" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden', padding: 0 }}>
                            <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--border-subtle)', flexShrink: 0 }}>
                                {line('45%', 14)}
                                <div style={{ display: 'grid', gridTemplateColumns: 'minmax(200px, 320px) 1fr', gap: 16, marginTop: 14 }}>
                                    <div style={{ ...shimmer, height: 40 }} />
                                    <div style={{ ...shimmer, height: 40 }} />
                                </div>
                            </div>
                            <div style={{ flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: 'minmax(260px, 320px) 1fr', overflow: 'hidden' }}>
                                <div style={{ borderRight: '1px solid var(--border-subtle)', padding: 12, display: 'flex', flexDirection: 'column', gap: 6, minHeight: 0, overflowY: 'auto' }}>
                                    {[1, 2, 3, 4, 5, 6, 7, 8].map(i => <div key={i} style={{ ...shimmer, height: 48, borderRadius: 8 }} />)}
                                </div>
                                <div style={{ padding: 20, minHeight: 0, overflow: 'hidden' }}>
                                    <div style={{ ...shimmer, height: '100%', minHeight: 280, borderRadius: 'var(--radius-md)' }} />
                                </div>
                            </div>
                        </div>
                    </main>
                </div>
        );
    }

    return (
        <>
            {toast && (
                <MacVibrancyToastPortal>
                    <MacVibrancyToast message={toast} variant="success" dismissible={false} />
                </MacVibrancyToastPortal>
            )}

            <div className="app-main" style={departmentsAppMainStyle}>
                <TopBar title="Department & Units" subtitle="Work stations and departments for this facility" />

                <main className="dept-main du-shell">
                    <nav className="du-rail" aria-label="Work stations and departments">
                        <button
                            type="button"
                            className="du-rail__item"
                            aria-current={activeTab === 'units' ? 'page' : undefined}
                            onClick={() => { setActiveTab('units'); closeUnitDetail(); }}
                        >
                            <span className="du-rail__text">
                                <span className="du-rail__label">Primary Work Stations</span>
                                <span className="du-rail__hint">Units, wards, departments</span>
                            </span>
                            <span className="du-rail__count">{unitsLoaded || primaryUnits.length > 0 ? primaryUnits.length : ''}</span>
                        </button>
                        <button
                            type="button"
                            className="du-rail__item"
                            aria-current={activeTab === 'departments' ? 'page' : undefined}
                            onClick={() => { setActiveTab('departments'); setDeptOpen(false); }}
                        >
                            <span className="du-rail__text">
                                <span className="du-rail__label">Other Departments</span>
                                <span className="du-rail__hint">Department list and details</span>
                            </span>
                            <span className="du-rail__count">{otherTotal}</span>
                        </button>
                    </nav>

                    <div className="du-content">
                    {activeTab === 'units' ? (
                        showAddUnit || editUnit ? (
                        <div className="card dept-card du-detail">
                            <div className="du-detail__bar">
                                <button type="button" className="du-back" onClick={closeUnitDetail}>
                                    <span className="material-icons-round" aria-hidden>arrow_back</span>
                                    Units and workstations
                                </button>
                            </div>
                            <section className="dept-units-pane" style={{ minHeight: 0, overflow: 'auto', padding: '20px 24px 24px', minWidth: 0, background: showAddUnit ? '#f6f8fb' : 'var(--surface-card)', display: 'flex', flexDirection: 'column' }}>
                                {showAddUnit ? (
                                    <div className="au fade-in">
                                        <div className="au-inner">
                                        <div className="au-head">
                                            <span className="au-head__icon"><span className="material-icons-round" style={{ fontSize: 22 }}>add_business</span></span>
                                            <div>
                                                <h2>{newUnitFromDeptId ? `Move ${newUnitName} to Primary Work Stations` : 'Add department/unit/ward'}</h2>
                                                <p>
                                                    {newUnitFromDeptId
                                                        ? 'Say whether it has inpatient beds or a roster only. It then leaves Other Departments.'
                                                        : 'Anything with inpatient beds or a staff roster goes under Primary Work Stations. Everything else goes under Other Departments.'}
                                                </p>
                                            </div>
                                        </div>

                                        <div className="au-step" data-done={newUnitHasInpatientBeds !== null || undefined}>
                                            <span className="au-step__dot" aria-hidden>{newUnitHasInpatientBeds !== null ? <span className="material-icons-round" style={{ fontSize: 15 }}>check</span> : 1}</span>
                                            <div className="au-step__body">
                                            <p className="au-q" id="au-beds-q">Does it have inpatient beds or a staff roster?</p>
                                            {(() => {
                                                const choices = ([
                                                    { value: true, icon: 'bed', title: 'Inpatient beds', desc: 'A ward or unit. Shows in bed management and gets staff rosters.' },
                                                    { value: false, icon: 'badge', title: 'Roster only', desc: 'OPD, lab, pharmacy and similar. Staff rosters, no beds.' },
                                                    { value: 'other', icon: 'domain', title: 'Neither', desc: 'No beds and no roster, e.g. Administration. Goes under Other Departments.' },
                                                ] as const).filter(choice => !(choice.value === true && schedulingOnly) && !(choice.value === 'other' && newUnitFromDeptId));
                                                return (
                                                    <div className="au-choices" role="radiogroup" aria-labelledby="au-beds-q" style={{ '--au-choice-cols': choices.length } as React.CSSProperties}>
                                                        {choices.map(choice => (
                                                            <button
                                                                key={String(choice.value)}
                                                                type="button"
                                                                role="radio"
                                                                aria-checked={newUnitHasInpatientBeds === choice.value}
                                                                className="au-choice"
                                                                onClick={() => setNewUnitHasInpatientBeds(choice.value)}
                                                            >
                                                                <span className="au-choice__icon"><span className="material-icons-round" style={{ fontSize: 20 }}>{choice.icon}</span></span>
                                                                <span style={{ paddingRight: 22 }}>
                                                                    <span className="au-choice__title">{choice.title}</span>
                                                                    <span className="au-choice__desc">{choice.desc}</span>
                                                                </span>
                                                                <span className="au-choice__check" aria-hidden>
                                                                    {newUnitHasInpatientBeds === choice.value && <span className="material-icons-round" style={{ fontSize: 13 }}>check</span>}
                                                                </span>
                                                            </button>
                                                        ))}
                                                    </div>
                                                );
                                            })()}
                                            </div>
                                        </div>

                                        {newUnitIsOther && (
                                            <div className="au-step au-step--last" data-done={!!newUnitName.trim() || undefined}>
                                            <span className="au-step__dot" aria-hidden>{newUnitName.trim() ? <span className="material-icons-round" style={{ fontSize: 15 }}>check</span> : 2}</span>
                                            <section className="au-card au-step__body">
                                                <div className="au-card__head">
                                                    <span className="au-card__chip"><span className="material-icons-round" style={{ fontSize: 17 }}>domain</span></span>
                                                    <div>
                                                        <h3 className="au-card__title">Department information</h3>
                                                        <p className="au-card__desc">Listed under Other Departments. It has no beds or rosters. You can move it to Primary Work Stations later.</p>
                                                    </div>
                                                </div>
                                                <div className="au-card__body">
                                                    <div className="au-grid">
                                                        <div className="au-field">
                                                            <label className="au-label" htmlFor="new-other-name">
                                                                <span>Department name<em>*</em></span>
                                                                <small>{newUnitName.length}/{DEPARTMENT_NAME_MAX_LENGTH}</small>
                                                            </label>
                                                            <input
                                                                id="new-other-name"
                                                                className="input"
                                                                placeholder="e.g. Administration, Human Resources"
                                                                value={newUnitName}
                                                                maxLength={DEPARTMENT_NAME_MAX_LENGTH}
                                                                onChange={e => setNewUnitName(e.target.value.slice(0, DEPARTMENT_NAME_MAX_LENGTH))}
                                                            />
                                                        </div>
                                                        <div className="au-field au-span">
                                                            <label className="au-label" htmlFor="new-other-desc">
                                                                <span>Description <span className="au-optional">(optional)</span></span>
                                                                <small>{newUnitDescription.length}/{DEPARTMENT_DESCRIPTION_MAX_LENGTH}</small>
                                                            </label>
                                                            <textarea
                                                                id="new-other-desc"
                                                                className="input"
                                                                placeholder="What this department does"
                                                                value={newUnitDescription}
                                                                maxLength={DEPARTMENT_DESCRIPTION_MAX_LENGTH}
                                                                onChange={e => setNewUnitDescription(e.target.value.slice(0, DEPARTMENT_DESCRIPTION_MAX_LENGTH))}
                                                            />
                                                        </div>
                                                    </div>
                                                </div>
                                            </section>
                                            </div>
                                        )}

                                        {newUnitBedsAnswer === true && (
                                            <div className="au-step" data-done={(!!newUnitName.trim() && !!newUnitBuilding.trim() && !!newUnitFloor.trim()) || undefined}>
                                            <span className="au-step__dot" aria-hidden>{newUnitName.trim() && newUnitBuilding.trim() && newUnitFloor.trim() ? <span className="material-icons-round" style={{ fontSize: 15 }}>check</span> : 2}</span>
                                            <section className="au-card au-step__body">
                                                <div className="au-card__head">
                                                    <span className="au-card__chip"><span className="material-icons-round" style={{ fontSize: 17 }}>local_hospital</span></span>
                                                    <div>
                                                        <h3 className="au-card__title">Unit/ward information</h3>
                                                        <p className="au-card__desc">Where the unit is and how it shows in bed management.</p>
                                                    </div>
                                                </div>
                                                <div className="au-card__body au-grid">
                                                    <div className="au-field">
                                                        <label className="au-label" htmlFor="new-unit-name">
                                                            <span>Name<em>*</em></span>
                                                            <small>{newUnitName.length}/{DEPARTMENT_NAME_MAX_LENGTH}</small>
                                                        </label>
                                                        <input
                                                            id="new-unit-name"
                                                            className="input"
                                                            placeholder="e.g. Labour & Delivery Unit"
                                                            value={newUnitName}
                                                            readOnly={!!newUnitFromDeptId}
                                                            maxLength={DEPARTMENT_NAME_MAX_LENGTH}
                                                            onChange={e => setNewUnitName(e.target.value.slice(0, DEPARTMENT_NAME_MAX_LENGTH))}
                                                        />
                                                    </div>
                                                    <div className="au-field">
                                                        <label className="au-label" htmlFor="new-unit-code"><span>Unit code <span className="au-optional">(optional)</span></span></label>
                                                        <input
                                                            id="new-unit-code"
                                                            className="input"
                                                            placeholder="e.g. LDU"
                                                            value={newUnitCode}
                                                            onChange={e => setNewUnitCode(e.target.value)}
                                                        />
                                                    </div>
                                                    <div className="au-field">
                                                        <span className="au-label"><span>Building / block<em>*</em></span></span>
                                                        <CustomSelect
                                                            value={newUnitBuilding}
                                                            onChange={next => {
                                                                const match = savedBuildings.find(block => block.id === next || block.name.trim().toLowerCase() === next.trim().toLowerCase());
                                                                setNewUnitBuilding(match ? match.id : next);
                                                                setNewUnitFloor('');
                                                            }}
                                                            options={(() => {
                                                                const listed = savedBuildings.map(block => ({ label: block.name, value: block.id }));
                                                                const typed = newUnitBuilding.trim();
                                                                if (typed && !savedBuildings.some(block => block.id === typed || block.name.trim().toLowerCase() === typed.toLowerCase())) {
                                                                    return [{ label: typed, value: typed }, ...listed];
                                                                }
                                                                return listed;
                                                            })()}
                                                            placeholder="Select a building"
                                                            allowCustom
                                                            customEntryTitle="Custom building"
                                                            customEntryHint="Not listed? Type here, then Enter."
                                                            customPlaceholder="Type building — Enter"
                                                            customMaxLength={BUILDING_NAME_MAX_LENGTH}
                                                            style={AU_SELECT_STYLE}
                                                            maxH={280}
                                                        />
                                                    </div>
                                                    <div className="au-field">
                                                        <span className="au-label"><span>Floor<em>*</em></span></span>
                                                        <CustomSelect
                                                            value={newUnitFloor}
                                                            onChange={setNewUnitFloor}
                                                            options={buildingFloorOptions}
                                                            placeholder={newUnitBuilding.trim() ? 'Select a floor' : 'Select a building first'}
                                                            disabled={!newUnitBuilding.trim()}
                                                            allowCustom
                                                            customEntryTitle="Custom floor"
                                                            customEntryHint="Not listed? Type here, then Enter."
                                                            customPlaceholder="Type floor — Enter"
                                                            style={AU_SELECT_STYLE}
                                                            maxH={280}
                                                        />
                                                    </div>
                                                    <div className="au-field">
                                                        <span className="au-label"><span>Unit type <span className="au-optional">(optional)</span></span></span>
                                                        <CustomSelect
                                                            value={newUnitType}
                                                            onChange={setNewUnitType}
                                                            options={unitTypeOptions(newUnitType)}
                                                            placeholder="Select a type"
                                                            allowCustom
                                                            customEntryTitle="Custom type"
                                                            customEntryHint="Not listed? Type here, then Enter."
                                                            customPlaceholder="Type a type — Enter"
                                                            style={AU_SELECT_STYLE}
                                                            maxH={280}
                                                        />
                                                    </div>
                                                    <div className="au-field">
                                                        <span className="au-label"><span>Gender restriction <span className="au-optional">(optional)</span></span></span>
                                                        <CustomSelect
                                                            value={newUnitGender}
                                                            onChange={value => {
                                                                const choices = GENDER_RESTRICTIONS.map(item => ({ label: genderLabel(item), value: item }));
                                                                const match = matchedOption(value, choices);
                                                                setNewUnitGender(match ? match.value : value);
                                                            }}
                                                            options={withTypedOption(
                                                                GENDER_RESTRICTIONS.map(value => ({ label: genderLabel(value), value })),
                                                                newUnitGender,
                                                            )}
                                                            placeholder="Any"
                                                            allowCustom
                                                            customEntryTitle="Custom gender"
                                                            customEntryHint="Not listed? Type here, then Enter."
                                                            customPlaceholder="Type gender — Enter"
                                                            style={AU_SELECT_STYLE}
                                                            maxH={240}
                                                        />
                                                    </div>
                                                    <div className="au-field au-span">
                                                        <label className="au-label" htmlFor="new-unit-desc">
                                                            <span>Description <span className="au-optional">(optional)</span></span>
                                                            <small>{newUnitDescription.length}/{UNIT_DESCRIPTION_MAX_LENGTH}</small>
                                                        </label>
                                                        <textarea
                                                            id="new-unit-desc"
                                                            className="input"
                                                            placeholder="What this unit is for, anything staff should know"
                                                            value={newUnitDescription}
                                                            maxLength={UNIT_DESCRIPTION_MAX_LENGTH}
                                                            onChange={e => setNewUnitDescription(e.target.value.slice(0, UNIT_DESCRIPTION_MAX_LENGTH))}
                                                        />
                                                    </div>
                                                </div>
                                            </section>
                                            </div>
                                        )}

                                        {newUnitBedsAnswer !== null && (
                                            <div className="au-step au-step--last" data-done={(!!newUnitName.trim() && newUnitRostersReady) || undefined}>
                                            <span className="au-step__dot" aria-hidden>{newUnitName.trim() && newUnitRostersReady ? <span className="material-icons-round" style={{ fontSize: 15 }}>check</span> : (newUnitBedsAnswer ? 3 : 2)}</span>
                                            <section className="au-card au-step__body">
                                                <div className="au-card__head">
                                                    <span className="au-card__chip"><span className="material-icons-round" style={{ fontSize: 17 }}>groups</span></span>
                                                    <div>
                                                        <h3 className="au-card__title">Workstation information</h3>
                                                        <p className="au-card__desc">Staff pick this, and its rooms, when they sign up. Rosters are built for it in the scheduling app.</p>
                                                    </div>
                                                </div>
                                                <div className="au-card__body">
                                                    <div className="au-grid">
                                                            <div className="au-field">
                                                                <label className="au-label" htmlFor="new-workstation-name">
                                                                    <span>{newUnitBedsAnswer ? 'Workstation name' : 'Unit/ward/department name'}<em>*</em></span>
                                                                    <small>{newUnitName.length}/{DEPARTMENT_NAME_MAX_LENGTH}</small>
                                                                </label>
                                                                <input
                                                                    id="new-workstation-name"
                                                                    className="input"
                                                                    placeholder={newUnitBedsAnswer ? 'e.g. Male Medical Ward' : 'e.g. OPD, Laboratory, Pharmacy'}
                                                                    value={newUnitName}
                                                                    readOnly={!!newUnitFromDeptId}
                                                                    maxLength={DEPARTMENT_NAME_MAX_LENGTH}
                                                                    onChange={e => setNewUnitName(e.target.value.slice(0, DEPARTMENT_NAME_MAX_LENGTH))}
                                                                />
                                                                {newUnitBedsAnswer && (
                                                                    <small className="au-help">This is the name staff see when they sign up and in the scheduling app. It&apos;s the same as the unit name above.</small>
                                                                )}
                                                            </div>
                                                    </div>
                                                    <hr className="au-divider" />
                                                    <div className="au-row">
                                                        <div>
                                                            <div className="au-row__label" id="au-rosters-q">Do the rooms here need separate rosters?</div>
                                                            <div className="au-row__desc">Choose Yes if, for example, Consulting Room 1 and Consulting Room 2 are staffed separately.</div>
                                                        </div>
                                                        <div className="settings-pill-group" role="radiogroup" aria-labelledby="au-rosters-q" style={{ flexShrink: 0 }}>
                                                            {([true, false] as const).map(value => (
                                                                <button
                                                                    key={String(value)}
                                                                    type="button"
                                                                    role="radio"
                                                                    aria-checked={newUnitSeparateRosters === value}
                                                                    className={`settings-pill${newUnitSeparateRosters === value ? ' active' : ''}`}
                                                                    onClick={() => setNewUnitSeparateRosters(value)}
                                                                    style={{ minWidth: 56 }}
                                                                >
                                                                    {value ? 'Yes' : 'No'}
                                                                </button>
                                                            ))}
                                                        </div>
                                                    </div>
                                                    {newUnitSeparateRosters === false && (
                                                        <p className="au-note">
                                                            <span className="material-icons-round" style={{ fontSize: 16 }}>check_circle</span>
                                                            One roster covers the whole {newUnitBedsAnswer ? 'unit' : 'workstation'}.
                                                        </p>
                                                    )}
                                                    {newUnitSeparateRosters === true && (
                                                    <div className="au-rooms-head">
                                                        <div className="au-row__label">Rooms, cubicles or offices<em className="au-req">*</em></div>
                                                        <div className="au-row__desc">List each room that gets its own roster, e.g. Cubicle 1, Consulting Room 2. At least {MIN_SEPARATE_ROSTER_ROOMS}. Staff pick one when they sign up.</div>
                                                    </div>
                                                    )}
                                                    {newUnitSeparateRosters === true && (
                                                        <div className="au-rooms">
                                                            {newUnitRosterRooms.map((room, index) => (
                                                                <div className="au-room" key={index}>
                                                                    <span className="au-room__num" aria-hidden>{index + 1}</span>
                                                                    <input
                                                                        className="input"
                                                                        placeholder="Name or number"
                                                                        value={room}
                                                                        aria-label={`Room ${index + 1} name or number`}
                                                                        data-roster-room={index}
                                                                        maxLength={DEPARTMENT_NAME_MAX_LENGTH}
                                                                        onChange={e => {
                                                                            const next = e.target.value;
                                                                            setNewUnitRosterRooms(prev => prev.map((item, i) => (i === index ? next : item)));
                                                                        }}
                                                                        onKeyDown={e => {
                                                                            if (e.key === 'Enter' && room.trim()) {
                                                                                e.preventDefault();
                                                                                addRosterRoomRow(index);
                                                                            }
                                                                        }}
                                                                    />
                                                                    <button
                                                                        type="button"
                                                                        className="au-room__remove"
                                                                        aria-label={`Remove room ${index + 1}`}
                                                                        disabled={newUnitRosterRooms.length === 1 && !room}
                                                                        onClick={() => setNewUnitRosterRooms(prev => (prev.length === 1 ? [''] : prev.filter((_, i) => i !== index)))}
                                                                    >
                                                                        <span className="material-icons-round" style={{ fontSize: 16 }}>close</span>
                                                                    </button>
                                                                </div>
                                                            ))}
                                                            <button type="button" className="au-add-room" onClick={() => addRosterRoomRow()}>
                                                                <span className="material-icons-round" style={{ fontSize: 16 }}>add</span>
                                                                Add room
                                                            </button>
                                                        </div>
                                                    )}
                                                </div>
                                            </section>
                                            </div>
                                        )}
                                        </div>

                                        <div className="au-foot">
                                            <div className="au-foot__inner">
                                            <span className="au-foot__hint">
                                                {newUnitReady ? (
                                                    <>
                                                        <span className="material-icons-round" style={{ fontSize: 16, color: 'var(--success)' }}>check_circle</span>
                                                        <span>
                                                            <strong>{newUnitName.trim()}</strong>
                                                            {newUnitIsOther ? ' · Other Departments' : (
                                                                <>
                                                                    {' · '}{newUnitBedsAnswer ? 'Unit with beds' : 'Roster only'}
                                                                    {' · '}{newUnitSeparateRosters ? `${newUnitRoomNames.length} room rosters` : 'One roster'}
                                                                </>
                                                            )}
                                                        </span>
                                                    </>
                                                ) : newUnitHasInpatientBeds === null ? (newUnitFromDeptId ? 'Choose inpatient beds or roster only to continue.' : 'Choose inpatient beds, roster only or neither to continue.') : 'Fill in the required fields (*) to continue.'}
                                            </span>
                                            <button
                                                type="button"
                                                className="btn btn-secondary"
                                                onClick={() => { resetNewUnitForm(); setShowAddUnit(false); }}
                                                disabled={addingUnit}
                                            >
                                                Cancel
                                            </button>
                                            <button
                                                type="button"
                                                className="btn btn-primary"
                                                onClick={addUnit}
                                                disabled={!newUnitReady || addingUnit}
                                            >
                                                {addingUnit
                                                    ? (newUnitFromDeptId ? 'Moving…' : 'Adding…')
                                                    : newUnitFromDeptId ? 'Move to Primary Work Stations'
                                                    : newUnitIsOther ? 'Add department'
                                                    : newUnitBedsAnswer === false ? 'Add workstation' : 'Add unit'}
                                            </button>
                                            </div>
                                        </div>
                                    </div>
                                ) : editUnit ? (
                                    <div className="fade-in" key={editUnit.id} style={{ minWidth: 0, maxWidth: '100%' }}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, marginBottom: 20, flexWrap: 'wrap' }}>
                                            <div className="wp-pagehead">
                                                <span className="sd-panel__icon"><span className="material-icons-round" style={{ fontSize: 20 }} aria-hidden>{editUnit.has_inpatient_beds === false ? 'workspaces' : 'local_hospital'}</span></span>
                                                <div>
                                                    <h2 style={{ fontSize: 20, fontWeight: 700, margin: 0, color: 'var(--text-primary)', letterSpacing: '-0.02em' }}>{editUnit.name}</h2>
                                                    <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: '4px 0 0' }}>Details, people and who schedules this unit/workstation</p>
                                                </div>
                                            </div>
                                            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                                            <button
                                                type="button"
                                                className="btn btn-secondary btn-sm"
                                                onClick={() => moveUnit(editUnit)}
                                            >
                                                <span className="material-icons-round" style={{ fontSize: 14 }}>drive_file_move</span>
                                                {editUnit.workstation_type === 'other' ? 'Move to Primary Work Stations' : 'Move to Other Departments'}
                                            </button>
                                            <button
                                                type="button"
                                                className="btn btn-danger btn-sm"
                                                onClick={() => setPendingDelete({ kind: 'unit', id: editUnit.id, label: editUnit.name })}
                                            >
                                                <span className="material-icons-round" style={{ fontSize: 14 }}>delete</span>
                                                Delete unit/workstation
                                            </button>
                                            </div>
                                        </div>

                                        {/* Details and beds on the left, the unit's people on the right (one column when narrow). */}
                                        <div className="wp-cols-wrap"><div className="wp-cols">
                                        <div className="wp-col">
                                        <section
                                            className={`sd-panel ud${unitDetailLoading ? ' is-loading' : ''}`}
                                            aria-label={`Details of ${editUnit.name}`}
                                            aria-busy={unitDetailLoading || undefined}
                                        >
                                            <header className="sd-panel__head">
                                                <span className="sd-panel__icon"><span className="material-icons-round" style={{ fontSize: 20 }} aria-hidden>tune</span></span>
                                                <div className="sd-panel__title">
                                                    <h3>Details</h3>
                                                    <p>
                                                        {editUnit.workstation_type === 'other' ? 'Other department' : (
                                                            <>
                                                                {editUnit.has_inpatient_beds === false ? 'Roster only' : 'Unit with beds'}
                                                                <span className="sd-sep">·</span>
                                                                {editUnit.separate_room_rosters
                                                                    ? `${editUnit.rooms?.length || editUnit.room_count || 0} room rosters`
                                                                    : 'One roster'}
                                                            </>
                                                        )}
                                                    </p>
                                                </div>
                                                {unitDetailLoading && (
                                                    <div className="sd-panel__status">
                                                        <span className="sd-pill sd-pill--plain">
                                                            <span className="material-icons-round" style={{ fontSize: 14 }} aria-hidden>hourglass_empty</span>
                                                            Loading…
                                                        </span>
                                                    </div>
                                                )}
                                            </header>

                                            <div className="ud-fields">
                                                <div className="ud-field ud-field--name">
                                                    <label className="ud-label" htmlFor="unit-detail-name">
                                                        <span>Name</span>
                                                        <small>{unitDetailName.length}/{DEPARTMENT_NAME_MAX_LENGTH}</small>
                                                    </label>
                                                    <input
                                                        id="unit-detail-name"
                                                        className="input"
                                                        value={unitDetailName}
                                                        maxLength={DEPARTMENT_NAME_MAX_LENGTH}
                                                        disabled={unitDetailBusy}
                                                        onChange={e => setUnitDetailName(e.target.value.slice(0, DEPARTMENT_NAME_MAX_LENGTH))}
                                                    />
                                                </div>
                                                <div className="ud-field ud-field--code">
                                                    <label className="ud-label" htmlFor="unit-detail-code">
                                                        <span>Unit code <span className="ud-optional">(optional)</span></span>
                                                    </label>
                                                    <input
                                                        id="unit-detail-code"
                                                        className="input"
                                                        placeholder="e.g. ICU-2"
                                                        value={unitDetailCode}
                                                        disabled={unitDetailBusy}
                                                        onChange={e => setUnitDetailCode(e.target.value)}
                                                    />
                                                </div>
                                                <div className="ud-field">
                                                    <span className="ud-label"><span>Building / block</span></span>
                                                    <CustomSelect
                                                        value={unitDetailBuilding}
                                                        onChange={next => {
                                                            const match = savedBuildings.find(block => block.id === next || block.name.trim().toLowerCase() === next.trim().toLowerCase());
                                                            setUnitDetailBuilding(match ? match.id : next);
                                                            setUnitDetailFloor('');
                                                        }}
                                                        disabled={unitDetailBusy}
                                                        options={(() => {
                                                            const listed = savedBuildings.map(block => ({ label: block.name, value: block.id }));
                                                            const typed = unitDetailBuilding.trim();
                                                            if (typed && !savedBuildings.some(block => block.id === typed || block.name.trim().toLowerCase() === typed.toLowerCase())) {
                                                                return [{ label: typed, value: typed }, ...listed];
                                                            }
                                                            return listed;
                                                        })()}
                                                        placeholder="Select a building"
                                                        allowCustom
                                                        customEntryTitle="Custom building"
                                                        customEntryHint="Not listed? Type here, then Enter."
                                                        customPlaceholder="Type building — Enter"
                                                        customMaxLength={BUILDING_NAME_MAX_LENGTH}
                                                        style={{ width: '100%', height: 40, fontSize: 13 }}
                                                        maxH={280}
                                                    />
                                                </div>
                                                <div className="ud-field">
                                                    <span className="ud-label"><span>Floor</span></span>
                                                    <CustomSelect
                                                        value={unitDetailFloor}
                                                        onChange={setUnitDetailFloor}
                                                        disabled={unitDetailBusy || !unitDetailBuilding.trim()}
                                                        options={editBuildingFloorOptions}
                                                        placeholder={unitDetailBuilding.trim() ? 'Select a floor' : 'Select a building first'}
                                                        allowCustom
                                                        customEntryTitle="Custom floor"
                                                        customEntryHint="Not listed? Type here, then Enter."
                                                        customPlaceholder="Type floor — Enter"
                                                        style={{ width: '100%', height: 40, fontSize: 13 }}
                                                        maxH={280}
                                                    />
                                                </div>
                                                <div className="ud-field">
                                                    <span className="ud-label"><span>Unit type <span className="ud-optional">(optional)</span></span></span>
                                                    <CustomSelect
                                                        value={unitDetailType}
                                                        onChange={setUnitDetailType}
                                                        disabled={unitDetailBusy}
                                                        options={unitTypeOptions(unitDetailType)}
                                                        placeholder="Select a type"
                                                        allowCustom
                                                        allowClear
                                                        clearLabel="No type"
                                                        customEntryTitle="Custom type"
                                                        customEntryHint="Not listed? Type here, then Enter."
                                                        customPlaceholder="Type a type — Enter"
                                                        style={{ width: '100%', height: 40, fontSize: 13 }}
                                                        maxH={280}
                                                    />
                                                </div>
                                                <div className="ud-field">
                                                    <span className="ud-label"><span>Gender restriction</span></span>
                                                    <CustomSelect
                                                        value={unitDetailGender}
                                                        onChange={value => {
                                                            const choices = GENDER_RESTRICTIONS.map(item => ({ label: genderLabel(item), value: item }));
                                                            const match = matchedOption(value, choices);
                                                            setUnitDetailGender(match ? match.value : value);
                                                        }}
                                                        disabled={unitDetailBusy}
                                                        options={withTypedOption(
                                                            GENDER_RESTRICTIONS.map(value => ({ label: genderLabel(value), value })),
                                                            unitDetailGender,
                                                        )}
                                                        placeholder="Select"
                                                        allowCustom
                                                        customEntryTitle="Custom gender"
                                                        customEntryHint="Not listed? Type here, then Enter."
                                                        customPlaceholder="Type gender — Enter"
                                                        style={{ width: '100%', height: 40, fontSize: 13 }}
                                                        maxH={240}
                                                    />
                                                </div>
                                                <div className="ud-field ud-field--wide">
                                                    <label className="ud-label" htmlFor="unit-detail-desc">
                                                        <span>Description <span className="ud-optional">(optional)</span></span>
                                                        <small>{unitDetailDescription.length}/{UNIT_DESCRIPTION_MAX_LENGTH}</small>
                                                    </label>
                                                    <textarea
                                                        id="unit-detail-desc"
                                                        className="input"
                                                        placeholder="What this unit is for, anything staff should know"
                                                        value={unitDetailDescription}
                                                        maxLength={UNIT_DESCRIPTION_MAX_LENGTH}
                                                        disabled={unitDetailBusy}
                                                        onChange={e => setUnitDetailDescription(e.target.value.slice(0, UNIT_DESCRIPTION_MAX_LENGTH))}
                                                        rows={2}
                                                    />
                                                </div>
                                            </div>

                                            {/* The questions asked at set-up, still answerable here. */}
                                            <div className={`ud-q${unitDetailHasInpatientBeds ? ' is-on' : ''}`}>
                                                <span className="ud-q__icon" aria-hidden><span className="material-icons-round">bed</span></span>
                                                <div className="ud-q__text">
                                                    <div className="ud-q__label" id="unit-detail-inpatient-q">Does it have inpatient beds?</div>
                                                    <div className="ud-q__desc">
                                                        {unitDetailHasInpatientBeds
                                                            ? 'Its rooms and beds are kept in Bed management.'
                                                            : 'It stays out of Bed management. Staffing and join requests still work.'}
                                                    </div>
                                                </div>
                                                <YesNo
                                                    value={unitDetailHasInpatientBeds}
                                                    onChange={setUnitDetailHasInpatientBeds}
                                                    disabled={unitDetailBusy}
                                                    labelledBy="unit-detail-inpatient-q"
                                                />
                                            </div>

                                            {editUnit.workstation_type !== 'other' && (
                                                <div className={`ud-q${unitDetailSeparateRosters ? ' is-on' : ''}`}>
                                                    <span className="ud-q__icon" aria-hidden><span className="material-icons-round">calendar_month</span></span>
                                                    <div className="ud-q__text">
                                                        <div className="ud-q__label" id="unit-detail-rosters-q">Do the rooms here need separate rosters?</div>
                                                        <div className="ud-q__desc">
                                                            {unitDetailSeparateRosters
                                                                ? 'Each room below has its own roster. Staff pick one when they sign up.'
                                                                : `One roster covers the whole ${unitDetailHasInpatientBeds ? 'unit' : 'workstation'}.`}
                                                        </div>
                                                    </div>
                                                    <YesNo
                                                        value={unitDetailSeparateRosters}
                                                        onChange={next => {
                                                            setUnitDetailSeparateRosters(next);
                                                            // Yes needs rooms to name: start with enough blank ones.
                                                            if (next) {
                                                                setUnitDetailRooms(prev => {
                                                                    const missing = MIN_SEPARATE_ROSTER_ROOMS - prev.filter(room => !room.remove).length;
                                                                    return missing > 0
                                                                        ? [...prev, ...Array.from({ length: missing }, () => ({ id: '', name: '', original: '', beds: 0 }))]
                                                                        : prev;
                                                                });
                                                            }
                                                        }}
                                                        disabled={unitDetailBusy}
                                                        labelledBy="unit-detail-rosters-q"
                                                    />
                                                    {unitDetailSeparateRosters && (
                                                        <div className="ud-q__more">
                                                            {unitRoomsLong && (
                                                                <div className="ud-rooms-bar">
                                                                    <label className="ud-room-find">
                                                                        <span className="material-icons-round" aria-hidden>search</span>
                                                                        <input
                                                                            className="input"
                                                                            type="search"
                                                                            placeholder="Find a room"
                                                                            aria-label="Find a room"
                                                                            value={unitRoomFilter}
                                                                            onChange={e => setUnitRoomFilter(e.target.value)}
                                                                        />
                                                                    </label>
                                                                    {unitRoomQuery ? (
                                                                        <span className="ud-rooms-bar__count" role="status">
                                                                            {unitRoomsVisible.length} of {unitDetailRooms.length}
                                                                        </span>
                                                                    ) : (
                                                                        <button
                                                                            type="button"
                                                                            className="ro-link ud-rooms-bar__toggle"
                                                                            aria-expanded={unitRoomsShowAll}
                                                                            onClick={() => setUnitRoomsShowAll(v => !v)}
                                                                        >
                                                                            {unitRoomsShowAll ? 'Show fewer' : `Show all ${unitDetailRooms.length}`}
                                                                            <span className="material-icons-round" aria-hidden>{unitRoomsShowAll ? 'expand_less' : 'expand_more'}</span>
                                                                        </button>
                                                                    )}
                                                                </div>
                                                            )}
                                                            {unitRoomQuery && unitRoomsVisible.length === 0 && (
                                                                <p className="ud-rooms-none">No room matches “{unitRoomFilter.trim()}”.</p>
                                                            )}
                                                            <div className={`ud-rooms${unitRoomsLong && !unitRoomsFolded ? ' is-scroll' : ''}`}>
                                                                {unitRoomsVisible.map(({ room, index }) => {
                                                                    const state = unitRoomState(room);
                                                                    return (
                                                                        <div className={`ud-room${state ? ` is-${state}` : ''}`} key={room.id || `new-${index}`}>
                                                                            <span className="ud-room__num" aria-hidden>{index + 1}</span>
                                                                            <input
                                                                                className="input"
                                                                                placeholder="Name or number"
                                                                                value={room.name}
                                                                                aria-label={`Room ${index + 1} name or number`}
                                                                                data-ud-room={index}
                                                                                maxLength={DEPARTMENT_NAME_MAX_LENGTH}
                                                                                disabled={unitDetailBusy || !!room.remove}
                                                                                onChange={e => {
                                                                                    const next = e.target.value;
                                                                                    setUnitDetailRooms(prev => prev.map((item, i) => (i === index ? { ...item, name: next } : item)));
                                                                                }}
                                                                                onKeyDown={e => {
                                                                                    if (e.key === 'Enter' && room.name.trim()) {
                                                                                        e.preventDefault();
                                                                                        addUnitDetailRoom();
                                                                                    }
                                                                                }}
                                                                            />
                                                                            {room.beds > 0 ? (
                                                                                <span
                                                                                    className="ud-room__lock material-icons-round"
                                                                                    role="img"
                                                                                    title={`Has ${room.beds} ${room.beds === 1 ? 'bed' : 'beds'}. Remove it in Bed management.`}
                                                                                    aria-label={`Has ${room.beds} ${room.beds === 1 ? 'bed' : 'beds'}, so it can't be removed here`}
                                                                                >
                                                                                    bed
                                                                                </span>
                                                                            ) : (
                                                                                <button
                                                                                    type="button"
                                                                                    className="ud-room__remove"
                                                                                    aria-label={room.remove ? `Keep room ${room.original}` : `Remove room ${room.name || index + 1}`}
                                                                                    title={room.remove ? 'Keep this room' : room.id ? 'Remove when you save' : 'Remove'}
                                                                                    disabled={unitDetailBusy}
                                                                                    onClick={() => setUnitDetailRooms(prev => (
                                                                                        room.id
                                                                                            ? prev.map((item, i) => (i === index ? { ...item, remove: !item.remove } : item))
                                                                                            : prev.filter((_, i) => i !== index)
                                                                                    ))}
                                                                                >
                                                                                    <span className="material-icons-round" aria-hidden>{room.remove ? 'undo' : 'close'}</span>
                                                                                </button>
                                                                            )}
                                                                        </div>
                                                                    );
                                                                })}
                                                                {unitRoomsFolded && unitRoomsHidden > 0 && (
                                                                    <button type="button" className="ud-more-rooms" onClick={() => setUnitRoomsShowAll(true)}>
                                                                        +{unitRoomsHidden} more
                                                                        <span className="material-icons-round" aria-hidden>expand_more</span>
                                                                    </button>
                                                                )}
                                                                {!unitRoomsLong && (
                                                                    <button
                                                                        type="button"
                                                                        className="ud-add-room"
                                                                        disabled={unitDetailBusy}
                                                                        onClick={addUnitDetailRoom}
                                                                    >
                                                                        <span className="material-icons-round" aria-hidden>add</span>
                                                                        Add room
                                                                    </button>
                                                                )}
                                                            </div>
                                                            {/* A long list scrolls, so its Add room stays outside the scrolling part. */}
                                                            {unitRoomsLong && (
                                                                <div className="ud-rooms ud-rooms--after">
                                                                    <button
                                                                        type="button"
                                                                        className="ud-add-room"
                                                                        disabled={unitDetailBusy}
                                                                        onClick={addUnitDetailRoom}
                                                                    >
                                                                        <span className="material-icons-round" aria-hidden>add</span>
                                                                        Add room
                                                                    </button>
                                                                </div>
                                                            )}
                                                            {(unitRoomsShort || unitRoomsAdded > 0 || unitRoomsRenamed > 0 || unitRoomsRemoved > 0) && (
                                                                <p className="ud-rooms-note" role="status">
                                                                    {unitRoomsAdded > 0 && <span><i className="ud-key ud-key--new" />{unitRoomsAdded} new</span>}
                                                                    {unitRoomsRenamed > 0 && <span><i className="ud-key ud-key--renamed" />{unitRoomsRenamed} renamed</span>}
                                                                    {unitRoomsRemoved > 0 && (
                                                                        <span>
                                                                            <i className="ud-key ud-key--removed" />
                                                                            {unitRoomsRemoved} to remove, with {unitRoomsRemoved === 1 ? 'its roster' : 'their rosters'}
                                                                        </span>
                                                                    )}
                                                                    {unitRoomsShort && (
                                                                        <span className="ud-rooms-note__short">
                                                                            Name at least {MIN_SEPARATE_ROSTER_ROOMS} rooms, or choose No.
                                                                        </span>
                                                                    )}
                                                                </p>
                                                            )}
                                                        </div>
                                                    )}
                                                </div>
                                            )}

                                            <footer className="ud-foot">
                                                <span className={`ud-foot__hint${unitDetailsDirty ? ' is-dirty' : ''}`} role="status">
                                                    {unitDetailsDirty ? <><i className="ud-dot" aria-hidden />Unsaved changes</> : 'No changes to save'}
                                                </span>
                                                {unitDetailsDirty && (
                                                    <button
                                                        type="button"
                                                        className="btn btn-secondary btn-sm"
                                                        onClick={() => applyUnitDetail(editUnit)}
                                                        disabled={unitDetailBusy}
                                                    >
                                                        Discard
                                                    </button>
                                                )}
                                                <button
                                                    type="button"
                                                    className="btn btn-primary btn-sm"
                                                    onClick={updateUnitDetails}
                                                    disabled={!unitDetailsDirty || unitDetailBusy}
                                                >
                                                    {savingUnitDetails ? 'Saving…' : 'Save details'}
                                                </button>
                                            </footer>
                                        </section>
                                        <UnitBedsPanel unit={editUnit} />
                                        </div>
                                        <WorkstationPeople
                                            key={editUnit.id}
                                            unitId={editUnit.id}
                                            name={editUnit.name}
                                            kind="unit"
                                            hasRoster={editUnit.workstation_type !== 'other'}
                                            managerWorkstationId={editUnit.id}
                                            onNotify={showToast}
                                        />
                                        </div></div>
                                    </div>
                                ) : null}
                            </section>
                        </div>
                        ) : (
                        <section className="settings-section du-card" aria-labelledby="du-units-title">
                            <header className="du-card__head">
                                <div style={{ minWidth: 0 }}>
                                    <h2 className="du-card__title" id="du-units-title">Units and workstations</h2>
                                    <p className="du-card__count">
                                        {unitsLoaded || units.length > 0 ? (
                                            <><strong>{primaryUnits.length} total</strong>: {bedUnitCount} with beds, {primaryUnits.length - bedUnitCount} workstation only</>
                                        ) : 'Loading…'}
                                    </p>
                                </div>
                                <div className="du-card__actions">
                                    <span className="du-tip" data-tip="Coming soon">
                                        <button type="button" className="btn btn-secondary" disabled aria-label="Import (coming soon)">
                                            <span className="material-icons-round" aria-hidden>upload</span>
                                            Import
                                        </button>
                                    </span>
                                    <button type="button" className="btn btn-primary" onClick={() => { setEditingUnit(null); setShowAddUnit(true); }}>
                                        <span className="material-icons-round" aria-hidden>add</span>
                                        Add unit or workstation
                                    </button>
                                </div>
                            </header>

                            {primaryUnits.length > 0 ? (
                                <div className="du-filters">
                                    <div className="du-search">
                                        <span className="material-icons-round" aria-hidden>search</span>
                                        <input
                                            className="input"
                                            type="text"
                                            placeholder="Search by name or code"
                                            aria-label="Search by name or code"
                                            value={unitsSearch}
                                            onChange={e => setUnitsSearch(e.target.value)}
                                        />
                                        {unitsSearch ? (
                                            <button type="button" className="du-search__clear" aria-label="Clear search" onClick={() => setUnitsSearch('')}>
                                                <span className="material-icons-round" style={{ fontSize: 17 }}>close</span>
                                            </button>
                                        ) : null}
                                    </div>
                                    <CustomSelect
                                        value={unitTypeFilter}
                                        onChange={setUnitTypeFilter}
                                        options={UNIT_TYPE_FILTER_OPTIONS}
                                        searchable={false}
                                        style={UNIT_FILTER_SELECT_STYLE}
                                    />
                                    <CustomSelect
                                        value={unitBuildingFilter}
                                        onChange={setUnitBuildingFilter}
                                        options={unitBuildingOptions}
                                        searchable={false}
                                        style={UNIT_FILTER_SELECT_STYLE}
                                    />
                                    {unitFiltersActive ? (
                                        <span className="du-filters__result">
                                            {filteredUnits.length} of {primaryUnits.length} shown
                                            <button type="button" className="du-link" onClick={clearUnitFilters}>Clear</button>
                                        </span>
                                    ) : null}
                                </div>
                            ) : null}

                            {(unitsLoading || !unitsLoaded) && units.length === 0 ? (
                                <div className="du-empty">
                                    <p className="du-empty__text" style={{ margin: '0 auto' }}>Loading units and workstations…</p>
                                </div>
                            ) : primaryUnits.length === 0 ? (
                                <div className="du-empty">
                                    <p className="du-empty__title">No units or workstations yet</p>
                                    <p className="du-empty__text">Add the wards, units and workstations where staff work. Each one gets its own roster.</p>
                                    <button type="button" className="btn btn-primary" onClick={() => setShowAddUnit(true)}>
                                        <span className="material-icons-round" style={{ fontSize: 17 }} aria-hidden>add</span>
                                        Add unit or workstation
                                    </button>
                                </div>
                            ) : filteredUnits.length === 0 ? (
                                <div className="du-empty">
                                    <p className="du-empty__title">Nothing matches</p>
                                    <p className="du-empty__text">No unit or workstation fits this search and these filters.</p>
                                    <button type="button" className="btn btn-secondary" onClick={clearUnitFilters}>Clear search and filters</button>
                                </div>
                            ) : (
                                <div className="du-table-wrap">
                                    <table className="du-table">
                                        <colgroup>
                                            <col />
                                            <col className="du-w-type" />
                                            <col className="du-w-location" />
                                            <col className="du-w-rosters" />
                                            <col className="du-w-staff" />
                                            <col className="du-w-menu" />
                                        </colgroup>
                                        <thead>
                                            <tr>
                                                <th scope="col" className="du-th-name">Name</th>
                                                <th scope="col">Type</th>
                                                <th scope="col">Location</th>
                                                <th scope="col">Rosters</th>
                                                <th scope="col" className="du-col-staff">Staff</th>
                                                <th scope="col"><span className="sr-only">Actions</span></th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {filteredUnits.map(u => {
                                                const roomCount = u.rooms?.length || u.room_count || 0;
                                                const canExpand = (u.rooms?.length || 0) > 0;
                                                const open = canExpand && expandedUnits.has(u.id);
                                                const code = optionalFromApi(u.code);
                                                const location = unitLocationText(u, layoutBlocks);
                                                const staffCount = staffCounts ? (staffCounts.get(u.id) || 0) : null;
                                                return (
                                                    <Fragment key={u.id}>
                                                        <tr
                                                            className="du-row"
                                                            data-open={open || undefined}
                                                            data-menu-open={rowMenu?.id === u.id || undefined}
                                                            onClick={() => openUnit(u.id)}
                                                        >
                                                            <td>
                                                                <div className="du-name">
                                                                    {canExpand ? (
                                                                        <button
                                                                            type="button"
                                                                            className="du-chev"
                                                                            aria-expanded={open}
                                                                            aria-label={`${open ? 'Hide' : 'Show'} rooms in ${u.name}`}
                                                                            onClick={e => { e.stopPropagation(); toggleUnitExpanded(u.id); }}
                                                                        >
                                                                            <span className="material-icons-round" aria-hidden>chevron_right</span>
                                                                        </button>
                                                                    ) : <span className="du-chev" aria-hidden />}
                                                                    <span className="du-name__main">
                                                                        <button type="button" className="du-name__btn" onClick={e => { e.stopPropagation(); openUnit(u.id); }}>
                                                                            {u.name}
                                                                        </button>
                                                                        {code ? <span className="du-code">{code}</span> : null}
                                                                    </span>
                                                                </div>
                                                            </td>
                                                            <td>
                                                                <span className={`du-type${u.has_inpatient_beds !== false ? ' du-type--beds' : ''}`}>
                                                                    {u.has_inpatient_beds !== false ? 'With beds' : 'Workstation'}
                                                                </span>
                                                            </td>
                                                            <td>
                                                                {location || (
                                                                    <span className="du-muted">{u.has_inpatient_beds === false ? 'No beds' : 'No location'}</span>
                                                                )}
                                                            </td>
                                                            <td>{roomCount > 0 ? `${roomCount} room${roomCount === 1 ? '' : 's'}` : 'Single roster'}</td>
                                                            <td className="du-col-staff">{staffPill(staffCount)}</td>
                                                            <td>
                                                                <button
                                                                    type="button"
                                                                    className="du-more"
                                                                    aria-haspopup="menu"
                                                                    aria-expanded={rowMenu?.id === u.id}
                                                                    aria-label={`Actions for ${u.name}`}
                                                                    onClick={e => {
                                                                        e.stopPropagation();
                                                                        if (rowMenu?.id === u.id) { setRowMenu(null); return; }
                                                                        const r = e.currentTarget.getBoundingClientRect();
                                                                        const below = r.bottom + 4;
                                                                        setRowMenu({
                                                                            id: u.id,
                                                                            left: Math.max(8, r.right - ROW_MENU_WIDTH),
                                                                            top: below + ROW_MENU_HEIGHT > window.innerHeight ? Math.max(8, r.top - ROW_MENU_HEIGHT - 4) : below,
                                                                        });
                                                                    }}
                                                                >
                                                                    <span className="material-icons-round" aria-hidden>more_horiz</span>
                                                                </button>
                                                            </td>
                                                        </tr>
                                                        {open ? (
                                                            <tr className="du-subrow">
                                                                <td colSpan={6}>
                                                                    <div className="du-rooms">
                                                                        <span className="material-icons-round du-rooms__arrow" aria-hidden>subdirectory_arrow_right</span>
                                                                        {u.rooms.map(room => (
                                                                            <span className="du-room" key={room.id}>{roomRosterLabel(room)}</span>
                                                                        ))}
                                                                    </div>
                                                                </td>
                                                            </tr>
                                                        ) : null}
                                                    </Fragment>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </section>
                        )
                    ) : (
                    deptOpen && editDept ? (
                        <div className="card dept-card du-detail">
                            <div className="du-detail__bar">
                                <button type="button" className="du-back" onClick={() => setDeptOpen(false)}>
                                    <span className="material-icons-round" aria-hidden>arrow_back</span>
                                    Other Departments
                                </button>
                            </div>
                            <section style={{ minHeight: 0, overflowY: 'auto', padding: '20px 24px 28px', minWidth: 0, background: 'var(--surface-card)' }}>
                                    <div className="fade-in" key={editDept.id} style={{ minWidth: 0, maxWidth: '100%' }}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, marginBottom: 20, flexWrap: 'wrap' }}>
                                            <div className="wp-pagehead">
                                                <span className="sd-panel__icon"><span className="material-icons-round" style={{ fontSize: 20 }} aria-hidden>domain</span></span>
                                                <div>
                                                    <h2 style={{ fontSize: 20, fontWeight: 700, margin: 0, color: 'var(--text-primary)', letterSpacing: '-0.02em' }}>{editDept.name}</h2>
                                                    <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: '4px 0 0' }}>Details, people and who schedules this department</p>
                                                </div>
                                            </div>
                                            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                                            <button
                                                type="button"
                                                className="btn btn-secondary btn-sm"
                                                onClick={() => moveDeptToPrimary(editDept)}
                                            >
                                                <span className="material-icons-round" style={{ fontSize: 14 }}>drive_file_move</span>
                                                Move to Primary Work Stations
                                            </button>
                                            <button
                                                type="button"
                                                className="btn btn-danger btn-sm"
                                                onClick={() => setPendingDelete({ kind: 'department', id: editDept.id, label: editDept.name })}
                                            >
                                                <span className="material-icons-round" style={{ fontSize: 14 }}>delete</span>
                                                Remove department
                                            </button>
                                            </div>
                                        </div>

                                        {/* Details and linked units on the left, the department's people on the right (one column when narrow). */}
                                        <div className="wp-cols-wrap"><div className="wp-cols">
                                        <div className="wp-col">
                                        <div className="card" style={{ padding: '16px 18px', margin: 0, background: 'var(--surface-2)', border: '1px solid var(--border-subtle)', opacity: detailLoading ? 0.88 : 1, transition: 'opacity 0.15s', minWidth: 0, maxWidth: '100%', overflow: 'hidden' }}>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 12 }}>
                                                <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Department details</div>
                                                {detailLoading ? (
                                                    <span style={{ fontSize: 11, color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 6 }}>
                                                        <span className="material-icons-round" style={{ fontSize: 14 }}>hourglass_empty</span>
                                                        Loading…
                                                    </span>
                                                ) : null}
                                            </div>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, marginBottom: 6 }}>
                                                <label className="label" htmlFor="dept-detail-name" style={{ marginBottom: 0 }}>Name</label>
                                                <span style={{ fontSize: 11, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>
                                                    {detailName.length}/{DEPARTMENT_NAME_MAX_LENGTH}
                                                </span>
                                            </div>
                                            <input
                                                id="dept-detail-name"
                                                className="input"
                                                value={detailName}
                                                maxLength={DEPARTMENT_NAME_MAX_LENGTH}
                                                disabled={detailLoading || savingDeptDetails}
                                                onChange={e => setDetailName(e.target.value.slice(0, DEPARTMENT_NAME_MAX_LENGTH))}
                                                style={{ fontSize: 13, marginBottom: 12, boxSizing: 'border-box' }}
                                            />
                                            <label className="label" htmlFor="dept-detail-desc" style={{ marginBottom: 6 }}>Description</label>
                                            <textarea
                                                id="dept-detail-desc"
                                                className="input"
                                                value={detailDescription}
                                                maxLength={DEPARTMENT_DESCRIPTION_MAX_LENGTH}
                                                disabled={detailLoading || savingDeptDetails}
                                                onChange={e => setDetailDescription(e.target.value.slice(0, DEPARTMENT_DESCRIPTION_MAX_LENGTH))}
                                                rows={3}
                                                style={{
                                                    fontSize: 13,
                                                    marginBottom: 8,
                                                    minHeight: 72,
                                                    resize: 'vertical',
                                                    boxSizing: 'border-box',
                                                    width: '100%',
                                                    maxWidth: '100%',
                                                    minWidth: 0,
                                                    overflowWrap: 'anywhere',
                                                    wordBreak: 'break-word',
                                                }}
                                            />
                                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                                                <span style={{ fontSize: 11, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
                                                    {detailDescription.length}/{DEPARTMENT_DESCRIPTION_MAX_LENGTH}
                                                </span>
                                                <button
                                                    type="button"
                                                    className="btn btn-primary btn-sm"
                                                    onClick={updateDepartmentDetails}
                                                    disabled={!deptDetailsDirty || savingDeptDetails || detailLoading}
                                                >
                                                    {savingDeptDetails ? 'Saving…' : 'Save details'}
                                                </button>
                                            </div>
                                        </div>
                                        <div className="card" style={{ padding: '16px 18px', margin: 0, background: 'var(--surface-2)', border: '1px solid var(--border-subtle)' }}>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                                                <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Department units/workstations</div>
                                                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{selectedDepartmentUnits.length}</span>
                                            </div>
                                            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                                {selectedDepartmentUnits.map(u => (
                                                    <div key={u.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', background: 'var(--surface-card)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-md)' }}>
                                                        <span className="material-icons-round" style={{ fontSize: 16, color: 'var(--helix-primary)', flexShrink: 0 }}>medical_services</span>
                                                        <div style={{ flex: 1, minWidth: 0 }}>
                                                            <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{u.name}</div>
                                                            {u.description ? (
                                                                <div style={{ fontSize: 11, color: 'var(--text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{u.description}</div>
                                                            ) : null}
                                                        </div>
                                                        <button
                                                            type="button"
                                                            className="btn btn-ghost btn-sm"
                                                            onClick={() => setPendingDelete({ kind: 'unit', id: u.id, label: u.name })}
                                                            title="Delete unit"
                                                            aria-label={`Delete ${u.name}`}
                                                            style={{ color: 'var(--danger, #dc2626)' }}
                                                        >
                                                            <span className="material-icons-round" style={{ fontSize: 14 }}>delete</span>
                                                        </button>
                                                    </div>
                                                ))}
                                                {selectedDepartmentUnits.length === 0 ? (
                                                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>No units linked to this department.</div>
                                                ) : null}
                                            </div>
                                        </div>
                                        </div>
                                        <WorkstationPeople
                                            key={editDept.id}
                                            departmentId={editDept.id}
                                            name={editDept.name}
                                            kind="department"
                                            hasRoster={false}
                                            managerWorkstationId={editDept.workstation_id}
                                            onNotify={showToast}
                                        />
                                        </div></div>

                                    </div>
                            </section>
                        </div>
                    ) : (
                        <section className="settings-section du-card" aria-labelledby="du-depts-title">
                            <header className="du-card__head">
                                <div style={{ minWidth: 0 }}>
                                    <h2 className="du-card__title" id="du-depts-title">Other Departments</h2>
                                    <p className="du-card__count">
                                        <strong>{otherTotal} department{otherTotal !== 1 ? 's' : ''}</strong>: no inpatient beds and no roster
                                    </p>
                                </div>
                                <div className="du-card__actions">
                                    <button type="button" className="btn btn-primary" onClick={openAddForm}>
                                        <span className="material-icons-round" aria-hidden>add</span>
                                        Add department
                                    </button>
                                </div>
                            </header>

                            {otherDepartments.length > 0 ? (
                                <div className="du-filters">
                                    <div className="du-search">
                                        <span className="material-icons-round" aria-hidden>search</span>
                                        <input
                                            className="input"
                                            type="text"
                                            placeholder="Search by name"
                                            aria-label="Search departments by name"
                                            value={deptSearch}
                                            onChange={e => setDeptSearch(e.target.value)}
                                        />
                                        {deptSearch ? (
                                            <button type="button" className="du-search__clear" aria-label="Clear search" onClick={() => setDeptSearch('')}>
                                                <span className="material-icons-round" style={{ fontSize: 17 }}>close</span>
                                            </button>
                                        ) : null}
                                    </div>
                                    {deptSearch.trim() ? (
                                        <span className="du-filters__result">
                                            {otherShown} of {otherTotal} shown
                                            <button type="button" className="du-link" onClick={() => setDeptSearch('')}>Clear</button>
                                        </span>
                                    ) : null}
                                </div>
                            ) : null}

                            {loading && departments.length === 0 ? (
                                <div className="du-empty">
                                    <p className="du-empty__text" style={{ margin: '0 auto' }}>Loading departments…</p>
                                </div>
                            ) : otherTotal === 0 ? (
                                <div className="du-empty">
                                    <p className="du-empty__title">No other departments yet</p>
                                    <p className="du-empty__text">Departments with no inpatient beds and no roster, such as Administration, are listed here.</p>
                                    <button type="button" className="btn btn-primary" onClick={openAddForm}>
                                        <span className="material-icons-round" style={{ fontSize: 17 }} aria-hidden>add</span>
                                        Add department
                                    </button>
                                </div>
                            ) : otherShown === 0 ? (
                                <div className="du-empty">
                                    <p className="du-empty__title">Nothing matches</p>
                                    <p className="du-empty__text">No department fits this search.</p>
                                    <button type="button" className="btn btn-secondary" onClick={() => setDeptSearch('')}>Clear search</button>
                                </div>
                            ) : (
                                <div className="du-table-wrap">
                                    <table className="du-table">
                                        <colgroup>
                                            <col className="du-w-dname" />
                                            <col />
                                            <col className="du-w-linked" />
                                            <col className="du-w-staff" />
                                            <col className="du-w-menu" />
                                        </colgroup>
                                        <thead>
                                            <tr>
                                                <th scope="col" className="du-th-name">Name</th>
                                                <th scope="col">Description</th>
                                                <th scope="col">Workstations under it</th>
                                                <th scope="col" className="du-col-staff">Staff</th>
                                                <th scope="col"><span className="sr-only">Actions</span></th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {filteredDepartments.map(d => {
                                                const linked = unitsPerDept.get(d.id) || 0;
                                                const openDept = () => { setRowMenu(null); setEditingDept(d.id); setDeptOpen(true); };
                                                return (
                                                    <tr
                                                        key={d.id}
                                                        className="du-row"
                                                        data-menu-open={(rowMenu?.kind === 'dept' && rowMenu.id === d.id) || undefined}
                                                        onClick={openDept}
                                                    >
                                                        <td>
                                                            <div className="du-name">
                                                                <span className="du-chev" aria-hidden />
                                                                <span className="du-name__main">
                                                                    <button type="button" className="du-name__btn" onClick={e => { e.stopPropagation(); openDept(); }}>
                                                                        {d.name}
                                                                    </button>
                                                                </span>
                                                            </div>
                                                        </td>
                                                        <td>
                                                            {d.description.trim()
                                                                ? <span className="du-desc" title={d.description}>{d.description}</span>
                                                                : <span className="du-muted">No description</span>}
                                                        </td>
                                                        <td>{linked > 0 ? linked : <span className="du-muted">None</span>}</td>
                                                        <td className="du-col-staff">{staffPill(d.member_count)}</td>
                                                        <td>
                                                            <button
                                                                type="button"
                                                                className="du-more"
                                                                aria-haspopup="menu"
                                                                aria-expanded={rowMenu?.kind === 'dept' && rowMenu.id === d.id}
                                                                aria-label={`Actions for ${d.name}`}
                                                                onClick={e => {
                                                                    e.stopPropagation();
                                                                    if (rowMenu?.kind === 'dept' && rowMenu.id === d.id) { setRowMenu(null); return; }
                                                                    const r = e.currentTarget.getBoundingClientRect();
                                                                    const below = r.bottom + 4;
                                                                    setRowMenu({
                                                                        id: d.id,
                                                                        kind: 'dept',
                                                                        left: Math.max(8, r.right - ROW_MENU_WIDTH),
                                                                        top: below + ROW_MENU_HEIGHT > window.innerHeight ? Math.max(8, r.top - ROW_MENU_HEIGHT - 4) : below,
                                                                    });
                                                                }}
                                                            >
                                                                <span className="material-icons-round" aria-hidden>more_horiz</span>
                                                            </button>
                                                        </td>
                                                    </tr>
                                                );
                                            })}
                                            {filteredOtherUnits.map(u => {
                                                const staffCount = staffCounts ? (staffCounts.get(u.id) || 0) : null;
                                                return (
                                                    <tr
                                                        key={`unit-${u.id}`}
                                                        className="du-row"
                                                        data-menu-open={(rowMenu?.kind !== 'dept' && rowMenu?.id === u.id) || undefined}
                                                        onClick={() => openUnit(u.id)}
                                                    >
                                                        <td>
                                                            <div className="du-name">
                                                                <span className="du-chev" aria-hidden />
                                                                <span className="du-name__main">
                                                                    <button type="button" className="du-name__btn" onClick={e => { e.stopPropagation(); openUnit(u.id); }}>
                                                                        {u.name}
                                                                    </button>
                                                                </span>
                                                            </div>
                                                        </td>
                                                        <td>
                                                            {(u.description || '').trim()
                                                                ? <span className="du-desc" title={u.description}>{u.description}</span>
                                                                : <span className="du-muted">Unit, no roster</span>}
                                                        </td>
                                                        <td><span className="du-muted">None</span></td>
                                                        <td className="du-col-staff">{staffPill(staffCount)}</td>
                                                        <td>
                                                            <button
                                                                type="button"
                                                                className="du-more"
                                                                aria-haspopup="menu"
                                                                aria-expanded={rowMenu?.kind !== 'dept' && rowMenu?.id === u.id}
                                                                aria-label={`Actions for ${u.name}`}
                                                                onClick={e => {
                                                                    e.stopPropagation();
                                                                    if (rowMenu?.kind !== 'dept' && rowMenu?.id === u.id) { setRowMenu(null); return; }
                                                                    const r = e.currentTarget.getBoundingClientRect();
                                                                    const below = r.bottom + 4;
                                                                    setRowMenu({
                                                                        id: u.id,
                                                                        kind: 'unit',
                                                                        left: Math.max(8, r.right - ROW_MENU_WIDTH),
                                                                        top: below + ROW_MENU_HEIGHT > window.innerHeight ? Math.max(8, r.top - ROW_MENU_HEIGHT - 4) : below,
                                                                    });
                                                                }}
                                                            >
                                                                <span className="material-icons-round" aria-hidden>more_horiz</span>
                                                            </button>
                                                        </td>
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </section>
                    )
                    )}
                    </div>
                </main>
            </div>
            {rowMenu?.kind === 'dept' ? (() => {
                const dept = departments.find(d => d.id === rowMenu.id);
                if (!dept) return null;
                return (
                    <div className="du-menu" role="menu" style={{ top: rowMenu.top, left: rowMenu.left }}>
                        <button type="button" role="menuitem" className="du-menu__item" onClick={() => { setRowMenu(null); setEditingDept(dept.id); setDeptOpen(true); }}>
                            <span className="material-icons-round" aria-hidden>edit</span>
                            <span className="du-menu__text">Edit</span>
                        </button>
                        <button type="button" role="menuitem" className="du-menu__item du-menu__item--tall" onClick={() => moveDeptToPrimary(dept)}>
                            <span className="material-icons-round" aria-hidden>arrow_upward</span>
                            <span className="du-menu__text">
                                Move to Primary Work Stations
                                <small>Gives it a roster</small>
                            </span>
                        </button>
                        <div className="du-menu__sep" role="separator" />
                        <button
                            type="button"
                            role="menuitem"
                            className="du-menu__item du-menu__item--danger"
                            onClick={() => { setRowMenu(null); setPendingDelete({ kind: 'department', id: dept.id, label: dept.name }); }}
                        >
                            <span className="material-icons-round" aria-hidden>delete_outline</span>
                            <span className="du-menu__text">Delete</span>
                        </button>
                    </div>
                );
            })() : rowMenu ? (
                <div className="du-menu" role="menu" style={{ top: rowMenu.top, left: rowMenu.left }}>
                    <button type="button" role="menuitem" className="du-menu__item" onClick={() => openUnit(rowMenu.id)}>
                        <span className="material-icons-round" aria-hidden>edit</span>
                        <span className="du-menu__text">Edit</span>
                    </button>
                    {(() => {
                        const toPrimary = units.find(u => u.id === rowMenu.id)?.workstation_type === 'other';
                        return (
                            <button
                                type="button"
                                role="menuitem"
                                className="du-menu__item du-menu__item--tall"
                                onClick={() => {
                                    const unit = units.find(u => u.id === rowMenu.id);
                                    if (unit) moveUnit(unit); else setRowMenu(null);
                                }}
                            >
                                <span className="material-icons-round" aria-hidden>{toPrimary ? 'arrow_upward' : 'arrow_downward'}</span>
                                <span className="du-menu__text">
                                    {toPrimary ? 'Move to Primary Work Stations' : 'Move to Other Departments'}
                                    <small>{toPrimary ? 'Gives it a roster' : 'Its roster is deleted'}</small>
                                </span>
                            </button>
                        );
                    })()}
                    <div className="du-menu__sep" role="separator" />
                    <button
                        type="button"
                        role="menuitem"
                        className="du-menu__item du-menu__item--danger"
                        onClick={() => {
                            const unit = units.find(u => u.id === rowMenu.id);
                            setRowMenu(null);
                            if (unit) setPendingDelete({ kind: 'unit', id: unit.id, label: unit.name });
                        }}
                    >
                        <span className="material-icons-round" aria-hidden>delete_outline</span>
                        <span className="du-menu__text">Delete</span>
                    </button>
                </div>
            ) : null}
            {pendingDelete ? (
                <div
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="departments-delete-confirm-title"
                    style={{
                        position: 'fixed',
                        inset: 0,
                        zIndex: 2000,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: 16,
                        background: 'rgba(15, 23, 42, 0.45)',
                        backdropFilter: 'blur(2px)',
                    }}
                    onClick={() => setPendingDelete(null)}
                >
                    <div
                        className="card"
                        style={{
                            width: 'min(520px, 100%)',
                            padding: '18px 18px 16px',
                            background: 'var(--surface-card)',
                            border: '1px solid var(--border-subtle)',
                            boxShadow: '0 14px 32px rgba(2, 6, 23, 0.22)',
                        }}
                        onClick={e => e.stopPropagation()}
                    >
                        <div id="departments-delete-confirm-title" style={{ fontSize: 17, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 8 }}>
                            {pendingDelete.kind === 'move-to-other' ? 'Move to Other Departments' : 'Confirm deletion'}
                        </div>
                        <p style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.5, margin: 0 }}>
                            {pendingDelete.kind === 'department' ? (
                                <>Delete department <strong>{pendingDelete.label}</strong>? This cannot be undone.</>
                            ) : pendingDelete.kind === 'move-to-other' ? (() => {
                                const unit = units.find(u => u.id === pendingDelete.id);
                                const rooms = unit?.room_count || unit?.rooms?.length || 0;
                                const beds = unit?.bed_count || 0;
                                const occupied = unit?.occupied_count || 0;
                                const staff = staffCounts?.get(pendingDelete.id) || 0;
                                const parts = [
                                    'its rosters',
                                    rooms > 0 ? `${rooms} room${rooms === 1 ? '' : 's'}` : '',
                                    beds > 0 ? `${beds} bed${beds === 1 ? '' : 's'}` : '',
                                ].filter(Boolean);
                                return (
                                    <>
                                        Move <strong>{pendingDelete.label}</strong> to Other Departments? It stops being a workstation, so {parts.join(', ')} are removed
                                        {staff > 0 ? <>, and {staff} staff member{staff === 1 ? '' : 's'} lose it as a workstation</> : null}.
                                        {occupied > 0
                                            ? <> Free {occupied} occupied bed{occupied === 1 ? '' : 's'} first or the move will fail.</>
                                            : <> This cannot be undone.</>}
                                    </>
                                );
                            })() : (() => {
                                const unit = units.find(u => u.id === pendingDelete.id);
                                const rooms = unit?.room_count || unit?.rooms?.length || 0;
                                const beds = unit?.bed_count || 0;
                                const occupied = unit?.occupied_count || 0;
                                const parts = [
                                    rooms > 0 ? `${rooms} room${rooms === 1 ? '' : 's'}` : '',
                                    beds > 0 ? `${beds} bed${beds === 1 ? '' : 's'}` : '',
                                ].filter(Boolean);
                                return (
                                    <>
                                        Delete unit <strong>{pendingDelete.label}</strong>?
                                        {parts.length > 0 ? <> This also deletes {parts.join(' and ')}.</> : null}
                                        {occupied > 0
                                            ? <> Free {occupied} occupied bed{occupied === 1 ? '' : 's'} first or delete will fail.</>
                                            : <> This cannot be undone.</>}
                                    </>
                                );
                            })()}
                        </p>
                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
                            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPendingDelete(null)}>
                                Cancel
                            </button>
                            <button type="button" className="btn btn-danger btn-sm" onClick={confirmPendingDelete} disabled={deleteInProgress}>
                                {pendingDelete.kind === 'move-to-other'
                                    ? (deleteInProgress ? 'Moving…' : 'Move')
                                    : (deleteInProgress ? 'Deleting…' : 'Delete')}
                            </button>
                        </div>
                    </div>
                </div>
            ) : null}
            {moveTarget ? (
                <MoveWorkstationDialog
                    target={moveTarget}
                    schedulingOnly={schedulingOnly}
                    onClose={() => setMoveTarget(null)}
                    onMoved={result => { void handleMoved(result); }}
                />
            ) : null}
        </>
    );
}
