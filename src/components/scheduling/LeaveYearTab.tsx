'use client';

import { useCallback, useEffect, useState } from 'react';
import { errorText, isNotFound, normalizeLeaveWindow, schedFetch, type LeaveWindow } from '@/lib/roster-api';
import { Card, Icon, type Notify } from './roster-ui';

/**
 * Annual leave year (GET /scheduling/leave-windows/{year}, POST .../publish). Publishing a
 * year opens it for staff to pick their leave months (at most two each). Facility-wide.
 */

type YearState = { loading: boolean; window: LeaveWindow | null; error: string };

function formatWhen(iso: string): string {
    if (!iso) return '';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

export default function LeaveYearTab({ onNotify }: { onNotify: Notify }) {
    const thisYear = new Date().getFullYear();
    const years = [thisYear, thisYear + 1];
    const [state, setState] = useState<Record<number, YearState>>({});
    const [confirmYear, setConfirmYear] = useState<number | null>(null);
    const [publishing, setPublishing] = useState<number | null>(null);

    const loadYear = useCallback(async (year: number) => {
        setState(s => ({ ...s, [year]: { loading: true, window: s[year]?.window ?? null, error: '' } }));
        try {
            const w = normalizeLeaveWindow(await schedFetch<unknown>(`leave-windows/${year}`), year);
            setState(s => ({ ...s, [year]: { loading: false, window: w, error: '' } }));
        } catch (err) {
            // No window yet for that year: it simply isn't published.
            setState(s => ({ ...s, [year]: isNotFound(err)
                ? { loading: false, window: { year, published: false, published_at: '' }, error: '' }
                : { loading: false, window: null, error: errorText(err) } }));
        }
    }, []);

    useEffect(() => {
        void loadYear(thisYear);
        void loadYear(thisYear + 1);
    }, [loadYear, thisYear]);

    const publish = async (year: number) => {
        setPublishing(year);
        try {
            await schedFetch(`leave-windows/${year}/publish`, { method: 'POST', body: {} });
            onNotify(`${year} leave year published. Staff can now pick their leave months.`, 'success');
            setConfirmYear(null);
            await loadYear(year);
        } catch (err) {
            onNotify(errorText(err), 'error');
        } finally {
            setPublishing(null);
        }
    };

    return (
        <div className="ro-page ro-stack">
            <Card
                title="Annual leave year" wide icon="beach_access"
                sub="Publish a year to let staff pick their annual leave months in the app (up to two months each). It applies to the whole facility."
                flush
            >
                {years.map(year => {
                    const st = state[year];
                    const w = st?.window;
                    return (
                        <div key={year} className="ro-year-item">
                            <div className="ro-year">
                                <span className="ro-year__name">{year}</span>
                                <span className="ro-year__state">
                                    {!st || st.loading
                                        ? 'Loading…'
                                        : st.error
                                            ? <>Couldn’t load: {st.error}</>
                                            : w?.published
                                                ? <><span className="badge badge-success" style={{ fontSize: 10, marginRight: 8 }}>Published</span>{w.published_at ? `on ${formatWhen(w.published_at)}. ` : ''}Staff can pick their leave months.</>
                                                : <><span className="badge badge-neutral" style={{ fontSize: 10, marginRight: 8 }}>Not published</span>Staff can’t pick leave months for {year} yet.</>}
                                </span>
                                {st?.error ? (
                                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => void loadYear(year)}><Icon name="refresh" size={15} />Try again</button>
                                ) : w && !w.published && confirmYear !== year ? (
                                    <button type="button" className="btn btn-primary btn-sm" onClick={() => setConfirmYear(year)}>Publish {year}</button>
                                ) : null}
                            </div>
                            {confirmYear === year && (
                                <div style={{ padding: '0 22px 14px' }}>
                                    <div className="ro-callout ro-callout--warn" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
                                        <Icon name="event_available" size={17} />
                                        <div style={{ flex: 1, minWidth: 220 }}>
                                            <strong>Publish the {year} leave year?</strong> Staff can start picking their leave months straight away.
                                            It can’t be unpublished from here.
                                        </div>
                                        <span className="ro-inline-confirm">
                                            <button type="button" className="btn btn-secondary btn-sm" disabled={publishing === year} onClick={() => setConfirmYear(null)}>Cancel</button>
                                            <button type="button" className="btn btn-primary btn-sm" disabled={publishing === year} onClick={() => void publish(year)}>
                                                {publishing === year ? 'Publishing…' : `Publish ${year}`}
                                            </button>
                                        </span>
                                    </div>
                                </div>
                            )}
                        </div>
                    );
                })}
            </Card>
        </div>
    );
}
