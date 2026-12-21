/**
 * Active staff broken down by sign-in role, job title, qualification, rank, specialty, job category,
 * job type, gender and (once the backend sends `staff_experience`) experience, from
 * GET /usage-metrics (`staff_*`). A snapshot of active staff now, not the date range.
 *
 * The proxy passes the backend payload through untouched, so the parser is lenient about shape:
 *   { total_staff, buckets: [{ label, count, percent }] }   the documented shape
 *   [{ label, count }] or [["Label", 3]]                    a bare list
 *   { "Label": 3 }                                          a label → count map (also under `buckets`)
 * Counts may be numbers or numeric strings. Percentages are always worked out here from the counts
 * (the backend's `percent` could be 0–1 or 0–100), so they agree with the numbers beside them.
 */

export type BreakdownBucket = {
    label: string;
    count: number;
    /** Share of the breakdown's `total`, 0–100. */
    percent: number;
    /** Staff with nothing on their profile for this field. */
    unspecified: boolean;
    /** The folded "Other" row made by `topBuckets`. */
    other?: boolean;
    /** On the "Other" row: how many values it folds together (`count` is still staff). */
    folded?: number;
};

export type StaffBreakdown = {
    /** Staff the percentages are out of. */
    total: number;
    /** Named values first, "Not filled in" (at most one) last. Never empty, never zero counts. */
    buckets: BreakdownBucket[];
    /** Counts add up to more than `total`: people sit under more than one value. */
    overlaps: boolean;
    /** Staff in `total` that no bucket accounts for (0 when the counts overlap). */
    uncounted: number;
};

export type BreakdownKey =
    | 'role' | 'title' | 'qualification' | 'rank' | 'specialty' | 'category' | 'type' | 'gender' | 'experience';

type BreakdownDef = {
    key: BreakdownKey;
    /** Payload fields, first match wins. */
    fields: string[];
    /** Field-specific bucket label key, tried before the generic ones. */
    labelKey: string;
    /** Name on the tab. */
    name: string;
    /** Lower-case plural for sentences ("No specialties recorded yet"). */
    plural: string;
    /** Keep the backend's order (bands such as "0–2 years") instead of sorting by count. */
    ordered?: boolean;
};

/** Tabs in display order. */
export const BREAKDOWNS: BreakdownDef[] = [
    { key: 'role', fields: ['staff_by_role', 'staff_roles'], labelKey: 'role', name: 'Sign-in role', plural: 'sign-in roles' },
    { key: 'title', fields: ['staff_job_titles', 'staff_by_job_title'], labelKey: 'job_title', name: 'Job title', plural: 'job titles' },
    { key: 'qualification', fields: ['staff_qualifications', 'staff_by_qualification'], labelKey: 'qualification', name: 'Qualification', plural: 'qualifications' },
    { key: 'rank', fields: ['staff_ranks', 'staff_by_rank'], labelKey: 'rank', name: 'Rank', plural: 'ranks' },
    { key: 'specialty', fields: ['staff_specialties', 'staff_by_specialty'], labelKey: 'specialty', name: 'Specialty', plural: 'specialties' },
    { key: 'category', fields: ['staff_job_categories', 'staff_by_job_category'], labelKey: 'job_category', name: 'Job category', plural: 'job categories' },
    { key: 'type', fields: ['staff_job_types', 'staff_by_job_type'], labelKey: 'job_type', name: 'Job type', plural: 'job types' },
    { key: 'gender', fields: ['staff_gender', 'staff_genders', 'staff_by_gender'], labelKey: 'gender', name: 'Gender', plural: 'genders' },
    { key: 'experience', fields: ['staff_experience', 'staff_by_experience'], labelKey: 'experience', name: 'Experience', plural: 'experience bands', ordered: true },
];

export type StaffDoctors = { doctors: number; nonDoctors: number; total: number; percent: number };

export type StaffBreakdowns = {
    byKey: Partial<Record<BreakdownKey, StaffBreakdown>>;
    doctors: StaffDoctors | null;
    /** Active staff the breakdowns cover. */
    total: number;
};

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Rec : null);

