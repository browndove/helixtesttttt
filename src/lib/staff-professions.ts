/**
 * Official profession (job title) list (GET /auth/join/professions), the same global
 * catalog the mobile signup screen and the internal "Job titles & ranks" screen use.
 * Free text is accepted, so a job title that isn't on the list can still be typed.
 */
import type { CustomSelectOption } from '@/components/CustomSelect';

export type StaffProfession = { id: string; name: string; frequentlySelected: boolean };
export type StaffProfessionList = {
    /** Every profession name, common ones first then the rest A–Z. */
    titles: string[];
    /** The curated "frequently selected" names, in the order the backend gives them. */
    common: string[];
    /** Whether a job title off the list may be typed. */
    freeText: boolean;
};

function rec(v: unknown): Record<string, unknown> | null {
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function str(v: unknown): string {
    return typeof v === 'string' ? v.trim() : '';
}

export function parseStaffProfessions(raw: unknown): StaffProfessionList {
    const top = rec(raw) || {};
    const body = rec(top.data) || top;

    const professions = (Array.isArray(body.professions) ? body.professions : [])
        .map((p): StaffProfession | null => {
            const x = rec(p);
            const name = str(x?.name);
            if (!x || !name) return null;
            return { id: str(x.id) || name, name, frequentlySelected: x.frequently_selected === true };
        })
        .filter((p): p is StaffProfession => Boolean(p));

    // Curated order for the common names: the top-level list when present, else the flagged ones.
    const curated = (Array.isArray(body.frequently_selected) ? body.frequently_selected : [])
        .map(str)
        .filter(Boolean);
    const names = professions.map((p) => p.name);
    const nameSet = new Set(names.map((n) => n.toLowerCase()));
    const common = (curated.length
        ? curated.filter((n) => nameSet.has(n.toLowerCase()))
        : professions.filter((p) => p.frequentlySelected).map((p) => p.name));

    const commonLower = new Set(common.map((n) => n.toLowerCase()));
    const rest = names
        .filter((n) => !commonLower.has(n.toLowerCase()))
        .sort((a, b) => a.localeCompare(b));

    return {
        titles: [...common, ...rest],
        common,
        freeText: body.free_text_accepted !== false,
    };
}

/** Options for the job-title CustomSelect: common names first, then the rest, each under a heading. */
export function professionOptions(list: StaffProfessionList): CustomSelectOption[] {
    const commonLower = new Set(list.common.map((n) => n.toLowerCase()));
    const rest = list.titles.filter((n) => !commonLower.has(n.toLowerCase()));
    return [
        ...list.common.map((name) => ({ label: name, value: name, group: 'Frequently selected' })),
        ...rest.map((name) => ({ label: name, value: name, group: 'All professions' })),
    ];
}

let cached: Promise<StaffProfessionList> | null = null;

/** Loads the list once per page session; a failed load is retried on the next call. */
export function fetchStaffProfessions(): Promise<StaffProfessionList> {
    if (!cached) {
        cached = fetch('/api/proxy/auth/join/professions')
            .then(async (res) => {
                if (!res.ok) throw new Error(`Profession list failed (${res.status})`);
                const list = parseStaffProfessions(await res.json());
                if (!list.titles.length) throw new Error('Profession list is empty');
                return list;
            })
            .catch((err) => {
                cached = null;
                throw err;
            });
    }
    return cached;
}
