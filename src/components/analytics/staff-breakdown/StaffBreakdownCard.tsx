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
const SUBTITLE = 'A snapshot of staff active now, whatever date range is picked';
const INFO = 'Active staff by what’s on their profile. Percentages are of all active staff. One person can hold several sign-in roles. “Filled in” is the share of staff who have added that detail.';
/** Rows on the card before the rest fold into "Other"; the expanded view lists every value. */
const CARD_ROWS = 8;

const fmt = (n: number) => n.toLocaleString();
const fmtPct = (p: number) => (p > 0 && p < 1 ? '<1%' : p > 99 && p < 100 ? '99%' : `${Math.round(p)}%`);

/** Share of staff (0–100) who have this detail on their profile. */
function filledPercent(b: StaffBreakdown): number {
    const missing = b.buckets.find(x => x.unspecified)?.count ?? 0;
    return b.total > 0 ? Math.max(0, 100 - (missing / b.total) * 100) : 0;
}

/** A thin proportional meter. `--v` is the filled share, 0–100. */
function Meter({ value, className }: { value: number; className?: string }) {
    return (
        <span className={clsx('sb-meter', className)} aria-hidden>
            <span style={{ '--v': `${Math.min(100, Math.max(0, value))}%` } as CSSProperties} />
        </span>
    );
}

/** Headline count, the doctor / other staff split, and how complete staff profiles are overall. */
function Summary({ total, doctors, fields }: { total: number; doctors: StaffDoctors | null; fields: Array<{ name: string; filled: number }> }) {
    const average = fields.length ? fields.reduce((sum, f) => sum + f.filled, 0) / fields.length : null;
    const weakest = fields.length > 1 ? fields.reduce((low, f) => (f.filled < low.filled ? f : low)) : null;
    return (
        <dl className="sb-summary">
            <div className="sb-summary__cell is-headline">
                <dt>Active staff</dt>
                <dd><b>{fmt(total)}</b></dd>
            </div>
            {doctors && (
                <div className="sb-summary__cell">
                    <dt>Doctors and other staff</dt>
                    <dd>
                        {doctors.doctors > 0 ? (
                            <>
                                <span className="sb-split" aria-hidden>
                                    <span style={{ flexGrow: doctors.doctors }} className="is-doctors" />
                                    {doctors.nonDoctors > 0 && <span style={{ flexGrow: doctors.nonDoctors }} />}
                                </span>
                                <span className="sb-split__legend">
                                    <span><i className="is-doctors" aria-hidden /><b>{fmt(doctors.doctors)}</b> doctors <small>{fmtPct(doctors.percent)}</small></span>
                                    <span><i aria-hidden /><b>{fmt(doctors.nonDoctors)}</b> other staff <small>{fmtPct(100 - doctors.percent)}</small></span>
                                </span>
                            </>
                        ) : (
                            // No bar and no "0%": there is no split to draw.
                            <span className="sb-split__none"><b>No doctors</b> among active staff right now</span>
                        )}
                    </dd>
                </div>
            )}
            {average !== null && (
                <div className="sb-summary__cell">
                    <dt>Profile details filled in</dt>
                    <dd>
                        <Meter value={average} className="is-strong" />
                        <span className="sb-split__legend">
                            <span><b>{fmtPct(average)}</b> across {fields.length} {fields.length === 1 ? 'detail' : 'details'}</span>
                            {weakest && weakest.filled < 100 && <span>Least complete: {weakest.name} <small>{fmtPct(weakest.filled)}</small></span>}
                        </span>
                    </dd>
                </div>
            )}
        </dl>
    );
}

/** Ranked bars: position, label, a bar scaled to the largest row, then the count and its share of staff. */
function Bars({ rows, total, plural, ranked, onShowAll }: { rows: BreakdownBucket[]; total: number; plural: string; ranked: boolean; onShowAll?: () => void }) {
    const max = Math.max(...rows.map(r => r.count), 1);
    // Rows with the same head count share a position (1, 2, 2, 4).
    const rank = (i: number) => rows.findIndex(r => r.count === rows[i].count) + 1;
    return (
        <ol className="sb-bars">
            {rows.map((r, i) => (
                <li
                    key={`${i}-${r.label}`}
                    className={clsx('sb-bar', r.other && 'is-other')}
                    style={{ '--i': Math.min(i, 12) } as CSSProperties}
                    title={r.other
                        ? `${fmt(r.folded ?? 0)} more ${plural}: ${fmt(r.count)} of ${fmt(total)} staff between them (${fmtPct(r.percent)})`
                        : `${r.label}: ${fmt(r.count)} of ${fmt(total)} staff (${fmtPct(r.percent)})`}
                >
                    <span className="sb-bar__rank" aria-hidden>{r.other || !ranked ? '' : rank(i)}</span>
                    {r.other && onShowAll ? (
                        <button type="button" className="sb-bar__label sb-bar__more" onClick={onShowAll}>
                            {fmt(r.folded ?? 0)} more {plural}
                        </button>
                    ) : (
                        <span className="sb-bar__label">{r.label}</span>
                    )}
                    <span className="sb-bar__track" aria-hidden>
                        <span className="sb-bar__fill" style={{ width: `${(r.count / max) * 100}%` }} />
                    </span>
                    <b className="sb-bar__count">{fmt(r.count)}</b>
                    <span className="sb-bar__pct">{fmtPct(r.percent)}</span>
                </li>
            ))}
        </ol>
    );
}

