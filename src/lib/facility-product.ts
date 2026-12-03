/**
 * Facility product, set by the facility's own admins or Helix internal admins
 * (PUT /facilities/{id}/product): `full` is all of Helix; `scheduling_only` keeps
 * rosters, leave, requests, clock-in/attendance, staff, departments, roles and sites, and
 * turns off messaging, calls, patients, escalations, clinical tools and gamification.
 */
export type FacilityProduct = 'full' | 'scheduling_only';

export const FACILITY_PRODUCT_OPTIONS: { value: FacilityProduct; label: string; hint: string }[] = [
    { value: 'full', label: 'Full Helix', hint: 'Messaging, calls, patients, escalations, clinical tools and scheduling.' },
    { value: 'scheduling_only', label: 'Scheduling only', hint: 'Rosters, leave, requests and clock-in. No messaging, calls, patients or clinical tools.' },
];

/** Missing or unknown values mean `full` (the backend default). */
export function readFacilityProduct(raw: unknown): FacilityProduct {
    if (!raw || typeof raw !== 'object') return 'full';
    const rec = raw as Record<string, unknown>;
    const source = (rec.data && typeof rec.data === 'object' ? rec.data : rec) as Record<string, unknown>;
    return source.product === 'scheduling_only' ? 'scheduling_only' : 'full';
}

export function facilityProductLabel(product: FacilityProduct): string {
    return product === 'scheduling_only' ? 'Scheduling only' : 'Full Helix';
}

/** Friendly text for the product-specific API errors (falls back to the backend message). */
export function facilityProductErrorMessage(data: Record<string, unknown>, fallback: string): string {
    const code = String(data.code || data.error_code || data.error || '').trim();
    if (code === 'invalid_product') return 'Product must be Full Helix or Scheduling only.';
    if (code === 'product_internal_only') return 'You don’t have permission to change this facility’s product.';
    return String(data.message || data.detail || data.error || fallback);
}

/** Last known product for this browser, so the sidebar doesn't flash clinical links on load. */
const PRODUCT_CACHE_KEY = 'helix-facility-product';
/** Fired on window when the product is loaded or changed (detail: FacilityProduct). */
export const FACILITY_PRODUCT_EVENT = 'helix:facility-product';

export function readCachedFacilityProduct(): FacilityProduct | null {
    try {
        const v = window.localStorage.getItem(PRODUCT_CACHE_KEY);
        return v === 'full' || v === 'scheduling_only' ? v : null;
    } catch {
        return null;
    }
}

export function publishFacilityProduct(product: FacilityProduct): void {
    try { window.localStorage.setItem(PRODUCT_CACHE_KEY, product); } catch { /* storage blocked */ }
    window.dispatchEvent(new CustomEvent<FacilityProduct>(FACILITY_PRODUCT_EVENT, { detail: product }));
}

export function clearCachedFacilityProduct(): void {
    try { window.localStorage.removeItem(PRODUCT_CACHE_KEY); } catch { /* storage blocked */ }
}

/** Facility payloads may come wrapped in a list (GET /facilities); the first entry is the facility. */
export function readFacilityProductFromPayload(raw: unknown): FacilityProduct | null {
    const first = Array.isArray(raw) ? raw[0] : raw;
    if (!first || typeof first !== 'object') return null;
    const rec = first as Record<string, unknown>;
    const source = (rec.data && typeof rec.data === 'object' && !Array.isArray(rec.data) ? rec.data : rec) as Record<string, unknown>;
    if (!('product' in source)) return null;
    return readFacilityProduct(source);
}

/**
 * Scheduling on/off (Full Helix facilities only; always on for Scheduling only).
 * Read from `scheduling_enabled`, else `features.scheduling`; missing means on.
 */
export function readSchedulingEnabled(raw: unknown): boolean {
    const first = Array.isArray(raw) ? raw[0] : raw;
    if (!first || typeof first !== 'object') return true;
    const rec = first as Record<string, unknown>;
    const source = (rec.data && typeof rec.data === 'object' && !Array.isArray(rec.data) ? rec.data : rec) as Record<string, unknown>;
    if (source.product === 'scheduling_only') return true;
    if (typeof source.scheduling_enabled === 'boolean') return source.scheduling_enabled;
    const features = source.features && typeof source.features === 'object' ? source.features as Record<string, unknown> : null;
    if (features && typeof features.scheduling === 'boolean') return features.scheduling;
    return true;
}

const SCHEDULING_CACHE_KEY = 'helix-facility-scheduling';
/** Fired on window when scheduling is loaded or switched (detail: boolean). */
export const FACILITY_SCHEDULING_EVENT = 'helix:facility-scheduling';

export function readCachedSchedulingEnabled(): boolean | null {
    try {
        const v = window.localStorage.getItem(SCHEDULING_CACHE_KEY);
        return v === 'on' ? true : v === 'off' ? false : null;
    } catch {
        return null;
    }
}

export function publishSchedulingEnabled(enabled: boolean): void {
    try { window.localStorage.setItem(SCHEDULING_CACHE_KEY, enabled ? 'on' : 'off'); } catch { /* storage blocked */ }
    window.dispatchEvent(new CustomEvent<boolean>(FACILITY_SCHEDULING_EVENT, { detail: enabled }));
}

export function clearCachedSchedulingEnabled(): void {
    try { window.localStorage.removeItem(SCHEDULING_CACHE_KEY); } catch { /* storage blocked */ }
}

/** Friendly text for scheduling switch errors. */
export function schedulingSwitchErrorMessage(status: number, data: Record<string, unknown>): string {
    const code = String(data.error_code || data.code || '').trim();
    if (code === 'scheduling_only') return 'This facility is Scheduling only, so scheduling can’t be turned off.';
    if (status === 403) return 'Only admins can turn scheduling on or off.';
    return String(data.message || data.detail || data.error || 'Couldn’t change scheduling.');
}

/** True for the 403 the scheduling API returns once scheduling is turned off. */
export function isSchedulingOffError(status: number, data: unknown): boolean {
    if (status !== 403 || !data || typeof data !== 'object') return false;
    const rec = data as Record<string, unknown>;
    return String(rec.error_code || rec.code || '') === 'feature_not_in_plan'
        && (rec.feature === undefined || rec.feature === 'scheduling');
}
