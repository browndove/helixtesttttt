/**
 * Facility geofence helpers. Zones are the facility's clock-in zones (/scheduling/clock-zones).
 * Where the API doesn't have that endpoint yet, the page falls back to a per-browser draft.
 */

import { isSchedulingOffError, publishSchedulingEnabled } from '@/lib/facility-product';
import { TIMEZONE_PLACES } from '@/lib/timezone-places';

export type LatLng = [number, number];

export type GeofenceZone = {
    id: string;
    name: string;
    /** Outer ring, unclosed (first point is not repeated at the end). */
    points: LatLng[];
    createdAt: string;
    updatedAt: string;
    /** Server fields, kept so a rename doesn't change them. New zones are include polygons. */
    kind?: ZoneKind;
    enabled?: boolean;
    /** Set while the zone is still the circle it was saved as; `points` is then an outline for the map. */
    circle?: ZoneCircle | null;
    warnings?: string[];
    /** The facility's main site. Only one zone is ever marked; the server unmarks the previous one. */
    isMainSite?: boolean;
};

export type ZoneKind = 'include' | 'exclude';
export type ZoneCircle = { center_lat: number; center_lng: number; radius_m: number };

export type PlaceResult = {
    id: string;
    name: string;
    address: string;
    kind: string;
    center: LatLng;
    bounds: [LatLng, LatLng] | null;
    /** Lower-case ISO country code, when the provider gives one. */
    country?: string;
};

const EARTH_RADIUS_M = 6371008.8;
const rad = (deg: number) => (deg * Math.PI) / 180;

/** Geodesic polygon area in square metres (spherical excess, accurate to well under 1% at facility scale). */
export function polygonAreaM2(points: LatLng[]): number {
    if (points.length < 3) return 0;
    let total = 0;
    for (let i = 0; i < points.length; i++) {
        const [lat1, lng1] = points[i];
        const [lat2, lng2] = points[(i + 1) % points.length];
        total += rad(lng2 - lng1) * (2 + Math.sin(rad(lat1)) + Math.sin(rad(lat2)));
    }
    return Math.abs((total * EARTH_RADIUS_M * EARTH_RADIUS_M) / 2);
}

