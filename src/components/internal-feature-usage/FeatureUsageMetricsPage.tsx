'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import InternalAdminShell from '@/components/InternalAdminShell';
import CalendarRangePicker from '@/components/CalendarRangePicker';
import CustomSelect from '@/components/CustomSelect';
import { API_ENDPOINTS } from '@/lib/config';
import {
    parseFeatureUsageMetrics,
    type FeatureUsageMetrics,
} from '@/lib/feature-usage-metrics';
import FeatureUsageReport from './FeatureUsageReport';
import { buildFeatureUsagePdf, type FeatureUsagePdfData } from './feature-usage-pdf';
import StaffBreakdownSection from './StaffBreakdownSection';
import { parseStaffBreakdowns, type StaffBreakdowns } from '@/lib/analytics/staff-breakdowns';
import { KNOWN_FEATURE_COLORS, colorAt, halfWindowTrend } from './feature-report-helpers';
import { parseUsageInsights, type UsageInsights } from './usage-insights';

type FacilityOption = { id: string; name: string; code: string };

const DATE_PRESETS = [
    { id: '7', label: '7d', days: 7 },
    { id: '30', label: '30d', days: 30 },
    { id: '90', label: '90d', days: 90 },
    { id: 'quarter', label: 'Quarter', days: 0 },
] as const;

function parseFacilities(raw: unknown): FacilityOption[] {
    const list = Array.isArray(raw) ? raw : [];
    return list
        .map((item) => {
            if (!item || typeof item !== 'object') return null;
            const rec = item as Record<string, unknown>;
            const id = String(rec.id || rec.facility_id || '').trim();
            const name = String(rec.name || rec.facility_name || '').trim();
            const code = String(rec.code || rec.facility_code || '').trim();
            if (!id || !name) return null;
            return { id, name, code };
        })
        .filter((row): row is FacilityOption => Boolean(row))
        .sort((a, b) => a.name.localeCompare(b.name));
}

function toRfc3339DayStart(day: string): string {
    return `${day}T00:00:00Z`;
}

