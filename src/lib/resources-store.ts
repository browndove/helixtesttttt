/**
 * Resources store: a LOCAL STAND-IN until the backend exists.
 *
 * The Resources page (Forms and Policies documents) has no backend yet, so this module keeps
 * everything in the browser, per facility: folder/file metadata in localStorage and file
 * contents in IndexedDB. Every storage call is guarded and falls back to memory, so the page
 * still works (until reload) in private windows or when storage is full or blocked.
 *
 * Each function is async and shaped like the REST call that should replace it, e.g.
 *   getTree       → GET    /api/proxy/resources/tree
 *   listFolder    → GET    /api/proxy/resources/folders/{id}
 *   createFolder  → POST   /api/proxy/resources/folders
 *   renameItem    → PATCH  /api/proxy/resources/items/{id}        { name }
 *   moveItem      → PATCH  /api/proxy/resources/items/{id}        { parent_id }
 *   deleteItem    → DELETE /api/proxy/resources/items/{id}
 *   uploadFiles   → POST   /api/proxy/resources/folders/{id}/files (multipart)
 *   getFileBlob   → GET    /api/proxy/resources/files/{id}/content
 * Swap the bodies for fetch calls and keep the signatures; the page only talks to these.
 */

export type ResourceCategory = 'forms' | 'policies';

export type ResourceActor = {
    name: string;
    email: string;
    /** Their profile picture, when they have one. Kept on the files they add as `added_by_photo_url`. */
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
    | 'locked'
    | 'content_unavailable';

export class ResourcesError extends Error {
    code: ResourcesErrorCode;
    constructor(code: ResourcesErrorCode, message: string) {
        super(message);
        this.name = 'ResourcesError';
        this.code = code;
    }
}

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_NAME_LENGTH = 120;

export const RESOURCE_CATEGORIES: ReadonlyArray<{ id: ResourceCategory; name: string }> = [
    { id: 'forms', name: 'Forms' },
    { id: 'policies', name: 'Policies' },
];

/* ── Storage (localStorage + IndexedDB, each falling back to memory) ─────────── */

type StoredFolder = Omit<ResourceFolder, 'category' | 'system' | 'type'>;
type StoredFile = Omit<ResourceFile, 'category' | 'type'>;
type Meta = { folders: StoredFolder[]; files: StoredFile[] };

const META_PREFIX = 'helix-resources:v1:';
const DB_NAME = 'helix-resources';
const BLOB_STORE = 'blobs';

const memoryMeta = new Map<string, Meta>();
/** Facilities whose last localStorage write failed: memory is newer than what is stored. */
const unsynced = new Set<string>();
const memoryBlobs = new Map<string, Blob>();

const isCategoryId = (id: string | null): id is ResourceCategory => id === 'forms' || id === 'policies';
const str = (v: unknown) => (typeof v === 'string' ? v : '');

function actorOf(v: unknown): ResourceActor | null {
    if (!v || typeof v !== 'object') return null;
    const r = v as Record<string, unknown>;
    const name = str(r.name).trim();
    const email = str(r.email).trim();
    return name || email ? { name, email } : null;
}

/** A picture address that is safe to load in an <img>: http(s) or a path on this site. */
function photoOf(v: unknown): string | undefined {
    const url = str(v).trim();
    return /^https?:\/\//i.test(url) || (url.startsWith('/') && !url.startsWith('//')) ? url : undefined;
}

/** Keeps only well-formed records whose parents lead back to a category. */
function sanitize(raw: unknown): Meta {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const rows = (v: unknown) => (Array.isArray(v) ? v.filter(x => x && typeof x === 'object') as Record<string, unknown>[] : []);

    const folders: StoredFolder[] = rows(r.folders)
        .filter(f => str(f.id) && str(f.name) && str(f.parent_id) && !isCategoryId(str(f.id)))
        .map(f => ({
            id: str(f.id),
            name: str(f.name),
            parent_id: str(f.parent_id),
            created_at: str(f.created_at),
            updated_at: str(f.updated_at) || str(f.created_at),
            created_by: actorOf(f.created_by),
        }));

    const byId = new Map(folders.map(f => [f.id, f]));
    const rooted = (id: string | null) => {
        const seen = new Set<string>();
        let at = id;
        while (at && !isCategoryId(at)) {
            if (seen.has(at)) return false;
            seen.add(at);
            at = byId.get(at)?.parent_id ?? null;
        }
        return isCategoryId(at);
    };

    const files: StoredFile[] = rows(r.files)
        .filter(f => str(f.id) && str(f.name) && rooted(str(f.parent_id)))
        .map(f => ({
            id: str(f.id),
            name: str(f.name),
            parent_id: str(f.parent_id),
            size: typeof f.size === 'number' && Number.isFinite(f.size) ? Math.max(0, f.size) : 0,
            mime_type: str(f.mime_type),
            created_at: str(f.created_at),
            updated_at: str(f.updated_at) || str(f.created_at),
            added_by: actorOf(f.added_by),
            ...(photoOf(f.added_by_photo_url) ? { added_by_photo_url: photoOf(f.added_by_photo_url) } : {}),
        }));

    return { folders: folders.filter(f => rooted(f.id)), files };
}

function readMeta(facilityId: string): Meta {
    const inMemory = memoryMeta.get(facilityId);
    if (inMemory && unsynced.has(facilityId)) return inMemory;
    try {
        const raw = window.localStorage.getItem(META_PREFIX + facilityId);
        const meta = sanitize(raw ? JSON.parse(raw) : null);
        memoryMeta.set(facilityId, meta);
        return meta;
    } catch {
        return inMemory ?? { folders: [], files: [] };
    }
}

function writeMeta(facilityId: string, meta: Meta): void {
    memoryMeta.set(facilityId, meta);
    try {
        window.localStorage.setItem(META_PREFIX + facilityId, JSON.stringify({ version: 1, ...meta }));
        unsynced.delete(facilityId);
    } catch {
        unsynced.add(facilityId);
    }
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
    if (!dbPromise) {
        const opening = new Promise<IDBDatabase>((resolve, reject) => {
            try {
                const req = window.indexedDB.open(DB_NAME, 1);
                req.onupgradeneeded = () => {
                    if (!req.result.objectStoreNames.contains(BLOB_STORE)) req.result.createObjectStore(BLOB_STORE);
                };
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error ?? new Error('IndexedDB unavailable'));
                req.onblocked = () => reject(new Error('IndexedDB blocked'));
            } catch (err) {
                reject(err);
            }
        });
        // Retry on the next call instead of caching a failure.
        opening.catch(() => { if (dbPromise === opening) dbPromise = null; });
        dbPromise = opening;
    }
    return dbPromise;
}

