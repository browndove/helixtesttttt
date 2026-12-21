/**
 * Resources store: the facility's Forms and Policies library, through `/api/proxy/resources/*`
 * (→ `/api/v1/resources/*`). The facility comes from the session, so `facilityId` is only used to
 * tell callers apart; it is not sent.
 *
 *   getTree       → GET    /resources/tree
 *   listFolder    → GET    /resources/folders/{id}          (null → the two categories from the tree)
 *   createFolder  → POST   /resources/folders               { parent_id, name }
 *   renameItem    → PATCH  /resources/items/{id}            { name }
 *   moveItem      → PATCH  /resources/items/{id}            { parent_id }
 *   deleteItem    → DELETE /resources/items/{id}
 *   uploadFiles   → POST   /resources/folders/{id}/files    multipart, field `files`
 *   getFileBlob   → GET    /resources/files/{id}/content
 *
 * Errors come back as { code, error }; `error` is shown as is.
 */

export type ResourceCategory = 'forms' | 'policies';

export type ResourceActor = {
    name: string;
    email: string;
    /** Their profile picture, when they have one. */
    photo_url?: string;
};

export type ResourceFolder = {
    id: string;
    type: 'folder';
    name: string;
    /** null only for the two fixed categories. */
    parent_id: string | null;
    category: ResourceCategory;
    /** The fixed Forms and Policies categories: can't be renamed, moved or deleted. */
    system: boolean;
    created_at: string;
    updated_at: string;
    created_by: ResourceActor | null;
};

export type ResourceFile = {
    id: string;
    type: 'file';
    name: string;
    parent_id: string;
    category: ResourceCategory;
    size: number;
    mime_type: string;
    created_at: string;
    updated_at: string;
    added_by: ResourceActor | null;
    /** The uploader's profile picture at the time of upload, if they had one. */
    added_by_photo_url?: string;
};

export type ResourceItem = ResourceFolder | ResourceFile;

/** Every folder (categories first) and every file of a facility. */
export type ResourceTree = { folders: ResourceFolder[]; files: ResourceFile[] };

export type FolderListing = {
    /** null for the root, which holds the two categories. */
    folder: ResourceFolder | null;
    /** Category → … → this folder. */
    breadcrumb: ResourceFolder[];
    folders: ResourceFolder[];
    files: ResourceFile[];
};

export type UploadRejection = { name: string; size: number; reason: 'too_large' | 'storage_failed' };
export type UploadResult = { uploaded: ResourceFile[]; rejected: UploadRejection[] };
export type DeleteResult = { deleted_folders: number; deleted_files: number };

export type ResourcesErrorCode =
    | 'not_found'
    | 'name_taken'
    | 'invalid_name'
    | 'invalid_move'
    | 'invalid_request'
    | 'locked'
    | 'forbidden'
    | 'too_large'
    | 'content_unavailable'
    | 'request_failed';

export class ResourcesError extends Error {
    code: ResourcesErrorCode;
    status: number;
    constructor(code: ResourcesErrorCode, message: string, status = 0) {
        super(message);
        this.name = 'ResourcesError';
        this.code = code;
        this.status = status;
    }
}

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_NAME_LENGTH = 120;

export const RESOURCE_CATEGORIES: ReadonlyArray<{ id: ResourceCategory; name: string }> = [
    { id: 'forms', name: 'Forms' },
    { id: 'policies', name: 'Policies' },
];

/* ── Parsing ─────────────────────────────────────────────────────────────────── */

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Rec : null);
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const isCategoryId = (id: unknown): id is ResourceCategory => id === 'forms' || id === 'policies';

function actorOf(v: unknown): ResourceActor | null {
    const r = rec(v);
    if (!r) return null;
    const name = str(r.name).trim();
    const email = str(r.email).trim();
    const photo = photoOf(r.photo_url);
    return name || email ? { name, email, ...(photo ? { photo_url: photo } : {}) } : null;
}

/** A picture address that is safe to load in an <img>: http(s) or a path on this site. */
function photoOf(v: unknown): string | undefined {
    const url = str(v).trim();
    return /^https?:\/\//i.test(url) || (url.startsWith('/') && !url.startsWith('//')) ? url : undefined;
}

function toFolder(v: unknown): ResourceFolder | null {
    const r = rec(v);
    if (!r || !str(r.id) || !str(r.name)) return null;
    const id = str(r.id);
    const parent = str(r.parent_id) || null;
    return {
        id,
        type: 'folder',
        name: str(r.name),
        parent_id: parent,
        category: isCategoryId(r.category) ? r.category : isCategoryId(id) ? id : 'forms',
        system: r.system === true || (isCategoryId(id) && !parent),
        created_at: str(r.created_at),
        updated_at: str(r.updated_at) || str(r.created_at),
        created_by: actorOf(r.created_by),
    };
}