/** A count: a finite number or numeric string, never negative; anything else is null. */
function count(v: unknown): number | null {
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
    return Number.isFinite(n) ? Math.max(0, n) : null;
}

function firstCount(r: Rec, keys: string[]): number | null {
    for (const k of keys) {
        const n = count(r[k]);
        if (n !== null) return n;
    }
    return null;
}

const TOTAL_KEYS = ['total_staff', 'total', 'total_count', 'staff_total'];
const LIST_KEYS = ['buckets', 'items', 'data', 'breakdown', 'values', 'rows', 'results'];
const LABEL_KEYS = ['label', 'name', 'display_name', 'title', 'key', 'bucket', 'band', 'range', 'value'];
const COUNT_KEYS = ['count', 'staff_count', 'total_staff', 'total', 'users', 'staff', 'n', 'value'];
const UNSPECIFIED = new Set([
    '', '-', '—', 'unspecified', 'unknown', 'null', 'undefined', 'n/a', 'na', 'not specified', 'not set', 'not provided', 'not filled in',
]);

export const UNSPECIFIED_LABEL = 'Not filled in';

/** Sentence case for raw values like "permanent", "full_time" or "FULL_TIME"; names people typed stay as they are. */
function displayLabel(raw: string): string {
    const lower = /^[a-z][a-z0-9_ -]*$/.test(raw);
    const upperSnake = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/.test(raw);
    if (!lower && !upperSnake) return raw;
    const words = raw.toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ');
    return words.charAt(0).toUpperCase() + words.slice(1);
}

type RawBucket = { label: string; count: number; unspecified: boolean };

function readBucket(item: unknown, labelKey: string): RawBucket | null {
    let rawLabel: unknown;
    let n: number | null;
    if (Array.isArray(item)) {
        // ["Label", 3]
        [rawLabel] = item;
        n = count(item[1]);
    } else {
        const b = rec(item);
        if (!b) return null;
        // The display `label` wins over the raw field value when both are sent.
        const key = ['label', labelKey, ...LABEL_KEYS].find(k => {
            if (!(k in b)) return false;
            const v = b[k];
            // `value` is a label only when it isn't the count.
            return v === null || (typeof v === 'string' && (k !== 'value' || count(v) === null)) || (typeof v === 'number' && k === labelKey);
        });
        rawLabel = key ? b[key] : null;
        n = firstCount(b, COUNT_KEYS.filter(k => k !== key));
    }
    if (n === null || n <= 0) return null;
    const value = rawLabel === null || rawLabel === undefined ? '' : String(rawLabel).replace(/\s+/g, ' ').trim();
    const unspecified = UNSPECIFIED.has(value.toLowerCase());
    return { label: unspecified ? UNSPECIFIED_LABEL : displayLabel(value), count: n, unspecified };
}

type RawBreakdown = { declaredTotal: number; named: RawBucket[]; unspecified: number; sum: number };

function readBreakdown(raw: unknown, def: BreakdownDef): RawBreakdown | null {
    const r = rec(raw);
    let list: unknown = raw;
    let declaredTotal = 0;
    if (r) {
        declaredTotal = firstCount(r, TOTAL_KEYS) ?? 0;
        const listKey = LIST_KEYS.find(k => Array.isArray(r[k]) || rec(r[k]));
        list = listKey ? r[listKey] : r;
    }
    // A label → count map, e.g. { male: 12, female: 20 }.
    const map = rec(list);
    const items: unknown[] = Array.isArray(list)
        ? list
        : map
            ? Object.entries(map).filter(([k, v]) => !TOTAL_KEYS.includes(k) && count(v) !== null)
            : [];

    // Merge repeats that differ only in case or spacing ("BSc" / "BSC" / "Bsc ", "" / "unspecified")
    // so every row is one value, shown in the spelling most staff used.
    const byLabel = new Map<string, RawBucket & { spellings: Map<string, number> }>();
    let unspecified = 0;
    for (const item of items) {
        const b = readBucket(item, def.labelKey);
        if (!b) continue;
        if (b.unspecified) {
            unspecified += b.count;
            continue;
        }
        const id = b.label.toLowerCase();
        const seen = byLabel.get(id) ?? { ...b, count: 0, spellings: new Map<string, number>() };
        seen.count += b.count;
        seen.spellings.set(b.label, (seen.spellings.get(b.label) ?? 0) + b.count);
        byLabel.set(id, seen);
    }
    const named = [...byLabel.values()].map(({ spellings, ...b }): RawBucket => ({
        ...b,
        label: [...spellings].reduce((best, s) => (s[1] > best[1] ? s : best))[0],
    }));
    if (!def.ordered) named.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, undefined, { numeric: true }));
    const sum = named.reduce((s, b) => s + b.count, unspecified);
    if (sum <= 0) return null;
    return { declaredTotal, named, unspecified, sum };
}