function toRfc3339ExclusiveEnd(day: string): string {
    const date = new Date(`${day}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + 1);
    return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** Inclusive last-N-days window (7d → today back through today−6). */
function featureUsagePresetRange(days: number): { from: string; to: string } {
    const span = Math.max(1, days);
    const toDate = new Date();
    const fromDate = new Date();
    fromDate.setUTCDate(fromDate.getUTCDate() - (span - 1));
    return {
        from: fromDate.toISOString().slice(0, 10),
        to: toDate.toISOString().slice(0, 10),
    };
}

function inclusiveDayCount(from: string, to: string): number {
    const start = parseDayDate(from);
    const end = parseDayDate(to);
    if (!start || !end) return 0;
    const ms = end.getTime() - start.getTime();
    return Math.max(1, Math.round(ms / 86_400_000) + 1);
}

function parseDayDate(day: string): Date | null {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(day);
    const date = match
        ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
        : new Date(day);
    if (Number.isNaN(date.getTime())) return null;
    return date;
}

/** Inclusive display end for an exclusive API `to` timestamp. */
function thisQuarterRange(): { from: string; to: string } {
    const now = new Date();
    const quarter = Math.floor(now.getMonth() / 3);
    const fromDate = new Date(now.getFullYear(), quarter * 3, 1);
    const to = now.toISOString().slice(0, 10);
    const from = fromDate.toISOString().slice(0, 10);
    return { from, to };
}

function FeatureUsageContent() {
    const preset30 = featureUsagePresetRange(30);

    const [facilityId, setFacilityId] = useState('');
    const [facilities, setFacilities] = useState<FacilityOption[]>([]);
    const [dateFrom, setDateFrom] = useState(preset30.from);
    const [dateTo, setDateTo] = useState(preset30.to);
    const [activePreset, setActivePreset] = useState<string>('30');
    const [featureFilter, setFeatureFilter] = useState<string[]>([]);
    const [featureMenuOpen, setFeatureMenuOpen] = useState(false);
    const featureMenuRef = useRef<HTMLDivElement>(null);
    const [drillFeatureId, setDrillFeatureId] = useState<string | null>(null);
    const [metrics, setMetrics] = useState<FeatureUsageMetrics | null>(null);
    /** Headcounts and feature overlap; null fields when the backend doesn't send them. */
    const [insights, setInsights] = useState<UsageInsights | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const res = await fetch(API_ENDPOINTS.INTERNAL_FACILITIES, { cache: 'no-store' });
                const raw = await res.json().catch(() => []);
                if (cancelled) return;
                const list = parseFacilities(raw);
                setFacilities(list);
                const helix = list.find((f) => f.id === '5c3a047f-132d-4cdc-b6d3-02d98e77275e');
                if (helix) setFacilityId(helix.id);
            } catch {
                if (!cancelled) setFacilities([]);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, []);

    useEffect(() => {
        if (!featureMenuOpen) return;
        const onDown = (e: MouseEvent) => {
            if (!featureMenuRef.current?.contains(e.target as Node)) setFeatureMenuOpen(false);
        };
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setFeatureMenuOpen(false);
        };
        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('mousedown', onDown);
            document.removeEventListener('keydown', onKey);
        };
    }, [featureMenuOpen]);

    const fetchMetrics = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const params = new URLSearchParams();
            if (facilityId) params.set('facility_id', facilityId);
            if (dateFrom && dateTo) {
                params.set('from', toRfc3339DayStart(dateFrom));
                params.set('to', toRfc3339ExclusiveEnd(dateTo));
                // Some backends key ask_helix off `days` rather than from/to.
                const presetDays = DATE_PRESETS.find((p) => p.id === activePreset)?.days;
                if (presetDays && presetDays > 0) params.set('days', String(presetDays));
                else params.set('days', String(inclusiveDayCount(dateFrom, dateTo)));
            } else {
                params.set('days', '30');
            }
            const res = await fetch(`${API_ENDPOINTS.INTERNAL_FEATURE_USAGE_METRICS}?${params}`, {
                cache: 'no-store',
            });
            const raw = await res.json().catch(() => ({}));
            if (!res.ok) {
                const message = String(
                    (raw as { message?: string; error?: string; detail?: string }).message
                    || (raw as { error?: string }).error
                    || (raw as { detail?: string }).detail
                    || 'Failed to load feature usage metrics',
                );
                throw new Error(message);
            }
            const parsed = parseFeatureUsageMetrics(raw);
            if (!parsed) throw new Error('Unexpected feature usage metrics response');
            setMetrics(parsed);
            setInsights(parseUsageInsights(raw));
        } catch (err) {
            setMetrics(null);
            setInsights(null);
            setError(err instanceof Error ? err.message : 'Failed to load feature usage metrics');
        } finally {
            setLoading(false);
        }
    }, [facilityId, dateFrom, dateTo, activePreset]);

    useEffect(() => {
        void fetchMetrics();
    }, [fetchMetrics]);

    const allFeatures = metrics?.features ?? [];
    const featureOptions = allFeatures;
    const colorForFeature = useMemo(() => {
        const ids = new Set<string>();
        for (const feature of allFeatures) {
            if (feature.id) ids.add(feature.id);
            for (const child of feature.children ?? []) {
                if (child.id) ids.add(child.id);
            }
        }
        // Known features keep their fixed colour; anything new takes the next spare colour.
        const unknown = [...ids].filter(id => !KNOWN_FEATURE_COLORS[id]).sort((a, b) => a.localeCompare(b));
        const map = new Map<string, string>(unknown.map((id, index) => [id, colorAt(index)]));
        for (const [id, color] of Object.entries(KNOWN_FEATURE_COLORS)) map.set(id, color);
        return (id: string) => map.get(id) ?? colorAt(unknown.length);
    }, [metrics]);

    const filteredFeatures = useMemo(() => {
        if (featureFilter.length === 0) return allFeatures;
        return allFeatures.filter((f) => featureFilter.includes(f.id));
    }, [allFeatures, featureFilter]);

    const scopedFeatures = useMemo(() => {
        if (!drillFeatureId) return filteredFeatures;
        return filteredFeatures.filter((f) => f.id === drillFeatureId);
    }, [filteredFeatures, drillFeatureId]);

    const drilledFeature = useMemo(
        () => allFeatures.find((f) => f.id === drillFeatureId) || null,
        [allFeatures, drillFeatureId],
    );

    const byDay = metrics?.daily_active_users.by_day ?? [];

    const totalInteractions = useMemo(
        () => scopedFeatures.reduce((sum, f) => sum + f.event_count, 0),
        [scopedFeatures],
    );
    const featuresAdopted = useMemo(
        () => scopedFeatures.filter((f) => f.event_count > 0).length,
        [scopedFeatures],
    );
    const adoptionRate = scopedFeatures.length > 0
        ? (featuresAdopted / scopedFeatures.length) * 100
        : 0;
    const uniqueUsers = metrics?.daily_active_users.unique_users_in_window ?? 0;
    const avgDau = metrics?.daily_active_users.avg_per_day ?? 0;
    const stickiness = uniqueUsers > 0 ? (avgDau / uniqueUsers) * 100 : 0;
    const interactionsPerUser = uniqueUsers > 0 ? totalInteractions / uniqueUsers : 0;

    const usersTrend = halfWindowTrend(byDay, 'users');
    const minutesTrend = halfWindowTrend(byDay, 'avg_active_minutes');





    const exportCsv = () => {
        const header = ['feature_id', 'label', 'event_count', 'unique_users'];
        const lines = [
            header.join(','),
            ...filteredFeatures.map((f) =>
                [f.id, `"${f.label.replace(/"/g, '""')}"`, f.event_count, f.unique_users].join(','),
            ),
        ];
        const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `feature-usage-${dateFrom || 'from'}-${dateTo || 'to'}.csv`;
        a.click();
        URL.revokeObjectURL(url);
    };

    const pdfDataRef = useRef<FeatureUsagePdfData | null>(null);
    const handlePdfData = useCallback((data: FeatureUsagePdfData) => {
        pdfDataRef.current = data;
    }, []);

    const exportPdf = async () => {
        const data = pdfDataRef.current;
        if (!metrics || !data) return;
        const facilityName = facilityId
            ? facilities.find((f) => f.id === facilityId)?.name || 'Selected facility'
            : 'All facilities';
        await buildFeatureUsagePdf({ ...data, facilityName, periodLabel, dateFrom, dateTo });
    };

    // Staff breakdown (a snapshot of active staff now, from /usage-metrics). Scoped by the facility
    // picker only — no facility means the whole platform; it isn't affected by the date range.
    const [staff, setStaff] = useState<StaffBreakdowns | null>(null);
    const [staffLoading, setStaffLoading] = useState(true);
    const [staffError, setStaffError] = useState<string | null>(null);

    useEffect(() => {
        let cancelled = false;
        setStaffLoading(true);
        setStaffError(null);
        const qs = facilityId ? `?facility_id=${encodeURIComponent(facilityId)}` : '';
        fetch(`/api/proxy/usage-metrics${qs}`, { cache: 'no-store' })
            .then(async (res) => {
                const json = await res.json().catch(() => null);
                if (!res.ok) throw new Error((json && (json.error || json.message)) || `Failed (${res.status})`);
                return json;
            })
            .then((json) => { if (!cancelled) setStaff(parseStaffBreakdowns(json)); })
            .catch((err) => {
                if (!cancelled) { setStaff(null); setStaffError(err instanceof Error ? err.message : 'Failed to load staff breakdown'); }
            })
            .finally(() => { if (!cancelled) setStaffLoading(false); });
        return () => { cancelled = true; };
    }, [facilityId]);




    const applyPreset = (id: string) => {
        setActivePreset(id);
        if (id === 'quarter') {
            const range = thisQuarterRange();
            setDateFrom(range.from);
            setDateTo(range.to);
            return;
        }
        const preset = DATE_PRESETS.find((p) => p.id === id);
        if (!preset || preset.days <= 0) return;
        const range = featureUsagePresetRange(preset.days);
        setDateFrom(range.from);
        setDateTo(range.to);
    };


    const resetFilters = () => {
        const helix = facilities.find((f) => f.id === '5c3a047f-132d-4cdc-b6d3-02d98e77275e');
        setFacilityId(helix?.id || '');
        applyPreset('30');
        setFeatureFilter([]);
        setDrillFeatureId(null);
        setFeatureMenuOpen(false);
    };

    const toggleFeatureFilter = (id: string) => {
        setFeatureFilter((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    };

    const facilityLabel = useMemo(() => {
        if (!facilityId) return 'across all facilities';
        const match = facilities.find((f) => f.id === facilityId);
        return match ? `at ${match.name}` : 'at the selected facility';
    }, [facilityId, facilities]);

    const periodLabel = useMemo(() => {
        const start = parseDayDate(dateFrom);
        const end = parseDayDate(dateTo);
        if (!start || !end) return '';
        const sameYear = start.getFullYear() === end.getFullYear();
        const fmt = (d: Date, year: boolean) =>
            d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}) });
        if (start.getTime() === end.getTime()) return fmt(end, true);
        return `${fmt(start, !sameYear)} to ${fmt(end, true)}`;
    }, [dateFrom, dateTo]);

    const chipItems = [
        featureFilter.length > 0
            ? {
                key: 'features',
                label: `${featureFilter.length} feature${featureFilter.length === 1 ? '' : 's'}`,
                onRemove: () => setFeatureFilter([]),
            }
            : null,
        drillFeatureId && drilledFeature
            ? {
                key: 'drill',
                label: `Drill: ${drilledFeature.label}`,
                onRemove: () => setDrillFeatureId(null),
            }
            : null,
    ].filter(Boolean) as { key: string; label: string; onRemove: () => void }[];

    return (
        <div className="internal-downloads-layout">
            <div className="usage-dashboard-shell internal-downloads-shell">
                <div className="usage-inner">
                    <div className="fx-page" aria-label="Feature usage analytics">
                        <header className="fx-head">
                            <div className="fx-head__titles">
                                <div className="fx-head__title-row">
                                    <h1>Feature usage</h1>
                                    {chipItems.map((chip) => (
                                        <button
                                            key={chip.key}
                                            type="button"
                                            className="fx-chip"
                                            onClick={chip.onRemove}
                                            aria-label={`Remove filter ${chip.label}`}
                                        >
                                            <span>{chip.label}</span>
                                            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
                                                <path d="M2 2l6 6M8 2l-6 6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                                            </svg>
                                        </button>
                                    ))}
                                </div>
                                <p>
                                    How staff use the Helix mobile app {facilityLabel}
                                    {periodLabel ? `, ${periodLabel}` : ''}.
                                </p>
                            </div>

                            <div className="fx-filters" role="region" aria-label="Filters">
                                <div className="fx-filter fx-filters__facility">
                                    <span className="fx-filter__label">Facility</span>
                                    <CustomSelect
                                        value={facilityId}
                                        onChange={setFacilityId}
                                        placeholder="All facilities"
                                        searchPlaceholder="Search facilities…"
                                        maxH={280}
                                        dropdownMinWidth={280}
                                        options={[
                                            { label: 'All facilities', value: '' },
                                            ...facilities.map((f) => ({
                                                label: f.code ? `${f.name} (${f.code})` : f.name,
                                                value: f.id,
                                                triggerLabel: f.code ? `${f.name} (${f.code})` : f.name,
                                            })),
                                        ]}
                                        style={{
                                            height: 26,
                                            minWidth: 180,
                                            maxWidth: 240,
                                            fontSize: 12,
                                            fontWeight: 400,
                                            borderRadius: 2,
                                            border: '1px solid var(--fx-line-strong)',
                                            background: 'var(--fx-surface)',
                                            color: 'var(--fx-ink)',
                                        }}
                                    />
                                </div>

                                <div className="fx-filter">
                                    <span className="fx-filter__label">Period</span>
                                    <div className="fx-seg" role="group" aria-label="Date presets">
                                    {DATE_PRESETS.map((preset) => (
                                        <button
                                            key={preset.id}
                                            type="button"
                                            className={clsx('fx-seg__btn', activePreset === preset.id && 'is-on')}
                                            onClick={() => applyPreset(preset.id)}
                                            aria-pressed={activePreset === preset.id}
                                        >
                                            {preset.label}
                                        </button>
                                    ))}
                                    </div>
                                </div>

                                <div className="fx-filter fx-filters__dates">
                                    <span className="fx-filter__label">Date range</span>
                                    <CalendarRangePicker
                                        from={dateFrom}
                                        to={dateTo}
                                        onChange={(from, to) => {
                                            const start = from || to;
                                            const end = to || from || start;
                                            if (!start) return;
                                            setActivePreset('custom');
                                            setDateFrom(start <= end ? start : end);
                                            setDateTo(start <= end ? end : start);
                                        }}
                                    />
                                </div>

                                <div className="fx-filter fx-menu-host" ref={featureMenuRef}>
                                    <span className="fx-filter__label">Feature</span>
                                    <button
                                        type="button"
                                        className={clsx('fx-btn fx-btn--select', featureFilter.length > 0 && 'is-set')}
                                        onClick={() => setFeatureMenuOpen((v) => !v)}
                                        aria-expanded={featureMenuOpen}
                                        aria-haspopup="listbox"
                                        aria-label="Feature filter"
                                    >
                                        <span>
                                            {featureFilter.length === 0
                                                ? 'All features'
                                                : `${featureFilter.length} of ${featureOptions.length} features`}
                                        </span>
                                        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
                                            <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                                        </svg>
                                    </button>
                                    {featureMenuOpen && (
                                        <div className="fx-menu" role="listbox" aria-label="Feature filter">
                                            <div className="fx-menu__list">
                                                {featureOptions.length === 0 ? (
                                                    <p className="fx-menu__empty">No features loaded</p>
                                                ) : (
                                                    featureOptions.map((feature) => {
                                                        const checked = featureFilter.includes(feature.id);
                                                        return (
                                                            <label key={feature.id} className="fx-menu__item">
                                                                <input
                                                                    type="checkbox"
                                                                    checked={checked}
                                                                    onChange={() => toggleFeatureFilter(feature.id)}
                                                                />
                                                                <i style={{ background: colorForFeature(feature.id) }} aria-hidden />
                                                                <span>{feature.label}</span>
                                                            </label>
                                                        );
                                                    })
                                                )}
                                            </div>
                                            <div className="fx-menu__footer">
                                                <button type="button" onClick={() => setFeatureFilter([])} disabled={featureFilter.length === 0}>Clear</button>
                                                <button type="button" onClick={() => setFeatureMenuOpen(false)}>Done</button>
                                            </div>
                                        </div>
                                    )}
                                </div>

                                <div className="fx-filters__actions">
                                <button
                                    type="button"
                                    className="fx-btn fx-btn--export"
                                    onClick={exportCsv}
                                    aria-label="Export feature table as CSV"
                                    title="Export the feature table as CSV"
                                    disabled={!metrics}
                                >
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden>
                                        <path d="M12 3v12m0 0l-4-4m4 4l4-4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                                        <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                                    </svg>
                                    <span>Export CSV</span>
                                </button>

                                <button
                                    type="button"
                                    className="fx-btn fx-btn--export"
                                    onClick={exportPdf}
                                    aria-label="Export feature usage as PDF"
                                    title="Export the summary and feature table as PDF"
                                    disabled={!metrics}
                                >
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden>
                                        <path d="M9 13h6M9 17h6M9 9h2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                                        <path d="M6 3h8l4 4v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                                    </svg>
                                    <span>Export PDF</span>
                                </button>

                                <button
                                    type="button"
                                    className="fx-btn fx-btn--icon"
                                    onClick={resetFilters}
                                    aria-label="Reset filters"
                                    title="Reset filters"
                                >
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden>
                                        <path d="M3 12a9 9 0 1 0 3-6.7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                                        <path d="M3 4v5h5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                                    </svg>
                                </button>
                                </div>
                            </div>
                        </header>

                        {loading && !metrics && (
                            <div className="fx-skel" aria-busy="true" aria-label="Loading feature usage">
                                <div className="fx-skel__block fx-skel__block--strip" />
                                <div className="fx-skel__row">
                                    <div className="fx-skel__block fx-skel__block--chart" />
                                    <div className="fx-skel__block fx-skel__block--chart" />
                                </div>
                                <div className="fx-skel__block fx-skel__block--table" />
                            </div>
                        )}

                        {!loading && error && (
                            <div className="fx-error" role="alert">
                                <div>
                                    <strong>Feature usage didn’t load</strong>
                                    <p>{error}</p>
                                </div>
                                <button type="button" className="fx-btn" onClick={() => void fetchMetrics()}>
                                    Try again
                                </button>
                            </div>
                        )}

                        {metrics && (
                            <FeatureUsageReport
                                metrics={metrics}
                                insights={insights}
                                features={filteredFeatures}
                                colorFor={colorForFeature}
                                busy={loading}
                                onPdfData={handlePdfData}
                                summary={{
                                    totalOpens: totalInteractions,
                                    avgDau,
                                    uniqueUsers,
                                    stickiness,
                                    adoptionRate,
                                    opensPerUser: interactionsPerUser,
                                    usersTrend,
                                    minutesTrend,
                                }}
                            />
                        )}

                        <StaffBreakdownSection
                            data={staff}
                            loading={staffLoading}
                            error={staffError}
                            facilityLabel={facilityLabel}
                        />
                    </div>
                </div>
            </div>
        </div>
    );
}

export default function FeatureUsageMetricsPage() {
    return (
        <InternalAdminShell>
            <FeatureUsageContent />
        </InternalAdminShell>
    );
}
