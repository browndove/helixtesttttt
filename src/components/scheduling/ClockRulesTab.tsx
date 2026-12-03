'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import CustomSelect from '@/components/CustomSelect';
import {
    CLOCK_DEFAULTS,
    errorText,
    normalizeClockSettings,
    sameJson,
    schedFetch,
    type ClockSettings,
} from '@/lib/roster-api';
import { Callout, Card, Empty, Icon, Loading, NumberInput, Row, SaveBar, Segmented, Switch, type Notify } from './roster-ui';

/**
 * Facility clock-in rules (GET/PUT /scheduling/clock-settings, partial update): time zone,
 * how clock-in works, grace and auto close. Locations are on the Clock-in locations tab.
 */

const pick = (s: ClockSettings): ClockSettings => ({
    time_zone: s.time_zone,
    mode: s.mode,
    boundary_enabled: s.boundary_enabled,
    early_arrival_minutes: s.early_arrival_minutes,
    short_tolerance_minutes: s.short_tolerance_minutes,
    auto_close_minutes: s.auto_close_minutes,
    clock_out_reminder_minutes: s.clock_out_reminder_minutes,
    gps_tolerance_m: s.gps_tolerance_m,
    max_accuracy_m: s.max_accuracy_m,
});

function timeZones(current: string): string[] {
    let list: string[] = [];
    try {
        list = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') || [];
    } catch { /* older browser */ }
    if (!list.length) list = ['Africa/Accra', 'Africa/Lagos', 'Africa/Nairobi', 'Africa/Johannesburg', 'Europe/London', 'UTC'];
    return list.includes(current) ? list : [current, ...list];
}

