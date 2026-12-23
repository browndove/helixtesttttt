'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import FacilityGeofence from '@/components/geofence/FacilityGeofence';
import { MacVibrancyToast, MacVibrancyToastPortal, macToastLeading } from '@/components/MacVibrancyToast';
import { fetchAllStaffPayload } from '@/lib/fetch-all-staff';
import { personFromStaff, SCHEDULING_OFF_MESSAGE, type Person } from '@/lib/roster-api';
import { FACILITY_SCHEDULING_EVENT, readCachedSchedulingEnabled } from '@/lib/facility-product';
import TopBar from '@/components/TopBar';
import '@/components/glass/glass-page.css';
import './scheduling.css';
import './roster.css';
import ClockRulesTab from './ClockRulesTab';
import ShiftTypesTab from './ShiftTypesTab';
import RosterVisibilityTab from './RosterVisibilityTab';
import SchedulersTab from './SchedulersTab';
import { Empty, Icon, type Notify } from './roster-ui';

/**
 * Scheduling in the admin panel: facility-wide settings only. Per-roster settings (rest,
 * min/max staff, ranks, targets, staff rules, templates…) belong in the scheduling app.
 * Scheduling on/off is in Settings, under Facility.
 */

type Tab = 'locations' | 'clock-rules' | 'shift-types' | 'visibility' | 'schedulers';
type Toast = { message: string; variant: 'success' | 'error' | 'info' };

const TABS: Array<{ id: Tab; icon: string; label: string; sub: string }> = [
    { id: 'locations', icon: 'travel_explore', label: 'Clock-in locations', sub: 'Where staff can clock in' },
    { id: 'clock-rules', icon: 'schedule', label: 'Clock-in rules', sub: 'Time zone, grace and auto clock-out' },
    // Standard shift codes (ShiftTypesTab) are built but hidden for now; add this back to show them:
    // { id: 'shift-types', icon: 'view_timeline', label: 'Standard shift codes', sub: 'Codes new workstations copy' },
    { id: 'visibility', icon: 'visibility', label: 'Roster visibility', sub: 'What staff see of other departments' },
    { id: 'schedulers', icon: 'manage_accounts', label: 'Schedulers', sub: 'Who builds each workstation’s roster' },
];

function tabFromHash(): Tab {
    const h = window.location.hash.slice(1);
    // Old links (#geofencing) open the locations tab.
    if (h === 'geofencing') return 'locations';
    return (TABS.some(t => t.id === h) ? h : 'locations') as Tab;
}

function listOf(raw: unknown, keys: string[]): Record<string, unknown>[] {
    if (Array.isArray(raw)) return raw as Record<string, unknown>[];
    const rec = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    for (const k of keys) if (Array.isArray(rec[k])) return rec[k] as Record<string, unknown>[];
    return [];
}

export default function SchedulingWorkspace() {
    const [tab, setTab] = useState<Tab>('locations');
    const [people, setPeople] = useState<Person[]>([]);
    /** True once the facility has scheduling turned off (from Settings, the sidebar's load, or a 403). */
    const [schedulingOff, setSchedulingOff] = useState(false);

    const [toast, setToast] = useState<Toast | null>(null);
    const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const notify = useCallback<Notify>((message, variant = 'info') => {
        if (toastTimer.current) clearTimeout(toastTimer.current);
        setToast({ message, variant });
        toastTimer.current = setTimeout(() => setToast(null), 4000);
    }, []);

    useEffect(() => {
        const sync = () => setSchedulingOff(readCachedSchedulingEnabled() === false);
        const onChange = (e: Event) => setSchedulingOff((e as CustomEvent<boolean>).detail === false);
        sync();
        window.addEventListener(FACILITY_SCHEDULING_EVENT, onChange);
        return () => window.removeEventListener(FACILITY_SCHEDULING_EVENT, onChange);
    }, []);

    // The open tab lives in the URL hash (#clock-rules) so links and reloads keep it.
    useEffect(() => {
        const sync = () => setTab(tabFromHash());
        sync();
        window.addEventListener('hashchange', sync);
        return () => window.removeEventListener('hashchange', sync);
    }, []);
    const go = (t: Tab) => {
        setTab(t);
        window.history.replaceState(null, '', `#${t}`);
    };

    // Staff, for picking who sees every roster and who schedules a workstation.
    useEffect(() => {
        let alive = true;
        void fetchAllStaffPayload({ credentials: 'include' }).then(({ ok, data }) => {
            if (!alive || !ok) return;
            const list = listOf(data, ['items']).map(personFromStaff).filter((p): p is Person => !!p);
            setPeople(list.sort((a, b) => a.name.localeCompare(b.name)));
        }).catch(() => {});
        return () => { alive = false; };
    }, []);

    const current = TABS.find(t => t.id === tab)!;

    const body = () => {
        if (schedulingOff) {
            return (
                <section className="settings-section ro-page">
                    <Empty
                        icon="event_busy"
                        title={SCHEDULING_OFF_MESSAGE}
                        text="Rosters, leave and attendance are kept. An admin can turn scheduling back on in Settings, under Facility."
                    />
                </section>
            );
        }
        switch (tab) {
            case 'locations': return <FacilityGeofence embedded />;
            case 'clock-rules': return <ClockRulesTab onNotify={notify} onOpenLocations={() => go('locations')} />;
            case 'shift-types': return <ShiftTypesTab onNotify={notify} />;
            case 'visibility': return <RosterVisibilityTab people={people} onNotify={notify} />;
            case 'schedulers': return <SchedulersTab people={people} onNotify={notify} />;
        }
    };

    return (
        <>
            {toast && (
                <MacVibrancyToastPortal>
                    <MacVibrancyToast message={toast.message} variant={toast.variant} leading={macToastLeading(toast.variant)} onDismiss={() => setToast(null)} />
                </MacVibrancyToastPortal>
            )}
            <div className="app-main">
                <TopBar title="Scheduling" subtitle={current.sub} />

                <div className="ro-tabs" role="tablist" aria-label="Scheduling settings">
                    {TABS.map(t => (
                        <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`ro-tab${tab === t.id ? ' is-on' : ''}`} onClick={() => go(t.id)}>
                            <Icon name={t.icon} size={16} />{t.label}
                        </button>
                    ))}
                </div>

                {tab === 'locations' && !schedulingOff ? (
                    <main className="sc-main sc-main--fill gx-page">{body()}</main>
                ) : (
                    <main className="ro-main">{body()}</main>
                )}
            </div>
        </>
    );
}
