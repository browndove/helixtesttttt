'use client';

import { useId, useState, type CSSProperties, type KeyboardEvent } from 'react';
import clsx from 'clsx';
import DashboardCard from '@/components/analytics/ugmc-dashboard/shared/dashboard-card';
import ChartExpandButton from '@/components/analytics/ugmc-dashboard/billing-finance/components/chart-expand-button';
import FullscreenOverlay from '@/components/analytics/fullscreen-overlay';
import ChartCardHeader from '@/components/analytics/ui/ChartCardHeader';
import {
    BREAKDOWNS, topBuckets,
    type BreakdownBucket, type BreakdownKey, type StaffBreakdown, type StaffBreakdowns, type StaffDoctors,
} from '@/lib/analytics/staff-breakdowns';
import './staff-breakdown.css';

const TITLE = 'Who the users are';
const SUBTITLE = 'Active staff by what’s on their profile';
const INFO = 'A snapshot of staff who are active now, so the date range doesn’t change it. Percentages are of all active staff. One person can hold several sign-in roles. “Filled in” is the share of staff who have added that detail to their profile.';
/** Rows on the card before the rest fold into one "more" line; the expanded view lists every value. */
const CARD_ROWS = 8;
/** Under this share filled in, a detail is flagged as a data-quality gap. */
const LOW = 50;

const fmt = (n: number) => n.toLocaleString();
const fmtPct = (p: number) => (p > 0 && p < 1 ? '<1%' : p > 99 && p < 100 ? '99%' : `${Math.round(p)}%`);
const vars = (v: Record<string, string | number>) => v as CSSProperties;

/** Share of staff (0–100) who have this detail on their profile. */
function filledPercent(b: StaffBreakdown): number {
    const missing = b.buckets.find(x => x.unspecified)?.count ?? 0;
    return b.total > 0 ? Math.max(0, 100 - (missing / b.total) * 100) : 0;
}

type Field = { name: string; filled: number };

/** Three tiles of equal weight: head count, doctors, and how complete staff profiles are. */
function Summary({ total, doctors, fields }: { total: number; doctors: StaffDoctors | null; fields: Field[] }) {
    const average = fields.length ? fields.reduce((sum, f) => sum + f.filled, 0) / fields.length : null;
    const weakest = fields.length > 1 ? fields.reduce((low, f) => (f.filled < low.filled ? f : low)) : null;
    return (
        <dl className="sb-summary">
            <div className="sb-tile">
                <dt>Active staff</dt>
                <dd className="sb-tile__value">{fmt(total)}</dd>
                <dd className="sb-tile__sub">Right now, whatever the date range</dd>
            </div>
            {doctors && (
                <div className="sb-tile">
                    <dt>Doctors</dt>
                    {doctors.doctors > 0 ? (
                        <>
                            <dd className="sb-tile__value">{fmt(doctors.doctors)}</dd>
                            <dd className="sb-tile__sub">
                                <span className="sb-split" aria-hidden>
                                    <span className="is-doctors" style={{ flexGrow: doctors.doctors }} />
                                    {doctors.nonDoctors > 0 && <span style={{ flexGrow: doctors.nonDoctors }} />}
                                </span>
                                {fmtPct(doctors.percent)} of staff, {fmt(doctors.nonDoctors)} in other roles
                            </dd>
                        </>
                    ) : (
                        <>
                            <dd className="sb-tile__value">None</dd>
                            <dd className="sb-tile__sub">All {fmt(doctors.total)} are in other roles</dd>
                        </>
                    )}
                </div>
            )}
            {average !== null && (
                <div className="sb-tile">
                    <dt>Profiles filled in</dt>
                    <dd className={clsx('sb-tile__value', average < LOW && 'is-low')}>
                        {fmtPct(average)}
                    </dd>
                    <dd className="sb-tile__sub">
                        {/* One segment per detail, each filled as far as staff have filled it in. */}
                        <span className="sb-fingerprint" aria-hidden>
                            {fields.map(f => (
                                <span key={f.name} className={clsx(f.filled < LOW && 'is-low')} title={`${f.name}: ${fmtPct(f.filled)}`}>
                                    <span style={{ width: `${f.filled}%` }} />
                                </span>
                            ))}
                        </span>
                        {weakest && weakest.filled < 100
                            ? <>Lowest of {fields.length}: {weakest.name}, {fmtPct(weakest.filled)}</>
                            : <>Across {fields.length} profile {fields.length === 1 ? 'detail' : 'details'}</>}
                    </dd>
                </div>
            )}
        </dl>
    );
}

