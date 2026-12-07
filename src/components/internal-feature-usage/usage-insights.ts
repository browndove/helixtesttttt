/**
 * Extra fields on GET /feature-usage-metrics (Dec 2026): headcounts (`active_users`) and how
 * features overlap (`feature_overlap`). Parsed from the raw response so older backends that
 * don't send them simply leave these null.
 */

export type ActiveUsers = {
    /** Distinct people who opened or signed in to the mobile app in the 7 days ending at `to`. */
    weekly_active_users: number | null;
    /** The same over 30 days ending at `to`. */
    monthly_active_users: number | null;
    /** Most people active in any single UTC hour of the window. */
    peak_concurrent_users: number | null;
    /** People who opened at least one clinical tool (guidelines, medicines, calculators, …) in the window. */
    clinical_tool_users: number | null;
};

export type OverlapPair = {
    a: string;
    a_label: string;
    a_users: number;
    b: string;
    b_label: string;
    b_users: number;
    both: number;
    a_also_b_pct: number;
    b_also_a_pct: number;
    overlap_pct: number;
};

export type FeatureOverlap = {
    users_with_any_feature: number;
    features_per_user: { features: number; users: number }[];
    only: { id: string; label: string; users: number }[];
    pairs: OverlapPair[];
};

export type UsageInsights = {
    active_users: ActiveUsers | null;
    feature_overlap: FeatureOverlap | null;
};

const rec = (v: unknown): Record<string, unknown> | null =>
    v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** A finite number, or null when the field is missing or not numeric. */
const optNum = (v: unknown): number | null => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
};

const num = (v: unknown): number => optNum(v) ?? 0;
const str = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');

function parseActiveUsers(raw: unknown): ActiveUsers | null {
    const r = rec(raw);
    if (!r) return null;
    const parsed: ActiveUsers = {
        weekly_active_users: optNum(r.weekly_active_users),
        monthly_active_users: optNum(r.monthly_active_users),
        peak_concurrent_users: optNum(r.peak_concurrent_users),
        clinical_tool_users: optNum(r.clinical_tool_users),
    };
    return Object.values(parsed).some(v => v !== null) ? parsed : null;
}

function parseFeatureOverlap(raw: unknown): FeatureOverlap | null {
    const r = rec(raw);
    if (!r) return null;
    const list = (v: unknown) => (Array.isArray(v) ? v : []);
    const pairs = list(r.pairs).flatMap((item): OverlapPair[] => {
        const p = rec(item);
        const a = p ? str(p.a) : '';
        const b = p ? str(p.b) : '';
        if (!p || !a || !b) return [];
        return [{
            a,
            a_label: str(p.a_label) || a,
            a_users: num(p.a_users),
            b,
            b_label: str(p.b_label) || b,
            b_users: num(p.b_users),
            both: num(p.both),
            a_also_b_pct: num(p.a_also_b_pct),
            b_also_a_pct: num(p.b_also_a_pct),
            overlap_pct: num(p.overlap_pct),
        }];
    });
    return {
        users_with_any_feature: num(r.users_with_any_feature),
        features_per_user: list(r.features_per_user)
            .flatMap(item => {
                const f = rec(item);
                return f ? [{ features: num(f.features), users: num(f.users) }] : [];
            })
            .filter(row => row.features > 0)
            .sort((x, y) => x.features - y.features),
        only: list(r.only).flatMap(item => {
            const o = rec(item);
            const id = o ? str(o.id) : '';
            return o && id ? [{ id, label: str(o.label) || id, users: num(o.users) }] : [];
        }),
        pairs,
    };
}

export function parseUsageInsights(raw: unknown): UsageInsights {
    const r = rec(raw) || {};
    return {
        active_users: parseActiveUsers(r.active_users),
        feature_overlap: parseFeatureOverlap(r.feature_overlap),
    };
}
