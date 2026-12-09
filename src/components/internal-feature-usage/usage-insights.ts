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

/** Another feature that some of this feature's users also used. pct = users ÷ this feature's users. */
export type AlsoUses = { id: string; label: string; users: number; pct: number };

/** One feature's users split into those who used only it and those who also used others. */
export type FeatureReach = {
    id: string;
    label: string;
    users: number;
    only_this: number;
    also_others: number;
    also_others_pct: number;
    /** Opens (questions for Ask Nexa). null on older backends. */
    opens: number | null;
    /** Opens by the middle user of this feature. */
    median_opens: number | null;
    /** Opens by the heaviest user, and their share of all opens. */
    top_user_opens: number | null;
    top_user_share_pct: number | null;
    /** People who used it on 2+ different days. */
    repeat_users: number | null;
    repeat_users_pct: number | null;
    /** Sorted by users, highest first; a missing pair means 0. Not symmetric. */
    also_uses: AlsoUses[];
};

/** People grouped by how many features they used: bands 1 / 2–3 / 4–6 / 7+ (max 0 = no limit). */
export type BreadthBand = { label: string; min: number; max: number; users: number; pct: number };

/** An exact set of features some people used. Each person is in one combination. */
export type FeatureCombination = {
    features: string[];
    labels: string[];
    users: number;
    pct: number;
};

/** How features overlap across all of them at once (Dec 2026 shape; pairs/only were removed). */
export type FeatureOverlap = {
    /** Different people who used any feature: the true headline, never the sum of features. */
    users_with_any_feature: number;
    multi_feature_users: number;
    multi_feature_pct: number;
    avg_features_per_user: number;
    median_features_per_user: number | null;
    breadth: BreadthBand[];
    /** All feature opens in the window, and per person who used any feature. */
    opens: number | null;
    opens_per_user: number | null;
    median_opens_per_user: number | null;
    features_per_user: { features: number; users: number }[];
    by_feature: FeatureReach[];
    combinations: FeatureCombination[];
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
    return {
        users_with_any_feature: num(r.users_with_any_feature),
        multi_feature_users: num(r.multi_feature_users),
        multi_feature_pct: num(r.multi_feature_pct),
        avg_features_per_user: num(r.avg_features_per_user),
        median_features_per_user: optNum(r.median_features_per_user),
        breadth: list(r.breadth).flatMap((item): BreadthBand[] => {
            const b = rec(item);
            if (!b) return [];
            const min = num(b.min);
            const max = num(b.max);
            const label = str(b.label) || (max === 0 ? `${min}+` : min === max ? String(min) : `${min}–${max}`);
            return [{ label, min, max, users: num(b.users), pct: num(b.pct) }];
        }).sort((x, y) => x.min - y.min),
        opens: optNum(r.opens),
        opens_per_user: optNum(r.opens_per_user),
        median_opens_per_user: optNum(r.median_opens_per_user),
        features_per_user: list(r.features_per_user)
            .flatMap(item => {
                const f = rec(item);
                return f ? [{ features: num(f.features), users: num(f.users) }] : [];
            })
            .filter(row => row.features > 0)
            .sort((x, y) => x.features - y.features),
        by_feature: list(r.by_feature).flatMap((item): FeatureReach[] => {
            const f = rec(item);
            const id = f ? str(f.id) : '';
            if (!f || !id) return [];
            const users = num(f.users);
            const only = num(f.only_this);
            const also = f.also_others !== undefined ? num(f.also_others) : Math.max(0, users - only);
            return [{
                id,
                label: str(f.label) || id,
                users,
                only_this: only,
                also_others: also,
                also_others_pct: f.also_others_pct !== undefined ? num(f.also_others_pct) : (users > 0 ? (also / users) * 100 : 0),
                opens: optNum(f.opens),
                median_opens: optNum(f.median_opens),
                top_user_opens: optNum(f.top_user_opens),
                top_user_share_pct: optNum(f.top_user_share_pct),
                repeat_users: optNum(f.repeat_users),
                repeat_users_pct: optNum(f.repeat_users_pct),
                also_uses: list(f.also_uses).flatMap((item): AlsoUses[] => {
                    const a = rec(item);
                    const otherId = a ? str(a.id) : '';
                    if (!a || !otherId || otherId === id) return [];
                    const n = num(a.users);
                    return [{ id: otherId, label: str(a.label) || otherId, users: n, pct: a.pct !== undefined ? num(a.pct) : (users > 0 ? (n / users) * 100 : 0) }];
                }).sort((x, y) => y.users - x.users),
            }];
        }),
        combinations: list(r.combinations).flatMap((item): FeatureCombination[] => {
            const c = rec(item);
            if (!c) return [];
            const features = list(c.features).map(str).filter(Boolean);
            if (!features.length) return [];
            const labels = list(c.labels).map(str);
            return [{
                features,
                labels: features.map((id, i) => labels[i] || id),
                users: num(c.users),
                pct: num(c.pct),
            }];
        }),
    };
}

export function parseUsageInsights(raw: unknown): UsageInsights {
    const r = rec(raw) || {};
    return {
        active_users: parseActiveUsers(r.active_users),
        feature_overlap: parseFeatureOverlap(r.feature_overlap),
    };
}