/**
 * Bars sorted by head count, each with its count and share at the end of the bar so label, bar and
 * number read as one unit. The folded remainder is a plain "more" line and never sets the scale.
 */
function Bars({ rows, total, plural, onShowAll }: { rows: BreakdownBucket[]; total: number; plural: string; onShowAll?: () => void }) {
    const named = rows.filter(r => !r.other);
    const rest = rows.find(r => r.other);
    // A full-length bar is the largest named value, or a tenth of all staff when every value is
    // smaller than that, so three people in a barely filled-in detail don't draw as a full bar.
    const max = Math.max(...named.map(r => r.count), total * 0.1, 1);
    return (
        <>
            <ol className="sb-bars">
                {named.map((r, i) => (
                    <li
                        key={`${i}-${r.label}`}
                        className="sb-bar"
                        style={vars({ '--i': Math.min(i, 12), '--w': r.count / max })}
                        title={`${r.label}: ${fmt(r.count)} of ${fmt(total)} staff (${fmtPct(r.percent)})`}
                    >
                        <span className="sb-bar__label">{r.label}</span>
                        <span className="sb-bar__plot">
                            <span className="sb-bar__fill" aria-hidden />
                            <b className="sb-bar__count">{fmt(r.count)}</b>
                            <span className="sb-bar__pct">{fmtPct(r.percent)}</span>
                        </span>
                    </li>
                ))}
            </ol>
            {rest && (
                <p className="sb-more">
                    {onShowAll ? (
                        <button type="button" onClick={onShowAll}>+ {fmt(rest.folded ?? 0)} more {plural}</button>
                    ) : (
                        <span>+ {fmt(rest.folded ?? 0)} more {plural}</span>
                    )}
                    <span>{fmt(rest.count)} staff between them, {fmtPct(rest.percent)}</span>
                </p>
            )}
        </>
    );
}

/** Beside the bars: how complete this detail is, then two or three facts read off the ranking. */
function Insight({ breakdown, name, plural, filled, isProfileField }: {
    breakdown: StaffBreakdown; name: string; plural: string; filled: number; isProfileField: boolean;
}) {
    const named = breakdown.buckets.filter(b => !b.unspecified);
    const missing = breakdown.buckets.find(b => b.unspecified);
    const top = named.reduce<BreakdownBucket | null>((best, b) => (!best || b.count > best.count ? b : best), null);
    const top3 = [...named].sort((a, b) => b.count - a.count).slice(0, 3).reduce((sum, b) => sum + b.percent, 0);
    const low = filled < LOW;
    return (
        <aside className="sb-insight">
            {isProfileField && (
                <div className={clsx('sb-quality', low && 'is-low')}>
                    <span className="sb-quality__label">{low ? 'Mostly not filled in' : 'Filled in'}</span>
                    <span className="sb-quality__value">{fmtPct(filled)}</span>
                    <span className="sb-quality__bar" aria-hidden>
                        {filled > 0 && <span className="is-filled" style={{ flexGrow: filled }} />}
                        {filled < 100 && <span className="is-missing" style={{ flexGrow: 100 - filled }} />}
                    </span>
                    <span className="sb-quality__text">
                        {missing
                            ? <><b>{fmt(missing.count)}</b> of {fmt(breakdown.total)} staff haven’t set their {name}</>
                            : <>All {fmt(breakdown.total)} staff have a {name} on their profile</>}
                    </span>
                </div>
            )}
            {top && (
                <dl className="sb-facts">
                    <div>
                        <dt>Most common</dt>
                        <dd title={top.label}><span>{top.label}</span><small>{fmtPct(top.percent)}</small></dd>
                    </div>
                    {named.length > 3 && !breakdown.overlaps && (
                        <div>
                            <dt>Top 3 together</dt>
                            <dd><span>{fmtPct(top3)} of staff</span></dd>
                        </div>
                    )}
                    <div>
                        <dt>Different {plural}</dt>
                        <dd><span>{fmt(named.length)}</span></dd>
                    </div>
                </dl>
            )}
        </aside>
    );
}