export function distanceM([lat1, lng1]: LatLng, [lat2, lng2]: LatLng): number {
    const dLat = rad(lat2 - lat1);
    const dLng = rad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function polygonPerimeterM(points: LatLng[]): number {
    if (points.length < 2) return 0;
    let total = 0;
    for (let i = 0; i < points.length; i++) total += distanceM(points[i], points[(i + 1) % points.length]);
    return total;
}

/** Area-weighted centroid; falls back to the vertex average for degenerate rings. */
export function polygonCentroid(points: LatLng[]): LatLng {
    let a = 0;
    let cx = 0;
    let cy = 0;
    for (let i = 0; i < points.length; i++) {
        const [y1, x1] = points[i];
        const [y2, x2] = points[(i + 1) % points.length];
        const f = x1 * y2 - x2 * y1;
        a += f;
        cx += (x1 + x2) * f;
        cy += (y1 + y2) * f;
    }
    if (Math.abs(a) < 1e-12) {
        const n = points.length || 1;
        return [points.reduce((s, p) => s + p[0], 0) / n, points.reduce((s, p) => s + p[1], 0) / n];
    }
    return [cy / (3 * a), cx / (3 * a)];
}

export function formatArea(m2: number): string {
    if (m2 >= 1_000_000) {
        const km2 = m2 / 1_000_000;
        return `${km2.toLocaleString(undefined, { maximumFractionDigits: km2 >= 100 ? 0 : 2 })} km²`;
    }
    if (m2 >= 10_000) return `${(m2 / 10_000).toFixed(2)} ha`;
    return `${Math.round(m2).toLocaleString()} m²`;
}

export function formatDistance(m: number): string {
    return m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`;
}

export function newZoneId(): string {
    return `zone-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/* ── Local draft storage ─────────────────────────────────────── */

const storageKey = (facilityId: string) => `helix-geofence-draft:${facilityId || 'default'}`;

function isLatLng(v: unknown): v is LatLng {
    return Array.isArray(v) && v.length === 2 && v.every(n => typeof n === 'number' && Number.isFinite(n));
}

export function loadDraftZones(facilityId: string): GeofenceZone[] {
    try {
        const raw = window.localStorage.getItem(storageKey(facilityId));
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter((z): z is GeofenceZone =>
            z && typeof z.id === 'string' && typeof z.name === 'string'
            && Array.isArray(z.points) && z.points.length >= 3 && z.points.every(isLatLng));
    } catch {
        return [];
    }
}

export function saveDraftZones(facilityId: string, zones: GeofenceZone[]): boolean {
    try {
        window.localStorage.setItem(storageKey(facilityId), JSON.stringify(zones));
        return true;
    } catch {
        return false;
    }
}

/** GeoJSON FeatureCollection (lng/lat order, closed rings) for the future API. */
export function zonesToGeoJson(zones: GeofenceZone[], facility: { id: string; name: string }) {
    return {
        type: 'FeatureCollection' as const,
        features: zones.map(zone => ({
            type: 'Feature' as const,
            id: zone.id,
            properties: {
                name: zone.name,
                facility_id: facility.id || null,
                facility_name: facility.name || null,
                area_m2: Math.round(polygonAreaM2(zone.points)),
                created_at: zone.createdAt,
                updated_at: zone.updatedAt,
            },
            geometry: {
                type: 'Polygon' as const,
                coordinates: [[...zone.points, zone.points[0]].map(([lat, lng]) => [lng, lat])],
            },
        })),
    };
}

/* ── Place search ────────────────────────────────────────────────
 * Two providers, queried together: Mapbox Search Box knows named places (hospitals,
 * clinics, schools), while MapTiler (OpenStreetMap) covers suburbs and streets (e.g. in
 * Ghana) that Mapbox's data mostly lacks. Search is worldwide: a home pass (both providers,
 * limited to the viewer's country from guessViewerPlace) is listed ahead of a worldwide
 * Mapbox pass, wherever the map happens to be pointing. */

/** Legacy names some browsers still report, mapped to their current tz database name. */
const TIMEZONE_ALIASES: Record<string, string> = {
    'Asia/Calcutta': 'Asia/Kolkata', 'Asia/Saigon': 'Asia/Ho_Chi_Minh', 'Asia/Katmandu': 'Asia/Kathmandu',
    'Asia/Rangoon': 'Asia/Yangon', 'Europe/Kiev': 'Europe/Kyiv', 'America/Buenos_Aires': 'America/Argentina/Buenos_Aires',
    'America/Godthab': 'America/Nuuk', 'Atlantic/Faeroe': 'Atlantic/Faroe', 'Pacific/Truk': 'Pacific/Chuuk',
    'Pacific/Ponape': 'Pacific/Pohnpei', 'Asia/Ulan_Bator': 'Asia/Ulaanbaatar', 'Asia/Dacca': 'Asia/Dhaka',
    'Asia/Thimbu': 'Asia/Thimphu', 'Asia/Chongqing': 'Asia/Shanghai', 'Asia/Harbin': 'Asia/Shanghai',
    'Africa/Asmera': 'Africa/Asmara', 'America/Indianapolis': 'America/Indiana/Indianapolis',
    'America/Louisville': 'America/Kentucky/Louisville', 'Australia/ACT': 'Australia/Sydney',
    'US/Eastern': 'America/New_York', 'US/Central': 'America/Chicago', 'US/Mountain': 'America/Denver',
    'US/Pacific': 'America/Los_Angeles', 'GB': 'Europe/London',
    'America/Cordoba': 'America/Argentina/Cordoba', 'America/Catamarca': 'America/Argentina/Catamarca',
    'America/Jujuy': 'America/Argentina/Jujuy', 'America/Mendoza': 'America/Argentina/Mendoza',
    'America/Coral_Harbour': 'America/Atikokan', 'Pacific/Enderbury': 'Pacific/Kanton',
};

/**
 * Where the viewer probably is, from the browser's timezone: the country and its reference
 * city. Needs no permission prompt and makes no network call. Null when the zone is unknown
 * (e.g. "UTC").
 */
export function guessViewerPlace(): { country: string; center: LatLng } | null {
    try {
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
        const hit = TIMEZONE_PLACES[TIMEZONE_ALIASES[tz] || tz];
        return hit ? { country: hit[0], center: [hit[1], hit[2]] } : null;
    } catch {
        return null;
    }
}

/** Minimal shape of a Mapbox Search Box `forward` feature that this page reads. */
export type SearchFeatureLike = {
    geometry?: { type?: string; coordinates?: unknown };
    properties?: {
        mapbox_id?: string;
        name?: string;
        full_address?: string;
        place_formatted?: string;
        feature_type?: string;
        bbox?: number[];
        poi_category?: string[];
        context?: { country?: { country_code?: string } };
    };
};

/** Minimal shape of a MapTiler geocoding feature that this page reads. */
export type MapTilerFeatureLike = {
    id?: string | number;
    text?: string;
    place_name?: string;
    place_type?: string[];
    place_type_name?: string[];
    center?: number[];
    bbox?: number[];
    properties?: { country_code?: string };
};

const KIND_LABELS: Record<string, string> = {
    address: 'street', place: 'area', locality: 'area', neighbourhood: 'neighbourhood',
    neighborhood: 'neighbourhood', county: 'district', municipality: 'town', poi: '',
};

/** bbox is [w, s, e, n]; points with no extent come back as a zero-size box. */
function boundsFromBbox(bbox: unknown): [LatLng, LatLng] | null {
    const bb = Array.isArray(bbox) && bbox.length === 4 && bbox.every(Number.isFinite) ? bbox as number[] : null;
    return bb && (bb[0] !== bb[2] || bb[1] !== bb[3]) ? [[bb[1], bb[0]], [bb[3], bb[2]]] : null;
}

/** A bare number ("37") is a house number or postcode, never a place to fence. */
const isBareNumber = (name: string) => /^[\d\s\-/.,#()]+$/.test(name);

export function mapboxToPlaces(features: SearchFeatureLike[]): PlaceResult[] {
    return features.flatMap((f, idx) => {
        const coords = Array.isArray(f.geometry?.coordinates) ? f.geometry.coordinates as number[] : [];
        const [lng, lat] = coords;
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return [];
        const p = f.properties || {};
        const type = p.feature_type || '';
        if (type === 'postcode' || isBareNumber(p.name || '')) return [];
        return [{
            id: `mb-${p.mapbox_id || `${idx}-${lat},${lng}`}`,
            name: p.name || 'Unnamed place',
            address: p.place_formatted || p.full_address || '',
            kind: (p.poi_category?.[0] || (KIND_LABELS[type] ?? type)).replace(/_/g, ' '),
            center: [lat, lng] as LatLng,
            bounds: boundsFromBbox(p.bbox),
            country: p.context?.country?.country_code?.toLowerCase(),
        }];
    });
}

export function maptilerToPlaces(features: MapTilerFeatureLike[]): PlaceResult[] {
    return features.flatMap((f, idx) => {
        const [lng, lat] = Array.isArray(f.center) ? f.center : [NaN, NaN];
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return [];
        const full = f.place_name || '';
        const name = f.text || full.split(',')[0] || 'Unnamed place';
        const type = f.place_type?.[0] || '';
        if (type === 'postal_code' || isBareNumber(name)) return [];
        return [{
            id: `mt-${f.id ?? `${idx}-${lat},${lng}`}`,
            name,
            address: full.startsWith(name) ? full.slice(name.length).replace(/^,\s*/, '') : full,
            kind: (KIND_LABELS[type] ?? f.place_type_name?.[0] ?? type).replace(/_/g, ' '),
            center: [lat, lng] as LatLng,
            bounds: boundsFromBbox(f.bbox),
            country: f.properties?.country_code?.toLowerCase(),
        }];
    });
}

const normName = (n: string) => n.toLowerCase().replace(/[^a-z0-9]+/g, '');

/**
 * Closest name match first (exact, then prefix, then contains, then the rest). Among equally
 * good matches, places in the viewer's own country (`home`, e.g. "gh"; `mapbox` + `maptiler`
 * come from the home-country pass) beat anywhere else (`elsewhere`, the worldwide pass). So
 * "37" in Ghana finds 37 Military Hospital before Colombia or the US, while "New York" still
 * finds the city over "New York Street" in Ghana. Then Mapbox's named places lead, then areas
 * and streets, then other places. The same name within ~3 km is shown once.
 */
export function mergePlaces(query: string, mapbox: PlaceResult[], maptiler: PlaceResult[], elsewhere: PlaceResult[] = [], home = '', limit = 8): PlaceResult[] {
    const q = normName(query);
    const match = (p: PlaceResult) => {
        const n = normName(p.name);
        return n === q ? 0 : n.startsWith(q) ? 1 : n.includes(q) ? 2 : 3;
    };
    const isArea = (p: PlaceResult) => !!p.bounds || ['area', 'street', 'neighbourhood', 'district', 'town'].includes(p.kind);
    const tagged = [
        ...mapbox.map(p => ({ p, far: 0, tier: isArea(p) ? 1 : 0 })),
        ...maptiler.map(p => ({ p, far: 0, tier: isArea(p) ? 1 : 2 })),
        ...elsewhere.map(p => ({ p, far: 1, tier: isArea(p) ? 1 : 0 })),
    ];
    // Array.sort is stable, so each provider's own relevance order survives within a tier.
    const away = (p: PlaceResult) => (home && p.country === home ? 0 : 1);
    // Better name match first; then home country, then the home pass, then elsewhere.
    tagged.sort((a, b) => match(a.p) - match(b.p) || away(a.p) - away(b.p) || a.far - b.far || a.tier - b.tier);
    const out: PlaceResult[] = [];
    for (const { p } of tagged) {
        if (out.some(o => normName(o.name) === normName(p.name) && distanceM(o.center, p.center) < 3000)) continue;
        out.push(p);
        if (out.length >= limit) break;
    }
    return out;
}

/* ── Clock-in zones API (/api/v1/scheduling/clock-zones) ─────────
 * The API uses {lat, lng} objects; this page keeps [lat, lng] tuples. */

type ApiPoint = { lat: number; lng: number };

type ApiZone = {
    id: string;
    name: string;
    kind: ZoneKind;
    shape: 'circle' | 'polygon';
    enabled?: boolean;
    circle?: ZoneCircle | null;
    points?: ApiPoint[] | null;
    warnings?: string[] | null;
    is_main_site?: boolean;
    created_at?: string;
    updated_at?: string;
};

export class ZoneApiError extends Error {
    constructor(message: string, public status: number, public code: string) {
        super(message);
    }
}

const ZONES_URL = '/api/proxy/scheduling/clock-zones';

/** Outline of a circle for drawing on the map (the server still checks the real circle). */
export function circleOutline(c: ZoneCircle, steps = 64): LatLng[] {
    const out: LatLng[] = [];
    const latR = c.radius_m / 111320;
    const lngR = c.radius_m / (111320 * Math.cos(rad(c.center_lat)));
    for (let i = 0; i < steps; i++) {
        const t = (i / steps) * 2 * Math.PI;
        out.push([c.center_lat + latR * Math.sin(t), c.center_lng + lngR * Math.cos(t)]);
    }
    return out;
}

function fromApiZone(z: ApiZone): GeofenceZone | null {
    const circle = z.shape === 'circle' && z.circle ? z.circle : null;
    const points: LatLng[] = circle
        ? circleOutline(circle)
        : (z.points || []).filter(p => Number.isFinite(p?.lat) && Number.isFinite(p?.lng)).map(p => [p.lat, p.lng]);
    if (!z.id || points.length < 3) return null;
    const now = new Date().toISOString();
    return {
        id: z.id,
        name: z.name || '',
        points,
        createdAt: z.created_at || now,
        updatedAt: z.updated_at || now,
        kind: z.kind === 'exclude' ? 'exclude' : 'include',
        enabled: z.enabled !== false,
        circle,
        warnings: Array.isArray(z.warnings) ? z.warnings.filter(w => typeof w === 'string') : [],
        isMainSite: z.is_main_site === true,
    };
}

/**
 * Whole-zone body for POST/PUT. A circle stays a circle unless its shape was redrawn.
 * `is_main_site` is left out (the server keeps it) except when setMainSiteZone marks a zone.
 */
function toApiBody(zone: GeofenceZone): Record<string, unknown> {
    const body: Record<string, unknown> = { name: zone.name.trim(), kind: zone.kind || 'include' };
    if (zone.circle) {
        body.shape = 'circle';
        body.circle = { ...zone.circle, radius_m: Math.round(zone.circle.radius_m) };
    } else {
        body.shape = 'polygon';
        body.points = zone.points.map(([lat, lng]) => ({ lat, lng }));
    }
    if (zone.enabled !== undefined) body.enabled = zone.enabled;
    return body;
}

async function zoneRequest(path: string, method: string, body?: unknown): Promise<unknown> {
    const res = await fetch(`${ZONES_URL}${path}`, {
        method,
        credentials: 'include',
        headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data: unknown = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!res.ok) {
        if (isSchedulingOffError(res.status, data)) {
            publishSchedulingEnabled(false);
            throw new ZoneApiError('Scheduling is turned off for your facility.', res.status, 'feature_not_in_plan');
        }
        const rec = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
        const msg = [rec.message, rec.error, rec.detail].find(v => typeof v === 'string' && v.trim()) as string | undefined;
        const fallback = res.status === 403 ? 'Only facility admins can change clock-in zones.' : `Request failed (${res.status})`;
        throw new ZoneApiError(msg || fallback, res.status, typeof rec.error_code === 'string' ? rec.error_code : '');
    }
    return data;
}

function zoneFrom(data: unknown): GeofenceZone {
    const rec = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    const raw = (rec.data && typeof rec.data === 'object' ? rec.data : rec) as ApiZone;
    const zone = fromApiZone(raw);
    if (!zone) throw new ZoneApiError('The server returned an unreadable zone.', 502, '');
    return zone;
}

/**
 * The facility's zones, or null when this API has no clock-zones endpoint yet
 * (the list itself never 404s, so a 404 means the route is missing).
 */
export async function fetchClockZones(): Promise<GeofenceZone[] | null> {
    try {
        const data = await zoneRequest('', 'GET');
        const rec = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
        const list = Array.isArray(data) ? data : Array.isArray(rec.data) ? rec.data : Array.isArray(rec.zones) ? rec.zones : [];
        return (list as ApiZone[]).flatMap(z => fromApiZone(z) ?? []);
    } catch (err) {
        if (err instanceof ZoneApiError && err.status === 404) return null;
        throw err;
    }
}

export async function createClockZone(zone: GeofenceZone): Promise<GeofenceZone> {
    return zoneFrom(await zoneRequest('', 'POST', toApiBody(zone)));
}

export async function updateClockZone(zone: GeofenceZone): Promise<GeofenceZone> {
    return zoneFrom(await zoneRequest(`/${encodeURIComponent(zone.id)}`, 'PUT', toApiBody(zone)));
}

/** Marks this zone as the main site; the server unmarks the previous one. Facility admins only. */
export async function setMainSiteZone(zone: GeofenceZone): Promise<GeofenceZone> {
    try {
        return zoneFrom(await zoneRequest(`/${encodeURIComponent(zone.id)}`, 'PUT', { ...toApiBody(zone), is_main_site: true }));
    } catch (err) {
        if (err instanceof ZoneApiError && err.status === 403) {
            throw new ZoneApiError('Only facility admins can set the main site.', 403, err.code);
        }
        throw err;
    }
}

export async function deleteClockZone(id: string): Promise<void> {
    await zoneRequest(`/${encodeURIComponent(id)}`, 'DELETE');
}