function toFile(v: unknown): ResourceFile | null {
    const r = rec(v);
    if (!r || !str(r.id) || !str(r.name) || !str(r.parent_id)) return null;
    const photo = photoOf(r.added_by_photo_url);
    const size = typeof r.size === 'number' ? r.size : Number(r.size);
    return {
        id: str(r.id),
        type: 'file',
        name: str(r.name),
        parent_id: str(r.parent_id),
        category: isCategoryId(r.category) ? r.category : 'forms',
        size: Number.isFinite(size) && size > 0 ? size : 0,
        mime_type: str(r.mime_type),
        created_at: str(r.created_at),
        updated_at: str(r.updated_at) || str(r.created_at),
        added_by: actorOf(r.added_by),
        ...(photo ? { added_by_photo_url: photo } : {}),
    };
}

function toItem(v: unknown): ResourceItem {
    const r = rec(v);
    const item = r?.type === 'file' ? toFile(v) : toFolder(v);
    if (!item) throw new ResourcesError('request_failed', 'The server sent back something unexpected. Refresh and try again.');
    return item;
}

const list = <T>(v: unknown, map: (x: unknown) => T | null): T[] =>
    (Array.isArray(v) ? v : []).map(map).filter((x): x is T => x !== null);

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

/* ── Requests ────────────────────────────────────────────────────────────────── */

const BASE = '/api/proxy/resources';
const KNOWN_CODES = new Set<ResourcesErrorCode>([
    'not_found', 'name_taken', 'invalid_name', 'invalid_move', 'invalid_request', 'locked', 'forbidden', 'too_large',
]);

function fallbackMessage(status: number): string {
    if (status === 401) return 'Your session has ended. Sign in again.';
    if (status === 403) return 'Only facility admins can change resources.';
    if (status === 404) return 'This item no longer exists.';
    if (status === 413) return 'That upload is too large.';
    return 'Something went wrong. Try again.';
}

async function toError(res: Response): Promise<ResourcesError> {
    let body: Rec | null = null;
    try {
        body = rec(await res.json());
    } catch {
        /* not JSON */
    }
    const rawCode = str(body?.code);
    const code: ResourcesErrorCode = KNOWN_CODES.has(rawCode as ResourcesErrorCode)
        ? rawCode as ResourcesErrorCode
        : res.status === 404 ? 'not_found' : res.status === 413 ? 'too_large' : res.status === 403 ? 'forbidden' : 'request_failed';
    const message = str(body?.error).trim() || str(body?.message).trim() || fallbackMessage(res.status);
    return new ResourcesError(code, message, res.status);
}

async function call(path: string, init?: RequestInit): Promise<unknown> {
    let res: Response;
    try {
        res = await fetch(`${BASE}${path}`, { credentials: 'include', cache: 'no-store', ...init });
    } catch {
        throw new ResourcesError('request_failed', 'Couldn’t reach Helix. Check your connection and try again.');
    }
    if (!res.ok) throw await toError(res);
    const text = await res.text();
    if (!text) return null;
    try {
        return JSON.parse(text);
    } catch {
        throw new ResourcesError('request_failed', 'The server sent back something unexpected. Refresh and try again.', res.status);
    }
}

const json = (method: string, body: unknown): RequestInit => ({
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
});

function cleanName(raw: string): string {
    const name = raw.replace(/\s+/g, ' ').trim();
    if (!name) throw new ResourcesError('invalid_name', 'Enter a name.');
    if (name.length > MAX_NAME_LENGTH) throw new ResourcesError('invalid_name', `Names can be up to ${MAX_NAME_LENGTH} characters.`);
    if (/[\\/]/.test(name)) throw new ResourcesError('invalid_name', 'Names can’t contain / or \\.');
    return name;
}

/* ── API ─────────────────────────────────────────────────────────────────────── */

/** Everything a facility has stored: the two categories, all sub-folders and all files. */
export async function getTree(_facilityId: string): Promise<ResourceTree> {
    const data = rec(await call('/tree')) || {};
    const folders = list(data.folders, toFolder);
    const categories = RESOURCE_CATEGORIES.map(c => folders.find(f => f.id === c.id) || {
        id: c.id, type: 'folder' as const, name: c.name, parent_id: null, category: c.id, system: true,
        created_at: '', updated_at: '', created_by: null,
    });
    return {
        folders: [...categories, ...folders.filter(f => !isCategoryId(f.id)).sort(byName)],
        files: list(data.files, toFile).sort(byName),
    };
}

