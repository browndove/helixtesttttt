'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent } from 'react';
import { MacVibrancyToast, MacVibrancyToastPortal, macToastLeading } from '@/components/MacVibrancyToast';
import { API_ENDPOINTS } from '@/lib/config';
import { resolveClientFacilityId } from '@/lib/facility-client';
import { readCachedSidebarUser } from '@/lib/facilityDisplayCache';
import {
    MAX_FILE_BYTES,
    createFolder,
    deleteItem,
    getFileBlob,
    getTree,
    moveItem,
    renameItem,
    uploadFiles,
    type ResourceActor,
    type ResourceFile,
    type ResourceFolder,
    type ResourceItem,
    type ResourceTree,
} from '@/lib/resources-store';
import {
    ChipSelect,
    ConfirmDeleteDialog,
    Dialog,
    Empty,
    FileCard,
    FolderTile,
    Icon,
    KebabMenu,
    LoadingSkeleton,
    MoveDialog,
    NameDialog,
    NewFolderTile,
    SectionHeading,
    buildIndex,
    fileKind,
    fileKindLabel,
    formatSize,
    pathText,
    pathTo,
    plural,
    previewMode,
    type ChipOption,
    type MenuItem,
} from './resources-ui';
import './resources.css';

/**
 * Resources: a facility's documents, under two fixed categories (Forms and Policies) with
 * sub-folders to any depth. Data goes through `@/lib/resources-store` (the Resources API); the
 * facility comes from the session.
 */

type Toast = { message: string; variant: 'success' | 'error' | 'info'; details?: string[] };

type DialogState =
    | { kind: 'new-folder'; parentId: string }
    | { kind: 'rename'; item: ResourceItem }
    | { kind: 'move'; item: ResourceItem }
    | { kind: 'delete'; item: ResourceItem }
    | { kind: 'preview'; file: ResourceFile; mode: 'image' | 'pdf'; url: string }
    | { kind: 'preview'; file: ResourceFile; mode: 'text'; text: string };

type SortMode = 'name' | 'newest' | 'oldest' | 'size';
type TypeFilter = 'all' | 'pdf' | 'doc' | 'sheet' | 'image' | 'other';
type DateFilter = 'any' | 'today' | '7d' | '30d';

const TYPE_OPTIONS: ReadonlyArray<ChipOption<TypeFilter>> = [
    { value: 'all', label: 'All' },
    { value: 'pdf', label: 'PDF' },
    { value: 'doc', label: 'Word' },
    { value: 'sheet', label: 'Excel' },
    { value: 'image', label: 'Image' },
    { value: 'other', label: 'Other' },
];
const DATE_OPTIONS: ReadonlyArray<ChipOption<DateFilter>> = [
    { value: 'any', label: 'Any' },
    { value: 'today', label: 'Today' },
    { value: '7d', label: '7 days' },
    { value: '30d', label: '30 days' },
];
const SORT_OPTIONS: ReadonlyArray<ChipOption<SortMode>> = [
    { value: 'name', label: 'Name' },
    { value: 'newest', label: 'Newest' },
    { value: 'oldest', label: 'Oldest' },
    { value: 'size', label: 'Size' },
];

const MAX_FILE_MB = Math.round(MAX_FILE_BYTES / (1024 * 1024));
const PREVIEW_TEXT_BYTES = 512 * 1024;
const EMPTY_TREE: ResourceTree = { folders: [], files: [] };

const errorText = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback);

/* The open folder lives in the URL hash (#<folder id>) so links, reloads and Back keep it. */
const subscribeHash = (onChange: () => void) => {
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
};
const readHash = () => decodeURIComponent(window.location.hash.slice(1));

const PHOTO_FIELDS = ['profile_photo_url', 'avatar_url', 'profile_url', 'photo_url'] as const;

/**
 * The signed-in admin. Name and email come from the sidebar's cache straight away when it has
 * them; auth/me then adds the profile picture (the cache doesn't hold one), or supplies everything.
 */