async function withBlobStore<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
    const db = await openDb();
    return new Promise<T | undefined>((resolve, reject) => {
        const tx = db.transaction(BLOB_STORE, mode);
        const req = run(tx.objectStore(BLOB_STORE));
        tx.oncomplete = () => resolve(req ? req.result : undefined);
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'));
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB write aborted'));
    });
}

const blobKey = (facilityId: string, fileId: string) => `${facilityId}:${fileId}`;

/** Stores contents in IndexedDB, or in memory (lost on reload) when that fails. */
async function putBlob(key: string, blob: Blob): Promise<void> {
    try {
        await withBlobStore('readwrite', s => s.put(blob, key));
    } catch {
        memoryBlobs.set(key, blob);
    }
}

async function readBlob(key: string): Promise<Blob | null> {
    const inMemory = memoryBlobs.get(key);
    if (inMemory) return inMemory;
    try {
        const found = await withBlobStore<unknown>('readonly', s => s.get(key));
        return found instanceof Blob ? found : null;
    } catch {
        return null;
    }
}

async function removeBlobs(keys: string[]): Promise<void> {
    keys.forEach(k => memoryBlobs.delete(k));
    if (!keys.length) return;
    try {
        await withBlobStore('readwrite', s => { keys.forEach(k => s.delete(k)); });
    } catch {
        /* nothing stored, or storage is unavailable */
    }
}