/** One folder's direct contents. `folderId` null lists the root (the two categories). */
export async function listFolder(facilityId: string, folderId: string | null): Promise<FolderListing> {
    if (folderId === null) {
        const tree = await getTree(facilityId);
        return { folder: null, breadcrumb: [], folders: tree.folders.filter(f => f.parent_id === null), files: [] };
    }
    const data = rec(await call(`/folders/${encodeURIComponent(folderId)}`)) || {};
    const folder = toFolder(data.folder);
    if (!folder) throw new ResourcesError('not_found', 'This folder no longer exists.', 404);
    return {
        folder,
        breadcrumb: list(data.breadcrumb, toFolder),
        folders: list(data.folders, toFolder).sort(byName),
        files: list(data.files, toFile).sort(byName),
    };
}

/** `created_by` is set by the server from the signed-in admin. */
export async function createFolder(
    _facilityId: string,
    input: { parent_id: string; name: string; created_by?: ResourceActor | null },
): Promise<ResourceFolder> {
    const folder = toItem(await call('/folders', json('POST', { parent_id: input.parent_id, name: cleanName(input.name) })));
    if (folder.type !== 'folder') throw new ResourcesError('request_failed', 'The server sent back something unexpected. Refresh and try again.');
    return folder;
}

/** Renames a sub-folder or a file. The Forms and Policies categories are fixed. */
export async function renameItem(_facilityId: string, itemId: string, rawName: string): Promise<ResourceItem> {
    if (isCategoryId(itemId)) throw new ResourcesError('locked', 'Forms and Policies can’t be renamed.');
    return toItem(await call(`/items/${encodeURIComponent(itemId)}`, json('PATCH', { name: cleanName(rawName) })));
}

/** Moves a sub-folder or a file into another folder. A folder can't go into itself or its own sub-folders. */
export async function moveItem(_facilityId: string, itemId: string, targetFolderId: string): Promise<ResourceItem> {
    if (isCategoryId(itemId)) throw new ResourcesError('locked', 'Forms and Policies can’t be moved.');
    return toItem(await call(`/items/${encodeURIComponent(itemId)}`, json('PATCH', { parent_id: targetFolderId })));
}

/** Deletes a file, or a sub-folder with everything inside it. Permanent. */
export async function deleteItem(_facilityId: string, itemId: string): Promise<DeleteResult> {
    if (isCategoryId(itemId)) throw new ResourcesError('locked', 'Forms and Policies can’t be deleted.');
    const data = rec(await call(`/items/${encodeURIComponent(itemId)}`, { method: 'DELETE' })) || {};
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    return { deleted_folders: n(data.deleted_folders), deleted_files: n(data.deleted_files) };
}

/**
 * Adds files to a folder, one request per file so a large batch never hits a request-size limit
 * on the way. Files over MAX_FILE_BYTES are skipped and reported in `rejected`; the server renames
 * a name already used in the folder, e.g. "Consent (2).pdf". `added_by` is set by the server.
 */
export async function uploadFiles(
    _facilityId: string,
    folderId: string,
    files: File[],
    _addedBy?: ResourceActor | null,
): Promise<UploadResult> {
    const uploaded: ResourceFile[] = [];
    const rejected: UploadRejection[] = [];
    for (const file of files) {
        if (file.size > MAX_FILE_BYTES) {
            rejected.push({ name: file.name, size: file.size, reason: 'too_large' });
            continue;
        }
        const form = new FormData();
        form.append('files', file, file.name);
        try {
            const data = rec(await call(`/folders/${encodeURIComponent(folderId)}/files`, { method: 'POST', body: form })) || {};
            uploaded.push(...list(data.uploaded, toFile));
            for (const r of Array.isArray(data.rejected) ? data.rejected : []) {
                const rr = rec(r);
                rejected.push({
                    name: str(rr?.name) || file.name,
                    size: typeof rr?.size === 'number' ? rr.size : file.size,
                    reason: rr?.reason === 'too_large' ? 'too_large' : 'storage_failed',
                });
            }
        } catch (err) {
            // A missing folder or lost permission fails the whole batch; anything else fails just this file.
            if (err instanceof ResourcesError && (err.code === 'not_found' || err.code === 'forbidden' || err.status === 401)) throw err;
            rejected.push({ name: file.name, size: file.size, reason: 'storage_failed' });
        }
    }
    return { uploaded, rejected };
}

/** A file's contents, for download or preview. */
export async function getFileBlob(_facilityId: string, fileId: string): Promise<Blob> {
    let res: Response;
    try {
        res = await fetch(`${BASE}/files/${encodeURIComponent(fileId)}/content`, { credentials: 'include', cache: 'no-store' });
    } catch {
        throw new ResourcesError('content_unavailable', 'Couldn’t reach Helix. Check your connection and try again.');
    }
    if (!res.ok) throw await toError(res);
    return res.blob();
}