/** The card while the first analytics fetch is in flight. */
function LoadingCard() {
    return (
        <DashboardCard className="sb-card flex flex-col" padding="none" style={{ padding: 16, gap: 16 }} aria-busy>
            <ChartCardHeader title={TITLE} subtitle="Loading active staff…" />
            <div className="sb-skeleton" aria-hidden>
                {[92, 70, 54, 38, 22].map(w => <span key={w} style={{ width: `${w}%` }} />)}
            </div>
        </DashboardCard>
    );
}

/**
 * "Who the users are": active staff by sign-in role, job title, qualification, rank, specialty,
 * job category, job type, gender and experience.
 *
 * Three summary tiles (head count, doctors, how complete profiles are), then a selectable list of
 * the breakdowns, each showing how much of it staff have filled in (amber when under half), beside
 * the picked breakdown: bars sorted by head count (top 8 on the card, every value when expanded)
 * and a panel on that detail's completeness. A snapshot of active staff now, so it ignores the
 * page's date range. The page decides whether to render it: pass `breakdowns` once parsed, or
 * `loading` before then.
 */
export default function StaffBreakdownCard({ breakdowns, loading = false }: { breakdowns: StaffBreakdowns | null; loading?: boolean }) {
    const [picked, setPicked] = useState<BreakdownKey>('role');
    const [expanded, setExpanded] = useState(false);
    const id = useId();

    if (!breakdowns) return loading ? <LoadingCard /> : null;

    const tabs = BREAKDOWNS.flatMap(def => {
        const b = breakdowns.byKey[def.key];
        return b ? [{ ...def, breakdown: b, filled: filledPercent(b) }] : [];
    });
    const active = tabs.find(t => t.key === picked) ?? tabs[0];
    // Sign-in role is set by the system, not by staff on their profile, so it doesn't count towards completeness.
    const profileFields = tabs.filter(t => t.key !== 'role');

    const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
        const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
        if (!step || !active) return;
        e.preventDefault();
        const next = tabs[(tabs.findIndex(t => t.key === active.key) + step + tabs.length) % tabs.length];
        setPicked(next.key);
        const button = e.currentTarget.querySelector<HTMLButtonElement>(`[data-key="${next.key}"]`);
        button?.focus();
        button?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };

    const detail = (isModal: boolean) => {
        if (!active) return null;
        const { breakdown } = active;
        const name = active.name.toLowerCase();
        const namedRows = breakdown.buckets.filter(b => !b.unspecified);
        const rows = isModal ? namedRows : topBuckets({ ...breakdown, buckets: namedRows }, CARD_ROWS);
        const folded = rows.some(r => r.other);
        const note = breakdown.overlaps
            ? active.key === 'role'
                ? 'One person can hold several roles, so these add up to more than 100%.'
                : `Some staff are counted under more than one ${name}, so these add up to more than 100%.`
            : breakdown.uncounted > 0
                ? `${fmt(breakdown.uncounted)} of ${fmt(breakdown.total)} staff aren’t counted under any ${name}.`
                : null;
        return (
            // Keyed by breakdown so switching replays the short entrance instead of morphing rows.
            <div key={active.key} id={`${id}-${isModal ? 'modal-' : ''}panel`} className="sb-detail" role="tabpanel" aria-label={`Staff by ${name}`}>
                <div className="sb-chart">
                    <div className="sb-chart__head">
                        <div>
                            <h4>{active.name}</h4>
                            <p>
                                {namedRows.length > 0
                                    ? `${fmt(namedRows.length)} ${namedRows.length === 1 ? name : active.plural}${folded ? `, top ${CARD_ROWS} shown` : ''}`
                                    : `${fmt(breakdown.total)} active staff`}
                            </p>
                        </div>
                        {folded && <button type="button" onClick={() => setExpanded(true)}>See all {fmt(namedRows.length)}</button>}
                    </div>

                    {namedRows.length > 0 ? (
                        <Bars rows={rows} total={breakdown.total} plural={active.plural} onShowAll={folded ? () => setExpanded(true) : undefined} />
                    ) : (
                        <div className="sb-empty">
                            <b>No {active.plural} recorded yet</b>
                            <span>None of the {fmt(breakdown.total)} active staff have set one on their profile.</span>
                        </div>
                    )}
                    {note && <p className="sb-note">{note}</p>}
                </div>

                {namedRows.length > 0 && (
                    <Insight breakdown={breakdown} name={name} plural={active.plural} filled={active.filled} isProfileField={active.key !== 'role'} />
                )}
            </div>
        );
    };

    const content = (isModal: boolean) => (
        <>
            <ChartCardHeader
                title={TITLE}
                subtitle={SUBTITLE}
                infoText={INFO}
                actions={active ? <ChartExpandButton expanded={isModal} onClick={() => setExpanded(!isModal)} /> : undefined}
            />

            <Summary total={breakdowns.total} doctors={breakdowns.doctors} fields={profileFields} />

            {active ? (
                <div className="sb-body">
                    {tabs.length > 1 && (
                        <div className="sb-side">
                            <div className="sb-side__head" aria-hidden><span>Break down by</span><span>Filled in</span></div>
                            <div className="sb-rail" role="tablist" aria-label="Break staff down by" aria-orientation="vertical" onKeyDown={onTabKey}>
                                {tabs.map(t => {
                                    const on = t.key === active.key;
                                    const isField = t.key !== 'role';
                                    return (
                                        <button
                                            key={t.key}
                                            type="button"
                                            role="tab"
                                            data-key={t.key}
                                            aria-selected={on}
                                            aria-controls={`${id}-${isModal ? 'modal-' : ''}panel`}
                                            tabIndex={on ? 0 : -1}
                                            className={clsx('sb-rail__item', on && 'is-on', isField && t.filled < LOW && 'is-low')}
                                            title={isField ? `${t.name}: ${fmtPct(t.filled)} of staff have filled it in` : t.name}
                                            onClick={() => setPicked(t.key)}
                                        >
                                            <span className="sb-rail__name">{t.name}</span>
                                            {/* Sign-in role comes from the system, so it has no "filled in" share. */}
                                            {isField && (
                                                <>
                                                    <span className="sb-rail__meter" aria-hidden><span style={{ width: `${t.filled}%` }} /></span>
                                                    <span className="sb-rail__pct">{fmtPct(t.filled)}<span className="sb-sr"> of staff have filled it in</span></span>
                                                </>
                                            )}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    )}
                    {detail(isModal)}
                </div>
            ) : (
                <p className="sb-note">No profile details to break staff down by yet.</p>
            )}
        </>
    );

    return (
        <>
            <DashboardCard className="sb-card flex flex-col" padding="none" style={{ padding: 16, gap: 16 }}>
                {content(false)}
            </DashboardCard>
            {expanded && (
                <FullscreenOverlay onClose={() => setExpanded(false)}>
                    <div
                        className="sb-card bg-primary flex max-h-[90vh] w-full max-w-5xl flex-col overflow-auto rounded-[14px] shadow-2xl"
                        style={{ padding: 24, gap: 16 }}
                    >
                        {content(true)}
                    </div>
                </FullscreenOverlay>
            )}
        </>
    );
}