export default function ClockRulesTab({ onNotify, onOpenLocations }: { onNotify: Notify; onOpenLocations: () => void }) {
    const [saved, setSaved] = useState<ClockSettings | null>(null);
    const [draft, setDraft] = useState<ClockSettings | null>(null);
    const [zones, setZones] = useState(0);
    const [error, setError] = useState('');
    const [saving, setSaving] = useState(false);

    const load = useCallback(async () => {
        setError('');
        try {
            const s = normalizeClockSettings(await schedFetch<unknown>('clock-settings'));
            setZones(s.enabledIncludeZones);
            setSaved(pick(s));
            setDraft(pick(s));
        } catch (err) {
            setError(errorText(err));
        }
    }, []);
    useEffect(() => { void load(); }, [load]);

    const zoneOptions = useMemo(() => timeZones(draft?.time_zone || CLOCK_DEFAULTS.time_zone).map(z => ({ value: z, label: z.replace(/_/g, ' ') })), [draft?.time_zone]);

    if (!draft && !error) return <div className="ro-page"><Loading /></div>;
    if (!draft || !saved) {
        return (
            <div className="ro-page">
                <section className="settings-section">
                    <Empty icon="cloud_off" title="Couldn’t load clock-in rules" text={error} action={<button type="button" className="btn btn-secondary btn-sm" onClick={() => void load()}><Icon name="refresh" size={15} />Try again</button>} />
                </section>
            </div>
        );
    }

    const set = (patch: Partial<ClockSettings>) => setDraft(d => (d ? { ...d, ...patch } : d));
    const dirty = !sameJson(saved, draft);
    const needsZone = (draft.boundary_enabled || draft.mode === 'automatic') && zones === 0;

    const save = async () => {
        if (needsZone) {
            onNotify('Add a clock-in location first: requiring a location and automatic clock-in both need one.', 'error');
            return;
        }
        setSaving(true);
        try {
            // Partial update: send only what changed.
            const body = Object.fromEntries(Object.entries(draft).filter(([k, v]) => !sameJson(saved[k as keyof ClockSettings], v)));
            const reply = normalizeClockSettings(await schedFetch<unknown>('clock-settings', { method: 'PUT', body }));
            setZones(reply.enabledIncludeZones);
            setSaved(pick(reply));
            setDraft(pick(reply));
            onNotify('Clock-in rules saved', 'success');
        } catch (err) {
            onNotify(errorText(err), 'error');
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="ro-page ro-stack">
            <Card title="Clock-in" icon="login" sub="How staff clock in and out at this facility." flush>
                <Row label="Time zone" help="Shift times and attendance are read in this time zone.">
                    <div style={{ width: 260 }}>
                        <CustomSelect value={draft.time_zone} onChange={v => set({ time_zone: v })} options={zoneOptions} searchPlaceholder="Search time zones" dropdownMinWidth={300} maxH={320} />
                    </div>
                </Row>
                <Row
                    label="How clock-in works"
                    help={draft.mode === 'automatic'
                        ? 'Staff are clocked in automatically when they arrive at a clock-in location.'
                        : 'Staff tap to clock in and confirm it in the app.'}
                >
                    <Segmented
                        label="How clock-in works"
                        value={draft.mode}
                        onChange={v => set({ mode: v })}
                        options={[{ value: 'confirm', label: 'Staff confirm' }, { value: 'automatic', label: 'Automatic' }]}
                    />
                </Row>
                <Row label="Must be at a clock-in location" help="Clock-in only counts inside one of the facility’s clock-in locations.">
                    <Switch label="Must be at a clock-in location" checked={draft.boundary_enabled} onChange={v => set({ boundary_enabled: v })} />
                </Row>
                {needsZone && (
                    <div style={{ padding: '0 22px 14px' }}>
                        <Callout tone="warn" icon="location_off">
                            There are no clock-in locations yet, so this can’t be saved.{' '}
                            <button type="button" className="ro-link" onClick={onOpenLocations}>Add a location</button>
                        </Callout>
                    </div>
                )}
            </Card>

            <Card title="Timing" icon="timer" sub="Grace periods and automatic clock-out." flush>
                <Row label="Earliest clock-in" help="How long before a shift starts staff can clock in.">
                    <NumberInput label="Earliest clock-in" value={draft.early_arrival_minutes} onChange={n => set({ early_arrival_minutes: n })} suffix="min" max={240} />
                </Row>
                <Row label="Late and early-leave grace" help="Arriving this late, or leaving this early, isn’t flagged.">
                    <NumberInput label="Late and early-leave grace" value={draft.short_tolerance_minutes} onChange={n => set({ short_tolerance_minutes: n })} suffix="min" max={120} />
                </Row>
                <Row label="Clock-out reminder" help="Remind staff who are still clocked in this long after their shift ends.">
                    <NumberInput label="Clock-out reminder" value={draft.clock_out_reminder_minutes} onChange={n => set({ clock_out_reminder_minutes: n })} suffix="min" max={240} />
                </Row>
                <Row label="Auto clock-out" help="Close a shift that’s still open this long after it ends.">
                    <NumberInput label="Auto clock-out" value={draft.auto_close_minutes} onChange={n => set({ auto_close_minutes: n })} suffix="min" max={1440} />
                </Row>
            </Card>

            <Card title="Location accuracy" icon="gps_fixed" sub="How strict the phone’s location check is at the edge of a clock-in location." flush>
                <Row label="GPS allowance" help="This much of a phone’s reported GPS error counts in the staff member’s favour (0–200 m).">
                    <NumberInput label="GPS allowance" value={draft.gps_tolerance_m} onChange={n => set({ gps_tolerance_m: n })} suffix="m" max={200} />
                </Row>
                <Row label="Reject poor GPS" help="Locations less accurate than this are refused (20–500 m).">
                    <NumberInput label="Reject poor GPS" value={draft.max_accuracy_m} onChange={n => set({ max_accuracy_m: n })} suffix="m" min={20} max={500} />
                </Row>
            </Card>

            <SaveBar dirty={dirty} saving={saving} onSave={() => void save()} onDiscard={() => setDraft(saved)} />
        </div>
    );
}
