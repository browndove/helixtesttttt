'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import FacilityGeofence from '@/components/geofence/FacilityGeofence';
import { MacVibrancyToast, MacVibrancyToastPortal, macToastLeading } from '@/components/MacVibrancyToast';
import { API_ENDPOINTS } from '@/lib/config';
import { appendFacilityIdForProxy, getCachedClientFacilityId } from '@/lib/facility-client';
import { fetchAllStaffPayload } from '@/lib/fetch-all-staff';
import { personFromStaff, type Person } from '@/lib/roster-api';
import TopBar from '@/components/TopBar';
import CustomSelect from '@/components/CustomSelect';
// Geofencing (a glass page) still needs its tokens and the .sc-main--fill rule.
import '@/components/glass/glass-page.css';
import './scheduling.css';
import './roster.css';
import OtherRostersTab from './OtherRostersTab';
import RosterSettingsTab from './RosterSettingsTab';
import StaffRulesTab from './StaffRulesTab';
import { Empty, Icon, type Notify } from './roster-ui';

type Tab = 'roster-settings' | 'staff-rules' | 'other-rosters' | 'geofencing';
type Department = { id: string; name: string };
type Toast = { message: string; variant: 'success' | 'error' | 'info' };

const TABS: Array<{ id: Tab; icon: string; label: string; sub: string; perDept: boolean }> = [
    { id: 'roster-settings', icon: 'tune', label: 'Roster settings', sub: 'Defaults for every new roster', perDept: true },
    { id: 'staff-rules', icon: 'person_pin_circle', label: 'Staff rules', sub: 'Rules for specific people', perDept: true },
    { id: 'other-rosters', icon: 'visibility', label: 'Other rosters', sub: 'What staff can see across the facility', perDept: false },
    { id: 'geofencing', icon: 'travel_explore', label: 'Geofencing', sub: 'Facility boundary for clock-in', perDept: false },
];

const DEPT_KEY = () => `helix-scheduling-dept:${getCachedClientFacilityId() || 'default'}`;

function tabFromHash(): Tab {
    const h = window.location.hash.slice(1);
    return (TABS.some(t => t.id === h) ? h : 'roster-settings') as Tab;
}

function listOf(raw: unknown, keys: string[]): Record<string, unknown>[] {
    if (Array.isArray(raw)) return raw as Record<string, unknown>[];
    const rec = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    for (const k of keys) if (Array.isArray(rec[k])) return rec[k] as Record<string, unknown>[];
    return [];
}

export default function SchedulingWorkspace() {
    const [tab, setTab] = useState<Tab>('roster-settings');
    const [departments, setDepartments] = useState<Department[]>([]);
    const [deptId, setDeptId] = useState('');
    const [deptState, setDeptState] = useState<'loading' | 'ready' | 'error'>('loading');
    const [people, setPeople] = useState<Person[]>([]);

    const [toast, setToast] = useState<Toast | null>(null);
    const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const notify = useCallback<Notify>((message, variant = 'info') => {
        if (toastTimer.current) clearTimeout(toastTimer.current);
        setToast({ message, variant });
        toastTimer.current = setTimeout(() => setToast(null), 4000);
    }, []);

    // The open tab lives in the URL hash (#staff-rules) so links and reloads keep it.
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

    useEffect(() => {
        let alive = true;
        void (async () => {
            try {
                const res = await fetch(await appendFacilityIdForProxy(API_ENDPOINTS.DEPARTMENTS), { credentials: 'include' });
                if (!res.ok) throw new Error(String(res.status));
                const list = listOf(await res.json(), ['departments', 'items', 'data'])
                    .filter(d => typeof d.id === 'string')
                    .map(d => ({ id: d.id as string, name: String(d.name || 'Department') }))
                    .sort((a, b) => a.name.localeCompare(b.name));
                if (!alive) return;
                setDepartments(list);
                let saved = '';
                try { saved = window.localStorage.getItem(DEPT_KEY()) || ''; } catch { /* storage blocked */ }
                setDeptId(list.some(d => d.id === saved) ? saved : list[0]?.id || '');
                setDeptState('ready');
            } catch {
                if (alive) setDeptState('error');
            }
        })();
        void fetchAllStaffPayload({ credentials: 'include' }).then(({ ok, data }) => {
            if (!alive || !ok) return;
            const list = listOf(data, ['items']).map(personFromStaff).filter((p): p is Person => !!p);
            setPeople(list.sort((a, b) => a.name.localeCompare(b.name)));
        }).catch(() => {});
        return () => { alive = false; };
    }, []);

    const pickDept = (id: string) => {
        setDeptId(id);
        try { window.localStorage.setItem(DEPT_KEY(), id); } catch { /* storage blocked */ }
    };

    const current = TABS.find(t => t.id === tab)!;
    const dept = departments.find(d => d.id === deptId);

    const body = () => {
        if (tab === 'geofencing') return <FacilityGeofence embedded />;
        if (tab === 'other-rosters') return <OtherRostersTab people={people} onNotify={notify} />;
        if (deptState === 'loading') return <section className="settings-section ro-page"><Empty icon="hourglass_empty" title="Loading departments…" /></section>;
        if (deptState === 'error') return <section className="settings-section ro-page"><Empty icon="cloud_off" title="Couldn’t load departments" text="Refresh the page to try again." /></section>;
        if (!dept) return <section className="settings-section ro-page"><Empty icon="domain_add" title="No departments yet" text="Create a department first; rosters are made per department." /></section>;
        const p = { departmentId: dept.id, departmentName: dept.name, people, onNotify: notify };
        return tab === 'staff-rules' ? <StaffRulesTab key={dept.id} {...p} /> : <RosterSettingsTab key={dept.id} {...p} />;
    };

    return (
        <>
            {toast && (
                <MacVibrancyToastPortal>
                    <MacVibrancyToast message={toast.message} variant={toast.variant} leading={macToastLeading(toast.variant)} onDismiss={() => setToast(null)} />
                </MacVibrancyToastPortal>
            )}
            <div className="app-main">
                <TopBar
                    title="Scheduling"
                    subtitle={current.sub}
                    actions={current.perDept && departments.length > 0 ? (
                        <div className="ro-deptpick" aria-label="Department">
                            <CustomSelect
                                value={deptId}
                                onChange={pickDept}
                                options={departments.map(d => ({ value: d.id, label: d.name }))}
                                searchPlaceholder="Search departments…"
                                dropdownMinWidth={300}
                                maxH={340}
                            />
                        </div>
                    ) : undefined}
                />

                <div className="ro-tabs" role="tablist" aria-label="Scheduling sections">
                    {TABS.map(t => (
                        <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`ro-tab${tab === t.id ? ' is-on' : ''}`} onClick={() => go(t.id)}>
                            <Icon name={t.icon} size={16} />{t.label}
                        </button>
                    ))}
                </div>

                {tab === 'geofencing' ? (
                    <main className="sc-main sc-main--fill gx-page">{body()}</main>
                ) : (
                    <main className="ro-main">{body()}</main>
                )}
            </div>
        </>
    );
}
