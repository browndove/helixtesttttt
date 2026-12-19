import type { ApexOptions } from 'apexcharts';

/**
 * One look for every Analytics chart: the palette, type, grid, axes, tooltip and legend.
 * Build chart options with `chartOptions({...})` so each chart only states what's specific to it.
 */

/**
 * Categorical colours in fixed order (Helix blue first). Validated for colour-blind separation
 * between neighbours; aqua, yellow and pink are low-contrast on white, so charts using them keep
 * a legend or labels. Assign by series index, never cycle past the end: fold extras into "Other".
 */
export const SERIES = ['#2980d3', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948'] as const;

/** Single-hue blue ramp for one-measure charts and magnitude (light → dark). */
export const BLUE = {
    100: '#cde2fb',
    200: '#9ec5f4',
    300: '#6da7ec',
    400: '#3987e5',
    500: '#2980d3',
    600: '#1c5cab',
    700: '#104281',
} as const;

/** Status colours: only for good / warning / bad states, always with a label or icon. */
export const STATUS = {
    good: '#1a8f4c',
    warning: '#c98500',
    critical: '#d64541',
    neutral: '#8a94a3',
} as const;

/** "Other" / remainder buckets. */
export const OTHER = '#c7ced8';

export const CHART_FONT = 'system-ui, -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif';

const axisLabel = { colors: 'var(--text-secondary)', fontSize: '11px', fontFamily: CHART_FONT, fontWeight: 400 };

export const BASE_CHART_OPTIONS: ApexOptions = {
    chart: {
        fontFamily: CHART_FONT,
        foreColor: 'var(--text-secondary)',
        toolbar: { show: false },
        zoom: { enabled: false },
        background: 'transparent',
        animations: { enabled: true, speed: 450 },
        parentHeightOffset: 0,
    },
    colors: [...SERIES],
    dataLabels: { enabled: false },
    grid: {
        borderColor: 'rgba(15, 23, 42, 0.07)',
        strokeDashArray: 0,
        padding: { left: 4, right: 8, top: 0, bottom: 0 },
        xaxis: { lines: { show: false } },
        yaxis: { lines: { show: true } },
    },
    stroke: { width: 2, curve: 'smooth', lineCap: 'round' },
    markers: { size: 0, strokeWidth: 2, strokeColors: '#fff', hover: { size: 5 } },
    xaxis: {
        labels: { style: axisLabel },
        axisBorder: { show: false },
        axisTicks: { show: false },
        crosshairs: { stroke: { color: 'rgba(15, 23, 42, 0.18)', width: 1, dashArray: 0 } },
        tooltip: { enabled: false },
    },
    yaxis: { labels: { style: axisLabel } },
    legend: {
        show: true,
        position: 'bottom',
        horizontalAlign: 'left',
        fontSize: '12px',
        fontFamily: CHART_FONT,
        labels: { colors: 'var(--text-secondary)' },
        markers: { size: 5, shape: 'circle', strokeWidth: 0 },
        itemMargin: { horizontal: 10, vertical: 2 },
    },
    tooltip: {
        theme: 'light',
        style: { fontSize: '12px', fontFamily: CHART_FONT },
        marker: { show: true },
    },
    plotOptions: {
        bar: { borderRadius: 4, borderRadiusApplication: 'end', columnWidth: '52%', barHeight: '62%' },
        pie: { donut: { size: '72%' }, expandOnClick: false },
    },
    states: {
        hover: { filter: { type: 'darken' } },
        active: { filter: { type: 'none' } },
    },
};

type Plain = Record<string, unknown>;
const isPlain = (v: unknown): v is Plain => !!v && typeof v === 'object' && !Array.isArray(v);

function merge(base: Plain, over: Plain): Plain {
    const out: Plain = { ...base };
    for (const [k, v] of Object.entries(over)) {
        if (v === undefined) continue;
        out[k] = isPlain(v) && isPlain(out[k]) ? merge(out[k] as Plain, v) : v;
    }
    return out;
}

/** The shared theme with a chart's own options on top (deep-merged; arrays replace). */
export function chartOptions(own: ApexOptions = {}): ApexOptions {
    return merge(BASE_CHART_OPTIONS as Plain, own as Plain) as ApexOptions;
}

/** Colours for `n` series in palette order; past the palette, the rest are grey ("Other"). */
export function seriesColors(n: number): string[] {
    return Array.from({ length: n }, (_, i) => SERIES[i] ?? OTHER);
}

/** Column width for a bar chart with `n` categories, so a few bars stay slim instead of filling the plot. */
export function barColumnWidth(n: number): string {
    if (n <= 1) return '16%';
    if (n === 2) return '24%';
    if (n === 3) return '30%';
    if (n <= 6) return '45%';
    return '55%';
}