/* ── Helpers ─────────────────────────────────────────────────────────────────── */

function newId(prefix: 'fld' | 'fil'): string {
    let rand = '';
    try {
        rand = window.crypto.randomUUID();
    } catch {
        rand = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    }
    return `${prefix}_${rand}`;
}

function categoryFolder(id: ResourceCategory): ResourceFolder {
    return {
        id,
        type: 'folder',
        name: RESOURCE_CATEGORIES.find(c => c.id === id)!.name,
        parent_id: null,
        category: id,
        system: true,
        created_at: '',
        updated_at: '',
        created_by: null,
    };
}

function categoryOf(meta: Meta, parentId: string): ResourceCategory {
    let at: string | null = parentId;
    for (let i = 0; at && !isCategoryId(at) && i <= meta.folders.length; i++) {
        const id: string = at;
        at = meta.folders.find(f => f.id === id)?.parent_id ?? null;
    }
    return isCategoryId(at) ? at : 'forms';
}

const outFolder = (meta: Meta, f: StoredFolder): ResourceFolder => ({ ...f, type: 'folder', system: false, category: categoryOf(meta, f.parent_id!) });
const outFile = (meta: Meta, f: StoredFile): ResourceFile => ({ ...f, type: 'file', category: categoryOf(meta, f.parent_id) });

const folderExists = (meta: Meta, id: string) => isCategoryId(id) || meta.folders.some(f => f.id === id);
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

function cleanName(raw: string): string {
    const name = raw.replace(/\s+/g, ' ').trim();
    if (!name) throw new ResourcesError('invalid_name', 'Enter a name.');
    if (name.length > MAX_NAME_LENGTH) throw new ResourcesError('invalid_name', `Names can be up to ${MAX_NAME_LENGTH} characters.`);
    if (/[\\/]/.test(name)) throw new ResourcesError('invalid_name', 'Names can’t contain / or \\.');
    return name;
}

/** Ids of a folder and every folder below it. */
function subtreeIds(meta: Meta, folderId: string): Set<string> {
    const ids = new Set([folderId]);
    let grew = true;
    while (grew) {
        grew = false;
        for (const f of meta.folders) {
            if (f.parent_id && ids.has(f.parent_id) && !ids.has(f.id)) {
                ids.add(f.id);
                grew = true;
            }
        }
    }
    return ids;
}

