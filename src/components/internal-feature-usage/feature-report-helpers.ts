import type { FeatureUsageDay } from '@/lib/feature-usage-metrics';

/** Feature colours and the trend helper for the internal Feature usage page. */

/**
 * Tableau 10, in its standard order, then the Tableau 20 colours that are not already in it.
 * A fixed colour for each known feature, so it's the same everywhere and never shifts when
 * features are added or filtered. The most-used features get the first, most distinct colours.
 */
export const KNOWN_FEATURE_COLORS: Record<string, string> = {
    ask_helix: '#4E79A7', // blue
    reminders: '#F28E2B', // orange
    calculators: '#E15759', // red
    stg: '#76B7B2', // teal
    helptree_faq: '#59A14F', // green
    protocols: '#EDC948', // yellow
    medicines: '#B07AA1', // purple
    converters: '#FF9DA7', // pink
    helptree_howto: '#9C755F', // brown
    immunization_schedule: '#BAB0AC', // grey
    diabetes: '#A0CBE8', // light blue
    malaria: '#FFBE7D', // light orange
    eml: '#8CD17D', // light green
    glossary: '#B6992D', // olive
    hypertension: '#499894', // dark teal
};

/** Remaining Tableau 20 colours, for features not in the list above (new ones). */
const FEATURE_COLORS = [
    '#D37295',
    '#86BCB6',
    '#F1CE63',
    '#79706E',
    '#D4A6C8',
    '#D7B5A6',
    '#FF9D9A',
    '#FABFD2',
];

export function colorAt(index: number): string {
    return FEATURE_COLORS[index % FEATURE_COLORS.length];
}

/** % change from the first half of the window to the second, or null with under 4 days. */
export function halfWindowTrend(byDay: FeatureUsageDay[], key: 'users' | 'avg_active_minutes'): number | null {
    if (byDay.length < 4) return null;
    const mid = Math.floor(byDay.length / 2);
    const first = byDay.slice(0, mid);
    const second = byDay.slice(mid);
    const avg = (rows: FeatureUsageDay[]) =>
        rows.reduce((sum, row) => sum + row[key], 0) / Math.max(rows.length, 1);
    const a = avg(first);
    const b = avg(second);
    if (a === 0 && b === 0) return 0;
    if (a === 0) return 100;
    return ((b - a) / a) * 100;
}
