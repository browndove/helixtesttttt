'use client';

import { useEffect, useMemo, useState } from 'react';
import clsx from 'clsx';
import {
    BREAKDOWNS,
    topBuckets,
    type BreakdownKey,
    type StaffBreakdowns,
} from '@/lib/analytics/staff-breakdowns';
import './staff-breakdown-section.css';

/** Which breakdowns this section shows, in tab order (a subset of BREAKDOWNS). */
const SHOWN: BreakdownKey[] = ['role', 'title', 'category', 'rank', 'qualification', 'specialty'];

const fmtInt = (n: number) => n.toLocaleString();
const fmtPct = (p: number) => (p > 0 && p < 1 ? '<1%' : p > 99 && p < 100 ? '99%' : `${Math.round(p)}%`);

/** Palette for the bars — the fx categorical colours, cycled. "Not filled in" stays grey. */
const COLORS = ['#4e79a7', '#f28e2b', '#59a14f', '#e15759', '#b07aa1', '#76b7b2', '#edc948', '#ff9da7', '#9c755f', '#bab0ac'];

export default function StaffBreakdownSection({
    data,
    loading,
    error,
    facilityLabel,
}: {
    data: StaffBreakdowns | null;
    loading: boolean;
    error: string | null;
    /** e.g. "across all facilities" or "at Helix Health". */
    facilityLabel: string;
}) {
    const tabs = useMemo(
        () => BREAKDOWNS
            .filter(b => SHOWN.includes(b.key))
            .filter(b => (data?.byKey[b.key]?.buckets.length ?? 0) > 0)
            .sort((a, b) => SHOWN.indexOf(a.key) - SHOWN.indexOf(b.key)),
        [data],
    );

    const [activeKey, setActiveKey] = useState<BreakdownKey | null>(null);
    useEffect(() => {
        if (tabs.length === 0) {
            setActiveKey(null);
        } else if (!activeKey || !tabs.some(t => t.key === activeKey)) {
            setActiveKey(tabs[0].key);
        }
    }, [tabs, activeKey]);

    const def = tabs.find(t => t.key === activeKey) ?? tabs[0] ?? null;
    const breakdown = def && data ? data.byKey[def.key] ?? null : null;
    const buckets = breakdown ? topBuckets(breakdown, 10) : [];
    const maxCount = Math.max(1, ...buckets.map(b => b.count));

    return (
        <section className="fx-panel fx-span-12 sbx" aria-label="Staff breakdown">
            <header className="fx-panel__head">
                <div className="fx-panel__titles">
                    <h2>Staff breakdown</h2>
                    <p>
                        Active staff {facilityLabel}, by what’s on their profile. A snapshot of staff now,
                        so the date range doesn’t change it.
                    </p>
                </div>
                {data && data.total > 0 && (
                    <div className="sbx-total">
                        <span className="sbx-total__n">{fmtInt(data.total)}</span>
                        <span className="sbx-total__l">active staff</span>
                    </div>
                )}
            </header>

            {error && !data ? (
                <div className="fx-panel__body"><p className="fx-empty">{error}</p></div>
            ) : !data && loading ? (
                <div className="fx-panel__body"><p className="fx-empty">Loading staff breakdown…</p></div>
            ) : tabs.length === 0 ? (
                <div className="fx-panel__body"><p className="fx-empty">No staff breakdown for this selection yet.</p></div>
            ) : (
                <div className={clsx('fx-panel__body', loading && 'sbx--busy')}>
                    <div className="sbx-tabs" role="tablist" aria-label="Staff breakdown by">
                        {tabs.map(t => {
                            const total = data?.byKey[t.key]?.buckets.reduce((s, b) => s + b.count, 0) ?? 0;
                            return (
                                <button
                                    key={t.key}
                                    type="button"
                                    role="tab"
                                    aria-selected={def?.key === t.key}
                                    className={clsx('sbx-tab', def?.key === t.key && 'is-on')}
                                    onClick={() => setActiveKey(t.key)}
                                >
                                    {t.name}
                                    <span className="sbx-tab__n">{fmtInt(total)}</span>
                                </button>
                            );
                        })}
                    </div>

                    {buckets.length === 0 || !def ? (
                        <p className="fx-empty">No {def?.plural ?? 'values'} recorded yet.</p>
                    ) : (
                        <ul className="fx-bars sbx-bars">
                            {buckets.map((b, i) => (
                                <li key={`${b.label}-${i}`} title={`${fmtInt(b.count)} staff · ${fmtPct(b.percent)}`}>
                                    <span className="fx-bars__name">
                                        <i
                                            className={clsx('fx-dot', (b.unspecified || b.other) && 'is-other')}
                                            style={{ background: b.unspecified || b.other ? undefined : COLORS[i % COLORS.length] }}
                                            aria-hidden
                                        />
                                        <span>{b.label}{b.other && b.folded ? ` (${b.folded})` : ''}</span>
                                    </span>
                                    <span className="fx-hbar">
                                        <span className="fx-hbar__plot">
                                            <span
                                                className="fx-hbar__mark"
                                                style={{
                                                    width: `${Math.max(0.5, (b.count / maxCount) * 100)}%`,
                                                    background: b.unspecified || b.other ? 'var(--fx-other)' : COLORS[i % COLORS.length],
                                                }}
                                            />
                                            <span className="fx-hbar__val">
                                                {fmtInt(b.count)} <small>{fmtPct(b.percent)}</small>
                                            </span>
                                        </span>
                                    </span>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            )}
        </section>
    );
}