async function loadActor(onActor: (actor: ResourceActor) => void): Promise<void> {
    await Promise.resolve();
    const cached = readCachedSidebarUser();
    if (cached && (cached.name || cached.email)) onActor({ name: cached.name, email: cached.email });
    try {
        const res = await fetch(API_ENDPOINTS.AUTH_ME, { credentials: 'include' });
        if (!res.ok) return;
        const data = await res.json();
        const user = (data?.user && typeof data.user === 'object' ? data.user : data) as Record<string, unknown> | null;
        if (!user || typeof user !== 'object') return;
        const full = `${String(user.first_name || '').trim()} ${String(user.last_name || '').trim()}`.trim();
        const name = cached?.name || String(user.name || full || '').trim();
        const email = cached?.email || String(user.email || '').trim();
        const photo = PHOTO_FIELDS.map(k => user[k]).find((v): v is string => typeof v === 'string' && !!v.trim())?.trim();
        if (name || email) onActor({ name, email, ...(photo ? { photo_url: photo } : {}) });
    } catch {
        /* keep what the cache gave us */
    }
}

function sortFiles(files: ResourceFile[], mode: SortMode): ResourceFile[] {
    return [...files].sort((a, b) => {
        const byName = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
        if (mode === 'size') return b.size - a.size || byName;
        if (mode === 'newest') return b.created_at.localeCompare(a.created_at) || byName;
        if (mode === 'oldest') return a.created_at.localeCompare(b.created_at) || byName;
        return byName;
    });
}

function filterFiles(files: ResourceFile[], type: TypeFilter, date: DateFilter, now: number): ResourceFile[] {
    let since = 0;
    if (date === 'today') {
        const midnight = new Date(now);
        midnight.setHours(0, 0, 0, 0);
        since = midnight.getTime();
    } else if (date !== 'any') {
        since = now - (date === '7d' ? 7 : 30) * 86_400_000;
    }
    return files.filter(f => {
        if (type !== 'all') {
            const kind = fileKind(f);
            if (type === 'other' ? ['pdf', 'doc', 'sheet', 'image'].includes(kind) : kind !== type) return false;
        }
        if (since) {
            const at = new Date(f.created_at).getTime();
            if (Number.isNaN(at) || at < since) return false;
        }
        return true;
    });
}

/* ⌘ on Apple devices, Ctrl elsewhere. Read on the client only, so the first render matches the server's. */
const noSubscribe = () => () => {};
const readIsApple = () => /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);