function readDoctors(raw: unknown): StaffDoctors | null {
    const d = rec(raw);
    if (!d) return null;
    const doctors = firstCount(d, ['doctors', 'doctor_count', 'doctors_count']);
    const others = firstCount(d, ['non_doctors', 'non_doctor_count', 'others']);
    const declared = firstCount(d, TOTAL_KEYS) ?? 0;
    const total = Math.max(declared, (doctors ?? 0) + (others ?? 0));
    if (total <= 0 || (doctors === null && others === null)) return null;
    const docs = Math.min(doctors ?? total - (others ?? 0), total);
    return { doctors: docs, nonDoctors: total - docs, total, percent: (docs / total) * 100 };
}

/** Null when the payload has no usable staff breakdown at all (the card is hidden then). */
export function parseStaffBreakdowns(data: unknown): StaffBreakdowns | null {
    const r = rec(data);
    if (!r) return null;

    const raws: Array<{ def: BreakdownDef; raw: RawBreakdown }> = [];
    for (const def of BREAKDOWNS) {
        const field = def.fields.find(f => r[f] !== undefined && r[f] !== null);
        const raw = field ? readBreakdown(r[field], def) : null;
        if (raw) raws.push({ def, raw });
    }
    const doctors = readDoctors(r.staff_doctors);
    if (!raws.length && !doctors) return null;

    // Active staff: the largest total the backend states; failing that, the largest head count seen.
    // Sign-in roles are left out of that guess because one person can hold several.
    const declared = Math.max(0, doctors?.total ?? 0, ...raws.map(x => x.raw.declaredTotal));
    const sums = raws.filter(x => x.def.key !== 'role').map(x => x.raw.sum);
    const total = declared || Math.max(0, ...(sums.length ? sums : raws.map(x => x.raw.sum)));

    const byKey: StaffBreakdowns['byKey'] = {};
    for (const { def, raw } of raws) {
        const largest = Math.max(raw.unspecified, ...raw.named.map(b => b.count));
        // No bar can be more than everyone, whatever total was stated.
        const own = Math.max(raw.declaredTotal || total || raw.sum, largest);
        const pct = (n: number) => (n / own) * 100;
        const buckets: BreakdownBucket[] = raw.named.map(b => ({ ...b, percent: pct(b.count) }));
        if (raw.unspecified > 0) {
            buckets.push({ label: UNSPECIFIED_LABEL, count: raw.unspecified, percent: pct(raw.unspecified), unspecified: true });
        }
        byKey[def.key] = { total: own, buckets, overlaps: raw.sum > own, uncounted: Math.max(0, own - raw.sum) };
    }
    return { byKey, doctors, total };
}

/**
 * The top `limit` named values, then one "Other" row for the rest (`folded` says how many values,
 * `count` how many staff); "Not filled in" is always kept, last. A lone leftover value is shown as itself.
 */
export function topBuckets(breakdown: StaffBreakdown, limit = 8): BreakdownBucket[] {
    const named = breakdown.buckets.filter(b => !b.unspecified);
    const unspecified = breakdown.buckets.filter(b => b.unspecified);
    if (named.length <= limit + 1) return breakdown.buckets;
    const rest = named.slice(limit);
    const n = rest.reduce((sum, b) => sum + b.count, 0);
    return [
        ...named.slice(0, limit),
        { label: 'Other', folded: rest.length, count: n, percent: breakdown.total > 0 ? (n / breakdown.total) * 100 : 0, unspecified: false, other: true },
        ...unspecified,
    ];
}
