/**
 * Active staff broken down by sign-in role, job title, qualification, rank, specialty, job category,
 * job type and gender, from GET /usage-metrics (`staff_*`). These are a snapshot of active staff now,
 * not the date range. "unspecified" is people who never filled the field in.
 */

export type BreakdownBucket = { label: string; count: number; percent: number; unspecified: boolean };
export type StaffBreakdown = { total: number; buckets: BreakdownBucket[] };

export type BreakdownKey =
    | 'role' | 'title' | 'qualification' | 'rank' | 'specialty' | 'category' | 'type' | 'gender';

/** Tabs in display order: the field, the bucket's label key, and how it's named on screen. */
export const BREAKDOWNS: Array<{ key: BreakdownKey; field: string; labelKey: string; name: string }> = [
    { key: 'role', field: 'staff_by_role', labelKey: 'label', name: 'Sign-in role' },
    { key: 'title', field: 'staff_job_titles', labelKey: 'job_title', name: 'Job title' },
    { key: 'qualification', field: 'staff_qualifications', labelKey: 'label', name: 'Qualification' },
    { key: 'rank', field: 'staff_ranks', labelKey: 'label', name: 'Rank' },
    { key: 'specialty', field: 'staff_specialties', labelKey: 'label', name: 'Specialty' },
    { key: 'category', field: 'staff_job_categories', labelKey: 'label', name: 'Job category' },
    { key: 'type', field: 'staff_job_types', labelKey: 'label', name: 'Job type' },
    { key: 'gender', field: 'staff_gender', labelKey: 'gender', name: 'Gender' },
];

export type StaffDoctors = { doctors: number; nonDoctors: number; total: number; percent: number };

export type StaffBreakdowns = {
    byKey: Partial<Record<BreakdownKey, StaffBreakdown>>;
    doctors: StaffDoctors | null;
    /** Active staff the breakdowns cover. */
    total: number;
};

const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** Sentence case for raw values like "permanent" or "male"; names people typed stay as they are. */
function displayLabel(raw: string): string {
    if (/^[a-z][a-z_ ]*$/.test(raw)) {
        const words = raw.replace(/_/g, ' ');
        return words.charAt(0).toUpperCase() + words.slice(1);
    }
    return raw;
}

function parseBreakdown(raw: unknown, labelKey: string): StaffBreakdown | null {
    const r = rec(raw);
    if (!r || !Array.isArray(r.buckets)) return null;
    const total = num(r.total_staff);
    const buckets = r.buckets.flatMap((item): BreakdownBucket[] => {
        const b = rec(item);
        if (!b) return [];
        const value = String(b[labelKey] ?? b.label ?? '').trim();
        const unspecified = !value || value.toLowerCase() === 'unspecified';
        const count = num(b.count);
        return [{
            label: unspecified ? 'Not filled in' : displayLabel(value),
            count,
            percent: typeof b.percent === 'number' ? b.percent : total > 0 ? (count / total) * 100 : 0,
            unspecified,
        }];
    }).sort((a, b) => b.count - a.count);
    return { total, buckets };
}

export function parseStaffBreakdowns(data: unknown): StaffBreakdowns | null {
    const r = rec(data);
    if (!r) return null;
    const byKey: StaffBreakdowns['byKey'] = {};
    let total = 0;
    for (const b of BREAKDOWNS) {
        const parsed = parseBreakdown(r[b.field], b.labelKey);
        if (parsed) {
            byKey[b.key] = parsed;
            total = Math.max(total, parsed.total);
        }
    }
    const d = rec(r.staff_doctors);
    const doctors = d
        ? { doctors: num(d.doctors), nonDoctors: num(d.non_doctors), total: num(d.total_staff), percent: num(d.doctor_percent) }
        : null;
    if (!Object.keys(byKey).length && !doctors) return null;
    return { byKey, doctors, total: Math.max(total, doctors?.total ?? 0) };
}

/** The top `limit` named values, then "Other" for the rest; "Not filled in" is always kept, last. */
export function topBuckets(breakdown: StaffBreakdown, limit = 8): Array<BreakdownBucket & { other?: boolean }> {
    const named = breakdown.buckets.filter(b => !b.unspecified);
    const unspecified = breakdown.buckets.filter(b => b.unspecified);
    const shown: Array<BreakdownBucket & { other?: boolean }> = named.slice(0, limit);
    const rest = named.slice(limit);
    if (rest.length) {
        const count = rest.reduce((sum, b) => sum + b.count, 0);
        const percent = rest.reduce((sum, b) => sum + b.percent, 0);
        shown.push({ label: `Other (${rest.length})`, count, percent, unspecified: false, other: true });
    }
    return [...shown, ...unspecified];
}