export default function ResourcesWorkspace({ fontClass = '' }: { fontClass?: string }) {
    const [facilityId, setFacilityId] = useState<string | null>(null);
    const [actor, setActor] = useState<ResourceActor | null>(null);
    const [tree, setTree] = useState<ResourceTree | null>(null);
    const [loadFailed, setLoadFailed] = useState(false);

    const [search, setSearch] = useState('');
    const [searchAll, setSearchAll] = useState(false);
    const [sort, setSort] = useState<SortMode>('name');
    const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
    const [dateFilter, setDateFilter] = useState<DateFilter>('any');
    /* The moment "2 days ago" and the date filter are measured from; refreshed on every load. */
    const [now, setNow] = useState(() => Date.now());
    const searchInput = useRef<HTMLInputElement>(null);
    const isApple = useSyncExternalStore(noSubscribe, readIsApple, () => false);
    const [dialog, setDialog] = useState<DialogState | null>(null);
    const [uploading, setUploading] = useState(false);
    const [dragging, setDragging] = useState(false);
    const dragDepth = useRef(0);
    const fileInput = useRef<HTMLInputElement>(null);

    const [toast, setToast] = useState<Toast | null>(null);
    const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const notify = useCallback((message: string, variant: Toast['variant'] = 'info', details?: string[]) => {
        if (toastTimer.current) clearTimeout(toastTimer.current);
        setToast({ message, variant, details });
        toastTimer.current = setTimeout(() => setToast(null), details?.length ? 9000 : 4000);
    }, []);
    useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);

    /* ── Load ── */
    const load = useCallback(async (fid: string) => {
        try {
            setTree(await getTree(fid));
            setNow(Date.now());
            setLoadFailed(false);
        } catch {
            setLoadFailed(true);
        }
    }, []);

    useEffect(() => {
        let alive = true;
        void (async () => {
            let fid: string | undefined;
            try {
                fid = await resolveClientFacilityId();
            } catch {
                /* the proxy resolves the facility from the session anyway */
            }
            if (!alive) return;
            const id = fid || 'default';
            setFacilityId(id);
            await load(id);
        })();
        void loadActor(a => { if (alive) setActor(a); });
        return () => { alive = false; };
    }, [load]);

    const reload = useCallback(async () => { if (facilityId) await load(facilityId); }, [facilityId, load]);

    /* ── Where we are ── */
    const hash = useSyncExternalStore(subscribeHash, readHash, () => '');
    const index = useMemo(() => buildIndex(tree ?? EMPTY_TREE), [tree]);
    const current: ResourceFolder | null = (hash && index.folderById.get(hash)) || null;
    const currentId = current?.id ?? null;
    const crumbs = useMemo(() => pathTo(index, currentId), [index, currentId]);

    const go = useCallback((id: string | null) => {
        const url = id ? `#${encodeURIComponent(id)}` : `${window.location.pathname}${window.location.search}`;
        if (readHash() !== (id ?? '')) window.history.pushState(null, '', url);
        window.dispatchEvent(new HashChangeEvent('hashchange'));
        setSearch('');
        setSearchAll(false);
    }, []);

    /* ── What's shown ── */
    const query = search.trim().toLowerCase();
    const everywhere = !current || searchAll;
    const view = useMemo(() => {
        const t = tree ?? EMPTY_TREE;
        const matches = (name: string) => name.toLowerCase().includes(query);
        if (query) {
            return everywhere
                ? { folders: t.folders.filter(f => matches(f.name)), files: t.files.filter(f => matches(f.name)) }
                : {
                    folders: (index.childFolders.get(currentId) ?? []).filter(f => matches(f.name)),
                    files: (currentId ? index.childFiles.get(currentId) ?? [] : []).filter(f => matches(f.name)),
                };
        }
        return {
            folders: index.childFolders.get(currentId) ?? [],
            files: currentId ? index.childFiles.get(currentId) ?? [] : [],
        };
    }, [tree, index, currentId, query, everywhere]);
    const filtering = typeFilter !== 'all' || dateFilter !== 'any';
    const files = useMemo(
        () => sortFiles(filterFiles(view.files, typeFilter, dateFilter, now), sort),
        [view.files, typeFilter, dateFilter, now, sort],
    );
    const recent = useMemo(
        () => sortFiles(filterFiles(tree?.files ?? [], typeFilter, dateFilter, now), 'newest').slice(0, 8),
        [tree, typeFilter, dateFilter, now],
    );
    const clearFilters = () => { setTypeFilter('all'); setDateFilter('any'); };

    /* ⌘F / Ctrl+F goes to the page's own search. */
    const dialogOpen = dialog !== null;
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key.toLowerCase() !== 'f' || e.altKey || e.shiftKey || dialogOpen) return;
            if (isApple ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) return;
            const el = searchInput.current;
            if (!el) return;
            e.preventDefault();
            el.focus();
            el.select();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [isApple, dialogOpen]);

    /* ── Files: upload, download, preview ── */
    const upload = useCallback(async (picked: File[], folder: ResourceFolder | null) => {
        if (!picked.length || !facilityId) return;
        if (!folder) {
            notify('Open Forms or Policies first, then add files there.', 'info');
            return;
        }
        setUploading(true);
        try {
            const { uploaded, rejected } = await uploadFiles(facilityId, folder.id, picked, actor);
            await reload();
            const tooBig = rejected.filter(r => r.reason === 'too_large');
            const failed = rejected.filter(r => r.reason !== 'too_large');
            if (rejected.length) {
                const headline = tooBig.length
                    ? `${tooBig.length === 1 ? '1 file is' : `${tooBig.length} files are`} over the ${MAX_FILE_MB} MB limit and ${tooBig.length === 1 ? 'wasn’t' : 'weren’t'} uploaded.`
                    : `${plural(failed.length, 'file')} couldn’t be uploaded.`;
                notify(
                    uploaded.length ? `${headline} ${plural(uploaded.length, 'file')} uploaded.` : headline,
                    'error',
                    rejected.map(r => `${r.name} (${formatSize(r.size)})${r.reason === 'too_large' ? '' : ': couldn’t be stored'}`),
                );
            } else if (uploaded.length) {
                notify(uploaded.length === 1 ? `“${uploaded[0].name}” added to ${folder.name}.` : `${uploaded.length} files added to ${folder.name}.`, 'success');
            }
        } catch (err) {
            notify(errorText(err, 'Couldn’t upload the files.'), 'error');
            await reload();
        } finally {
            setUploading(false);
        }
    }, [facilityId, actor, reload, notify]);

    const download = useCallback(async (file: ResourceFile) => {
        if (!facilityId) return;
        try {
            const blob = await getFileBlob(facilityId, file.id);
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = file.name;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 10_000);
        } catch (err) {
            notify(errorText(err, `Couldn’t download “${file.name}”.`), 'error');
        }
    }, [facilityId, notify]);

    const preview = useCallback(async (file: ResourceFile) => {
        const mode = previewMode(file);
        if (!mode) return download(file);
        if (!facilityId) return;
        try {
            const blob = await getFileBlob(facilityId, file.id);
            if (mode === 'text') {
                const text = await blob.slice(0, PREVIEW_TEXT_BYTES).text();
                setDialog({ kind: 'preview', file, mode, text: blob.size > PREVIEW_TEXT_BYTES ? `${text}\n\n… Download the file to see the rest.` : text });
                return;
            }
            // Force the PDF type for the framed preview so a mislabelled file is never run as a web page.
            const shown = mode === 'pdf' ? new Blob([blob], { type: 'application/pdf' }) : blob;
            setDialog({ kind: 'preview', file, mode, url: URL.createObjectURL(shown) });
        } catch (err) {
            notify(errorText(err, `Couldn’t open “${file.name}”.`), 'error');
        }
    }, [facilityId, download, notify]);

    const closeDialog = useCallback(() => {
        setDialog(prev => {
            if (prev?.kind === 'preview' && prev.mode !== 'text') URL.revokeObjectURL(prev.url);
            return null;
        });
    }, []);

    /* ── Drag and drop ── */
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
    const onDragEnter = (e: DragEvent) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        dragDepth.current += 1;
        setDragging(true);
    };
    const onDragOver = (e: DragEvent) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = current ? 'copy' : 'none';
    };
    const onDragLeave = (e: DragEvent) => {
        if (!hasFiles(e)) return;
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragging(false);
    };
    const onDrop = (e: DragEvent) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        dragDepth.current = 0;
        setDragging(false);
        // Dropped folders come through as entries without contents; only take real files.
        const items = Array.from(e.dataTransfer.items ?? []);
        const dirs = items.filter(i => i.kind === 'file' && i.webkitGetAsEntry?.()?.isDirectory).length;
        const dropped = dirs
            ? items.filter(i => i.kind === 'file' && !i.webkitGetAsEntry?.()?.isDirectory).map(i => i.getAsFile()).filter((f): f is File => !!f)
            : Array.from(e.dataTransfer.files);
        if (dirs && !dropped.length) {
            notify('Folders can’t be dropped here. Create the folder, then add its files.', 'info');
            return;
        }
        void upload(dropped, current);
    };

    /* ── Menus ── */
    const folderMenu = (folder: ResourceFolder): MenuItem[] => [
        { icon: 'edit', label: 'Rename', onSelect: () => setDialog({ kind: 'rename', item: folder }) },
        { icon: 'drive_file_move', label: 'Move to…', onSelect: () => setDialog({ kind: 'move', item: folder }) },
        { icon: 'delete', label: 'Delete', danger: true, sepBefore: true, onSelect: () => setDialog({ kind: 'delete', item: folder }) },
    ];
    const fileMenu = (file: ResourceFile): MenuItem[] => [
        ...(previewMode(file) ? [{ icon: 'visibility', label: 'Preview', onSelect: () => void preview(file) }] : []),
        { icon: 'download', label: 'Download', onSelect: () => void download(file) },
        { icon: 'edit', label: 'Rename', onSelect: () => setDialog({ kind: 'rename', item: file }) },
        { icon: 'drive_file_move', label: 'Move to…', onSelect: () => setDialog({ kind: 'move', item: file }) },
        { icon: 'delete', label: 'Delete', danger: true, sepBefore: true, onSelect: () => setDialog({ kind: 'delete', item: file }) },
    ];

    /* ── Dialog actions (resolve to an error message, or null when done) ── */
    const submitNewFolder = async (parentId: string, name: string) => {
        if (!facilityId) return 'Still loading. Try again in a moment.';
        try {
            const folder = await createFolder(facilityId, { parent_id: parentId, name, created_by: actor });
            await reload();
            setDialog(null);
            notify(`Folder “${folder.name}” created.`, 'success');
            return null;
        } catch (err) {
            return errorText(err, 'Couldn’t create the folder.');
        }
    };
    const submitRename = async (item: ResourceItem, name: string) => {
        if (!facilityId) return 'Still loading. Try again in a moment.';
        try {
            const renamed = await renameItem(facilityId, item.id, name);
            await reload();
            setDialog(null);
            notify(`Renamed to “${renamed.name}”.`, 'success');
            return null;
        } catch (err) {
            return errorText(err, 'Couldn’t rename this.');
        }
    };
    const submitMove = async (item: ResourceItem, targetId: string) => {
        if (!facilityId) return 'Still loading. Try again in a moment.';
        try {
            await moveItem(facilityId, item.id, targetId);
            await reload();
            setDialog(null);
            notify(`“${item.name}” moved to ${pathText(index, targetId)}.`, 'success');
            return null;
        } catch (err) {
            return errorText(err, 'Couldn’t move this.');
        }
    };
    const confirmDelete = async (item: ResourceItem) => {
        if (!facilityId) return;
        try {
            // Leave the folder first if we're inside what is being deleted.
            if (item.type === 'folder' && crumbs.some(f => f.id === item.id)) go(item.parent_id);
            await deleteItem(facilityId, item.id);
            notify(`“${item.name}” deleted.`, 'success');
        } catch (err) {
            notify(errorText(err, `Couldn’t delete “${item.name}”.`), 'error');
        }
        await reload();
        setDialog(null);
    };

    /* ── Render ── */
    const loading = tree === null && !loadFailed;
    const canAdd = !!current && !loading;
    const newFolder = () => { if (current) setDialog({ kind: 'new-folder', parentId: current.id }); };
    const pickFiles = () => fileInput.current?.click();

    const uploadButton = (
        <button type="button" className="rs-btn rs-btn--primary" aria-label={uploading ? 'Uploading' : 'Upload files'} onClick={pickFiles} disabled={uploading}>
            <Icon name="upload" size={16} />
            <span className="rs-act-label">{uploading ? 'Uploading…' : 'Upload files'}</span>
        </button>
    );

    const folderCards = (list: ResourceFolder[], withLocation: boolean) => list.map(f => (
        <FolderTile
            key={f.id}
            folder={f}
            items={(index.childFolders.get(f.id)?.length ?? 0) + (index.childFiles.get(f.id)?.length ?? 0)}
            people={index.people.get(f.id) ?? []}
            onOpen={() => go(f.id)}
            location={withLocation && f.parent_id ? pathText(index, f.parent_id) : undefined}
            menu={f.system ? undefined : <KebabMenu label={`Actions for ${f.name}`} items={folderMenu(f)} />}
        />
    ));

    const fileCards = (list: ResourceFile[], withLocation: boolean) => (
        <div className="rs-grid">
            {list.map(file => (
                <FileCard
                    key={file.id}
                    file={file}
                    facilityId={facilityId}
                    now={now}
                    location={withLocation ? pathText(index, file.parent_id) : undefined}
                    onOpen={() => void preview(file)}
                    onOpenLocation={() => go(file.parent_id)}
                    menu={<KebabMenu label={`Actions for ${file.name}`} items={fileMenu(file)} />}
                />
            ))}
        </div>
    );

    const noMatch = (
        <Empty
            icon="filter_alt_off"
            title="No files match these filters"
            text="Try a different type or date."
            action={<button type="button" className="rs-btn" onClick={clearFilters}>Clear filters</button>}
        />
    );

    const body = () => {
        if (loading) return <LoadingSkeleton />;
        if (loadFailed) {
            return <Empty icon="cloud_off" title="Resources couldn’t be loaded" text="Check your connection and try again." action={<button type="button" className="rs-btn" onClick={() => void reload()}>Try again</button>} />;
        }

        if (query) {
            const nothing = !view.folders.length && !view.files.length;
            return (
                <>
                    {nothing && (
                        <Empty
                            icon="search_off"
                            title={`Nothing matches “${search.trim()}”`}
                            text={everywhere ? 'Check the spelling or try a shorter search.' : `Nothing in ${current?.name} has that in its name.`}
                            action={!everywhere ? <button type="button" className="rs-btn" onClick={() => setSearchAll(true)}>Search all resources</button> : undefined}
                        />
                    )}
                    {view.folders.length > 0 && (
                        <section>
                            <SectionHeading title="Folders" count={view.folders.length} />
                            <div className="rs-grid">{folderCards(view.folders, everywhere)}</div>
                        </section>
                    )}
                    {view.files.length > 0 && (
                        <section>
                            <SectionHeading title="Files" count={files.length} />
                            {files.length ? fileCards(files, everywhere) : noMatch}
                        </section>
                    )}
                </>
            );
        }

        if (!current) {
            return (
                <>
                    <section>
                        <SectionHeading title="Folders" count={view.folders.length} />
                        <div className="rs-grid">{folderCards(view.folders, false)}</div>
                    </section>
                    <section>
                        <SectionHeading title="Recent files" count={recent.length} />
                        {recent.length ? fileCards(recent, true) : filtering && tree?.files.length ? noMatch : (
                            <Empty icon="description" title="No files yet" text="Open Forms or Policies to add your facility’s documents. The newest files will show here." />
                        )}
                    </section>
                </>
            );
        }

        return (
            <>
                <section>
                    <SectionHeading title="Folders" count={view.folders.length} />
                    <div className="rs-grid">
                        {folderCards(view.folders, false)}
                        <NewFolderTile onClick={newFolder} />
                    </div>
                </section>
                <section className={`rs-files${dragging ? ' is-drop' : ''}`}>
                    <SectionHeading title="Files" count={files.length}>
                        <span className="rs-hint">Up to {MAX_FILE_MB} MB each</span>
                    </SectionHeading>
                    {files.length ? fileCards(files, false) : view.files.length ? noMatch : (
                        <Empty
                            icon="upload_file"
                            title={view.folders.length ? 'No files in this folder' : 'This folder is empty'}
                            text={`Drag files here or use Upload files. PDFs, documents, spreadsheets and images, up to ${MAX_FILE_MB} MB each.`}
                            action={uploadButton}
                        />
                    )}
                    {dragging && (
                        <div className="rs-dropnote" role="status">
                            <span><Icon name="upload" size={18} />Drop to add to {current.name}</span>
                        </div>
                    )}
                </section>
            </>
        );
    };

    const trail = crumbs.slice(0, -1);
    const parent = trail.length ? trail[trail.length - 1] : null;

    return (
        <>
            {toast && (
                <MacVibrancyToastPortal>
                    <MacVibrancyToast
                        message={toast.message}
                        variant={toast.variant}
                        leading={macToastLeading(toast.variant)}
                        details={toast.details}
                        wide={!!toast.details?.length}
                        opaque
                        onDismiss={() => setToast(null)}
                    />
                </MacVibrancyToastPortal>
            )}

            <div className={`app-main rs-app ${fontClass}`}>
                <header className="rs-topbar">
                    <div className="rs-search">
                        <Icon name="search" size={19} className="rs-search__icon" />
                        <input
                            ref={searchInput}
                            type="search"
                            aria-label={current ? `Search ${current.name}` : 'Search all resources'}
                            placeholder={current ? `Search ${current.name}...` : 'Search...'}
                            value={search}
                            onChange={e => setSearch(e.target.value)}
                            onKeyDown={e => { if (e.key === 'Escape' && search) { e.preventDefault(); setSearch(''); } }}
                        />
                        <span className="rs-search__keys" aria-hidden>
                            <kbd>{isApple ? '⌘' : 'Ctrl'}</kbd><kbd>F</kbd>
                        </span>
                    </div>
                    {canAdd && (
                        <div className="rs-topbar__actions">
                            <button type="button" className="rs-btn" aria-label="New folder" title="New folder" onClick={newFolder}>
                                <Icon name="create_new_folder" size={16} />
                                <span className="rs-act-label">New folder</span>
                            </button>
                            {uploadButton}
                        </div>
                    )}
                </header>

                <main className="rs-main" onDragEnter={onDragEnter} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
                    <div className="rs-head">
                        <div className="rs-head__title">
                            {current && (
                                <nav className="rs-crumbs" aria-label="Breadcrumb">
                                    <ol>
                                        <li><button type="button" className="rs-crumb" onClick={() => go(null)}>Resources</button></li>
                                        {trail.map(f => (
                                            <li key={f.id}>
                                                <Icon name="chevron_right" size={15} className="rs-crumbs__sep" />
                                                <button type="button" className="rs-crumb" onClick={() => go(f.id)}>{f.name}</button>
                                            </li>
                                        ))}
                                    </ol>
                                </nav>
                            )}
                            <div className="rs-head__row">
                                {current && (
                                    <button
                                        type="button"
                                        className="rs-back"
                                        aria-label={`Back to ${parent ? parent.name : 'Resources'}`}
                                        title={`Back to ${parent ? parent.name : 'Resources'}`}
                                        onClick={() => go(current.parent_id)}
                                    >
                                        <Icon name="arrow_back" size={18} />
                                    </button>
                                )}
                                <h1 title={current?.name}>{current ? current.name : 'Resources'}</h1>
                            </div>
                        </div>

                        <div className="rs-filters">
                            {query && current && (
                                <div className="rs-seg" role="radiogroup" aria-label="Search in">
                                    <button type="button" role="radio" aria-checked={!searchAll} className={!searchAll ? 'is-on' : ''} onClick={() => setSearchAll(false)}>This folder</button>
                                    <button type="button" role="radio" aria-checked={searchAll} className={searchAll ? 'is-on' : ''} onClick={() => setSearchAll(true)}>All resources</button>
                                </div>
                            )}
                            <ChipSelect label="Type" value={typeFilter} options={TYPE_OPTIONS} onChange={setTypeFilter} neutral="all" />
                            <ChipSelect label="Date" value={dateFilter} options={DATE_OPTIONS} onChange={setDateFilter} neutral="any" />
                            {(current || query) && <ChipSelect label="Sort" value={sort} options={SORT_OPTIONS} onChange={setSort} />}
                        </div>
                    </div>

                    <div className="rs-content">{body()}</div>
                </main>
            </div>

            <input
                ref={fileInput}
                type="file"
                multiple
                hidden
                onChange={e => {
                    const picked = Array.from(e.target.files ?? []);
                    e.target.value = '';
                    void upload(picked, current);
                }}
            />

            {dialog?.kind === 'new-folder' && (
                <NameDialog
                    title="New folder"
                    label="Folder name"
                    submitLabel="Create folder"
                    hint={`It will be created in ${pathText(index, dialog.parentId)}.`}
                    onSubmit={name => submitNewFolder(dialog.parentId, name)}
                    onClose={closeDialog}
                />
            )}
            {dialog?.kind === 'rename' && (
                <NameDialog
                    title={dialog.item.type === 'folder' ? 'Rename folder' : 'Rename file'}
                    label={dialog.item.type === 'folder' ? 'Folder name' : 'File name'}
                    initial={dialog.item.name}
                    selectBase={dialog.item.type === 'file'}
                    submitLabel="Rename"
                    onSubmit={name => submitRename(dialog.item, name)}
                    onClose={closeDialog}
                />
            )}
            {dialog?.kind === 'move' && (
                <MoveDialog item={dialog.item} index={index} onMove={target => submitMove(dialog.item, target)} onClose={closeDialog} />
            )}
            {dialog?.kind === 'delete' && (
                <ConfirmDeleteDialog
                    item={dialog.item}
                    counts={dialog.item.type === 'folder' ? index.inside.get(dialog.item.id) : undefined}
                    onConfirm={() => confirmDelete(dialog.item)}
                    onClose={closeDialog}
                />
            )}
            {dialog?.kind === 'preview' && (
                <Dialog
                    title={dialog.file.name}
                    onClose={closeDialog}
                    width={980}
                    flush
                    footer={<>
                        <span className="rs-preview__meta">{fileKindLabel(dialog.file)} · {formatSize(dialog.file.size)}</span>
                        <button type="button" className="btn btn-secondary" onClick={closeDialog}>Close</button>
                        <button type="button" className="btn btn-primary" onClick={() => void download(dialog.file)}><Icon name="download" size={16} />Download</button>
                    </>}
                >
                    {dialog.mode === 'text' && <pre className="rs-preview rs-preview--text" tabIndex={0}>{dialog.text}</pre>}
                    {dialog.mode === 'image' && (
                        // eslint-disable-next-line @next/next/no-img-element -- a local blob URL; next/image can't optimise it
                        <div className="rs-preview rs-preview--image"><img src={dialog.url} alt={dialog.file.name} /></div>
                    )}
                    {dialog.mode === 'pdf' && <iframe className="rs-preview" src={dialog.url} title={dialog.file.name} />}
                </Dialog>
            )}
        </>
    );
}
