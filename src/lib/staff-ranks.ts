/**
 * Official staff rank list (GET /auth/join/ranks), shared with the mobile signup screen.
 * A staff member's rank comes back on staff records as the rank name in `additional_title`;
 * "Not applicable" is stored as no rank, so `additional_title` is left out.
 */
export const RANK_NOT_APPLICABLE = 'not_applicable';

export type StaffRank = { id: string; name: string; abbreviation?: string; group: string; label: string };
export type StaffRankGroup = { id: string; name: string };
export type StaffRankList = { ranks: StaffRank[]; groups: StaffRankGroup[] };

function rec(v: unknown): Record<string, unknown> | null {
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function str(v: unknown): string {
    return typeof v === 'string' ? v.trim() : '';
}

export function parseStaffRanks(raw: unknown): StaffRankList {
    const top = rec(raw) || {};
    const body = rec(top.data) || top;
    const ranks = (Array.isArray(body.ranks) ? body.ranks : [])
        .map((r): StaffRank | null => {
            const x = rec(r);
            const id = str(x?.id);
            const name = str(x?.name);
            if (!x || !id || !name) return null;
            return {
                id,
                name,
                abbreviation: str(x.abbreviation) || undefined,
                group: str(x.group) || 'other',
                label: str(x.label) || name,
            };
        })
        .filter((r): r is StaffRank => Boolean(r));
    const groups = (Array.isArray(body.rank_groups) ? body.rank_groups : [])
        .map((g): StaffRankGroup | null => {
            const x = rec(g);
            const id = str(x?.id);
            return x && id ? { id, name: str(x.name) || id } : null;
        })
        .filter((g): g is StaffRankGroup => Boolean(g));
    return { ranks, groups };
}

let cached: Promise<StaffRankList> | null = null;

/** Loads the list once per page session; a failed load is retried on the next call. */
export function fetchStaffRanks(): Promise<StaffRankList> {
    if (!cached) {
        cached = fetch('/api/proxy/auth/join/ranks')
            .then(async res => {
                if (!res.ok) throw new Error(`Rank list failed (${res.status})`);
                const list = parseStaffRanks(await res.json());
                if (!list.ranks.length) throw new Error('Rank list is empty');
                return list;
            })
            .catch(err => {
                cached = null;
                throw err;
            });
    }
    return cached;
}

/** The rank whose name matches a staff record's `additional_title`, if any. */
export function rankIdForTitle(ranks: StaffRank[], title: string | undefined): string {
    const t = (title || '').trim().toLowerCase();
    if (!t) return '';
    return ranks.find(r => r.name.toLowerCase() === t || r.label.toLowerCase() === t)?.id || '';
}