/** The card while the first analytics fetch is in flight. */
function LoadingCard() {
    return (
        <DashboardCard className="sb-card flex flex-col" padding="none" style={{ padding: 16, gap: 14 }} aria-busy>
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
 * A summary strip (head count, doctors vs other staff, how complete profiles are), then a list of
 * the breakdowns, each with its own "filled in" meter, beside the picked breakdown as ranked bars
 * (top 8 + Other on the card, every value when expanded). Staff who haven't set the detail are
 * called out under the bars instead of sitting among them. A snapshot of active staff now, so it
 * ignores the page's date range. The page decides whether to render it: pass `breakdowns` once
 * parsed, or `loading` before then.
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
        const missing = breakdown.buckets.find(b => b.unspecified);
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
                <div className="sb-detail__head">
                    <h4>{namedRows.length > 0 ? `${fmt(namedRows.length)} ${namedRows.length === 1 ? name : active.plural}` : active.name}</h4>
                    {namedRows.length > 0 && (
                        <p>
                            {folded ? `Top ${CARD_ROWS} by number of staff.` : active.ordered ? '' : namedRows.length > 1 ? 'By number of staff' : ''}
                            {folded && <> <button type="button" onClick={() => setExpanded(true)}>See all</button></>}
                        </p>
                    )}
                    {namedRows.length > 0 && (
                        <span className="sb-detail__cols" aria-hidden><span>Staff</span><span>Share</span></span>
                    )}
                </div>

                {namedRows.length > 0 ? (
                    <Bars rows={rows} total={breakdown.total} plural={active.plural} ranked={!active.ordered} onShowAll={folded ? () => setExpanded(true) : undefined} />
                ) : (
                    <div className="sb-empty">
                        <b>No {active.plural} recorded yet</b>
                        <span>None of the {fmt(breakdown.total)} active staff have set one on their profile.</span>
                    </div>
                )}

                {missing && namedRows.length > 0 && (
                    <div className="sb-missing" title={`${fmt(missing.count)} of ${fmt(breakdown.total)} staff (${fmtPct(missing.percent)})`}>
                        <span className="sb-missing__text">
                            <b>{fmt(missing.count)}</b> of {fmt(breakdown.total)} staff haven’t set their {name}
                        </span>
                        <span className="sb-missing__track" aria-hidden>
                            <span style={{ width: `${missing.percent}%` }} />
                        </span>
                        <span className="sb-missing__pct">{fmtPct(missing.percent)}</span>
                    </div>
                )}

                {note && <p className="sb-note">{note}</p>}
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
                            {tabs.map(t => (
                                <button
                                    key={t.key}
                                    type="button"
                                    role="tab"
                                    data-key={t.key}
                                    aria-selected={t.key === active.key}
                                    aria-controls={`${id}-${isModal ? 'modal-' : ''}panel`}
                                    tabIndex={t.key === active.key ? 0 : -1}
                                    className={clsx('sb-rail__item', t.key === active.key && 'is-on')}
                                    title={t.key === 'role' ? t.name : `${t.name}: ${fmtPct(t.filled)} of staff have filled it in`}
                                    onClick={() => setPicked(t.key)}
                                >
                                    <span className="sb-rail__name">{t.name}</span>
                                    {/* Sign-in role comes from the system, so it has no "filled in" share. */}
                                    {t.key !== 'role' && (
                                        <>
                                            <Meter value={t.filled} />
                                            <span className="sb-rail__pct">{fmtPct(t.filled)}<span className="sb-sr"> of staff have filled it in</span></span>
                                        </>
                                    )}
                                </button>
                            ))}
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
            <DashboardCard className="sb-card flex flex-col" padding="none" style={{ padding: 16, gap: 14 }}>
                {content(false)}
            </DashboardCard>
            {expanded && (
                <FullscreenOverlay onClose={() => setExpanded(false)}>
                    <div
                        className="sb-card bg-primary flex max-h-[90vh] w-full max-w-4xl flex-col overflow-auto rounded-[14px] shadow-2xl"
                        style={{ padding: 24, gap: 14 }}
                    >
                        {content(true)}
                    </div>
                </FullscreenOverlay>
            )}
        </>
    );
}