/** "Consent.pdf" → "Consent (2).pdf" when the name is already used in the folder. */
function freeFileName(name: string, taken: string[]): string {
    if (!taken.some(t => sameName(t, name))) return name;
    const dot = name.lastIndexOf('.');
    const base = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    for (let n = 2; ; n++) {
        const candidate = `${base} (${n})${ext}`;
        if (!taken.some(t => sameName(t, candidate))) return candidate;
    }
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

/* ── API ─────────────────────────────────────────────────────────────────────── */

/** Everything a facility has stored: the two categories, all sub-folders and all files. */
export async function getTree(facilityId: string): Promise<ResourceTree> {
    const meta = readMeta(facilityId);
    return {
        folders: [...RESOURCE_CATEGORIES.map(c => categoryFolder(c.id)), ...meta.folders.map(f => outFolder(meta, f)).sort(byName)],
        files: meta.files.map(f => outFile(meta, f)).sort(byName),
    };
}

/** One folder's direct contents. `folderId` null lists the root (the two categories). */
export async function listFolder(facilityId: string, folderId: string | null): Promise<FolderListing> {
    const tree = await getTree(facilityId);
    if (folderId === null) {
        return { folder: null, breadcrumb: [], folders: tree.folders.filter(f => f.parent_id === null), files: [] };
    }
    const byId = new Map(tree.folders.map(f => [f.id, f]));
    const folder = byId.get(folderId);
    if (!folder) throw new ResourcesError('not_found', 'This folder no longer exists.');
    const breadcrumb: ResourceFolder[] = [];
    for (let at: ResourceFolder | undefined = folder; at; at = at.parent_id ? byId.get(at.parent_id) : undefined) breadcrumb.unshift(at);
    return {
        folder,
        breadcrumb,
        folders: tree.folders.filter(f => f.parent_id === folderId),
        files: tree.files.filter(f => f.parent_id === folderId),
    };
}

export async function createFolder(
    facilityId: string,
    input: { parent_id: string; name: string; created_by?: ResourceActor | null },
): Promise<ResourceFolder> {
    const meta = readMeta(facilityId);
    const name = cleanName(input.name);
    if (!folderExists(meta, input.parent_id)) throw new ResourcesError('not_found', 'The folder you’re adding to no longer exists.');
    if (meta.folders.some(f => f.parent_id === input.parent_id && sameName(f.name, name))) {
        throw new ResourcesError('name_taken', `There’s already a folder called “${name}” here.`);
    }
    const now = new Date().toISOString();
    const folder: StoredFolder = { id: newId('fld'), name, parent_id: input.parent_id, created_at: now, updated_at: now, created_by: input.created_by ?? null };
    const next = { ...meta, folders: [...meta.folders, folder] };
    writeMeta(facilityId, next);
    return outFolder(next, folder);
}

/** Renames a sub-folder or a file. The Forms and Policies categories are fixed. */
export async function renameItem(facilityId: string, itemId: string, rawName: string): Promise<ResourceItem> {
    const meta = readMeta(facilityId);
    if (isCategoryId(itemId)) throw new ResourcesError('locked', 'Forms and Policies can’t be renamed.');
    const name = cleanName(rawName);
    const now = new Date().toISOString();

    const folder = meta.folders.find(f => f.id === itemId);
    if (folder) {
        if (meta.folders.some(f => f.id !== itemId && f.parent_id === folder.parent_id && sameName(f.name, name))) {
            throw new ResourcesError('name_taken', `There’s already a folder called “${name}” here.`);
        }
        const updated = { ...folder, name, updated_at: now };
        const next = { ...meta, folders: meta.folders.map(f => (f.id === itemId ? updated : f)) };
        writeMeta(facilityId, next);
        return outFolder(next, updated);
    }

    const file = meta.files.find(f => f.id === itemId);
    if (!file) throw new ResourcesError('not_found', 'This item no longer exists.');
    if (meta.files.some(f => f.id !== itemId && f.parent_id === file.parent_id && sameName(f.name, name))) {
        throw new ResourcesError('name_taken', `There’s already a file called “${name}” here.`);
    }
    const updated = { ...file, name, updated_at: now };
    const next = { ...meta, files: meta.files.map(f => (f.id === itemId ? updated : f)) };
    writeMeta(facilityId, next);
    return outFile(next, updated);
}

/** Moves a sub-folder or a file into another folder. A folder can't go into itself or its own sub-folders. */
export async function moveItem(facilityId: string, itemId: string, targetFolderId: string): Promise<ResourceItem> {
    const meta = readMeta(facilityId);
    if (isCategoryId(itemId)) throw new ResourcesError('locked', 'Forms and Policies can’t be moved.');
    if (!folderExists(meta, targetFolderId)) throw new ResourcesError('not_found', 'The destination folder no longer exists.');
    const now = new Date().toISOString();

    const folder = meta.folders.find(f => f.id === itemId);
    if (folder) {
        if (subtreeIds(meta, itemId).has(targetFolderId)) {
            throw new ResourcesError('invalid_move', 'A folder can’t be moved into itself or one of its own sub-folders.');
        }
        if (folder.parent_id === targetFolderId) return outFolder(meta, folder);
        if (meta.folders.some(f => f.parent_id === targetFolderId && sameName(f.name, folder.name))) {
            throw new ResourcesError('name_taken', `The destination already has a folder called “${folder.name}”.`);
        }
        const updated = { ...folder, parent_id: targetFolderId, updated_at: now };
        const next = { ...meta, folders: meta.folders.map(f => (f.id === itemId ? updated : f)) };
        writeMeta(facilityId, next);
        return outFolder(next, updated);
    }

    const file = meta.files.find(f => f.id === itemId);
    if (!file) throw new ResourcesError('not_found', 'This item no longer exists.');
    if (file.parent_id === targetFolderId) return outFile(meta, file);
    if (meta.files.some(f => f.parent_id === targetFolderId && sameName(f.name, file.name))) {
        throw new ResourcesError('name_taken', `The destination already has a file called “${file.name}”.`);
    }
    const updated = { ...file, parent_id: targetFolderId, updated_at: now };
    const next = { ...meta, files: meta.files.map(f => (f.id === itemId ? updated : f)) };
    writeMeta(facilityId, next);
    return outFile(next, updated);
}

/** Deletes a file, or a sub-folder with everything inside it. */
export async function deleteItem(facilityId: string, itemId: string): Promise<DeleteResult> {
    const meta = readMeta(facilityId);
    if (isCategoryId(itemId)) throw new ResourcesError('locked', 'Forms and Policies can’t be deleted.');

    if (meta.folders.some(f => f.id === itemId)) {
        const gone = subtreeIds(meta, itemId);
        const goneFiles = meta.files.filter(f => gone.has(f.parent_id));
        writeMeta(facilityId, {
            folders: meta.folders.filter(f => !gone.has(f.id)),
            files: meta.files.filter(f => !gone.has(f.parent_id)),
        });
        await removeBlobs(goneFiles.map(f => blobKey(facilityId, f.id)));
        return { deleted_folders: gone.size, deleted_files: goneFiles.length };
    }

    if (!meta.files.some(f => f.id === itemId)) throw new ResourcesError('not_found', 'This item no longer exists.');
    writeMeta(facilityId, { ...meta, files: meta.files.filter(f => f.id !== itemId) });
    await removeBlobs([blobKey(facilityId, itemId)]);
    return { deleted_folders: 0, deleted_files: 1 };
}

/**
 * Adds files to a folder. Files over MAX_FILE_BYTES are skipped and reported in `rejected`;
 * a name already used in the folder gets a number, e.g. "Consent (2).pdf".
 */
export async function uploadFiles(
    facilityId: string,
    folderId: string,
    files: File[],
    addedBy?: ResourceActor | null,
): Promise<UploadResult> {
    const before = readMeta(facilityId);
    if (!folderExists(before, folderId)) throw new ResourcesError('not_found', 'The folder you’re uploading to no longer exists.');

    const taken = before.files.filter(f => f.parent_id === folderId).map(f => f.name);
    const uploaded: StoredFile[] = [];
    const rejected: UploadRejection[] = [];
    const by = actorOf(addedBy);
    const photo = photoOf(addedBy?.photo_url);
    for (const file of files) {
        if (file.size > MAX_FILE_BYTES) {
            rejected.push({ name: file.name, size: file.size, reason: 'too_large' });
            continue;
        }
        const now = new Date().toISOString();
        const record: StoredFile = {
            id: newId('fil'),
            name: freeFileName(file.name.replace(/[\\/]/g, '-').trim() || 'Untitled', taken),
            parent_id: folderId,
            size: file.size,
            mime_type: file.type || '',
            created_at: now,
            updated_at: now,
            added_by: by,
            ...(photo ? { added_by_photo_url: photo } : {}),
        };
        await putBlob(blobKey(facilityId, record.id), file);
        taken.push(record.name);
        uploaded.push(record);
    }

    // Re-read so a change made while contents were being stored isn't overwritten.
    const latest = readMeta(facilityId);
    const meta = { ...latest, files: [...latest.files, ...uploaded] };
    if (uploaded.length) writeMeta(facilityId, meta);
    return { uploaded: uploaded.map(f => outFile(meta, f)), rejected };
}

/** A file's contents, for download or preview. */
export async function getFileBlob(facilityId: string, fileId: string): Promise<Blob> {
    const meta = readMeta(facilityId);
    if (!meta.files.some(f => f.id === fileId)) throw new ResourcesError('not_found', 'This file no longer exists.');
    const blob = await readBlob(blobKey(facilityId, fileId));
    if (!blob) {
        throw new ResourcesError('content_unavailable', 'This file’s contents aren’t stored in this browser, so it can’t be opened here.');
    }
    return blob;
}
