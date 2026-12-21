'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { getFileBlob, type ResourceActor, type ResourceCategory, type ResourceFile, type ResourceFolder, type ResourceItem, type ResourceTree } from '@/lib/resources-store';

/** Building blocks for the Resources page: folder-shaped cards, file cards, chips, the ⋮ menu and dialogs. */

export const Icon = ({ name, size, className }: { name: string; size?: number; className?: string }) => (
    <span className={`material-icons-round${className ? ` ${className}` : ''}`} style={size ? { fontSize: size } : undefined} aria-hidden>{name}</span>
);

/* ── Index over the tree ─────────────────────────────────────────────────────── */

export type Counts = { files: number; folders: number };

export type ResourceIndex = {
    folderById: Map<string, ResourceFolder>;
    /** Sub-folders by parent id; the two categories are under `null`. */
    childFolders: Map<string | null, ResourceFolder[]>;
    childFiles: Map<string, ResourceFile[]>;
    /** Everything inside a folder, at any depth. */
    inside: Map<string, Counts>;
    /** Who added the files inside a folder (any depth), most files first. */
    people: Map<string, ResourceActor[]>;
};

export function buildIndex(tree: ResourceTree): ResourceIndex {
    const folderById = new Map(tree.folders.map(f => [f.id, f]));
    const childFolders = new Map<string | null, ResourceFolder[]>();
    const childFiles = new Map<string, ResourceFile[]>();
    for (const f of tree.folders) childFolders.set(f.parent_id, [...(childFolders.get(f.parent_id) ?? []), f]);
    for (const f of tree.files) childFiles.set(f.parent_id, [...(childFiles.get(f.parent_id) ?? []), f]);

    const inside = new Map<string, Counts>();
    const count = (id: string): Counts => {
        const known = inside.get(id);
        if (known) return known;
        const total: Counts = { files: childFiles.get(id)?.length ?? 0, folders: 0 };
        inside.set(id, total);
        for (const sub of childFolders.get(id) ?? []) {
            const c = count(sub.id);
            total.files += c.files;
            total.folders += c.folders + 1;
        }
        return total;
    };
    tree.folders.forEach(f => count(f.id));

    const tallies = new Map<string, Map<string, { actor: ResourceActor; n: number }>>();
    for (const file of tree.files) {
        const actor = file.added_by;
        if (!actor) continue;
        const key = (actor.email || actor.name).toLowerCase();
        const photo = file.added_by_photo_url;
        let at: string | null = file.parent_id;
        for (let i = 0; at && i <= tree.folders.length; i++) {
            const tally = tallies.get(at) ?? new Map<string, { actor: ResourceActor; n: number }>();
            const row = tally.get(key) ?? { actor, n: 0 };
            if (photo && !row.actor.photo_url) row.actor = { ...row.actor, photo_url: photo };
            row.n += 1;
            tally.set(key, row);
            tallies.set(at, tally);
            at = folderById.get(at)?.parent_id ?? null;
        }
    }
    const people = new Map<string, ResourceActor[]>();
    tallies.forEach((tally, id) => people.set(id, [...tally.values()].sort((a, b) => b.n - a.n).map(r => r.actor)));
    return { folderById, childFolders, childFiles, inside, people };
}

/** Category → … → the folder. Empty when the folder is unknown. */
export function pathTo(index: ResourceIndex, folderId: string | null): ResourceFolder[] {
    const path: ResourceFolder[] = [];
    for (let at = folderId ? index.folderById.get(folderId) : undefined; at; at = at.parent_id ? index.folderById.get(at.parent_id) : undefined) {
        path.unshift(at);
        if (path.length > index.folderById.size) break;
    }
    return path;
}

export const pathText = (index: ResourceIndex, folderId: string | null) => pathTo(index, folderId).map(f => f.name).join(' / ');

/* ── Formatting ──────────────────────────────────────────────────────────────── */

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

export function formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    const mb = bytes / (1024 * 1024);
    return `${mb >= 100 ? Math.round(mb) : mb.toFixed(1)} MB`;
}

export function formatDate(iso: string): string {
    const d = new Date(iso);
    if (!iso || Number.isNaN(d.getTime())) return '—';
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/** "Just now", "3 hours ago", "2 days ago", then the date. */
export function formatRelative(iso: string, now: number): string {
    const t = new Date(iso).getTime();
    if (!iso || Number.isNaN(t)) return '—';
    const mins = Math.floor((now - t) / 60_000);
    if (mins < 1) return 'Just now';
    if (mins < 60) return `${mins} min ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return hours === 1 ? '1 hour ago' : `${hours} hours ago`;
    const days = Math.floor(hours / 24);
    if (days === 1) return 'Yesterday';
    if (days <= 30) return `${days} days ago`;
    return formatDate(iso);
}

export function initialsOf(name: string): string {
    const words = name.split('@')[0].split(/[\s._-]+/).filter(Boolean);
    const letters = words.length > 1 ? `${words[0][0]}${words[words.length - 1][0]}` : (words[0] ?? '?').slice(0, 1);
    return letters.toUpperCase();
}

const hashOf = (text: string) => {
    let h = 0;
    for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
    return h;
};

/* ── Avatars (profile picture, else initials on a soft tint) ─────────────────── */

const AVATAR_TONES: ReadonlyArray<[string, string]> = [
    ['#e4e1f7', '#4b3f9c'], ['#d8e8f7', '#2b5a8c'], ['#f9e0cc', '#9a5422'],
    ['#d9efe2', '#2a6e4b'], ['#f6dbe3', '#99405c'], ['#e8e8ec', '#4a4a55'],
];

function Initials({ actor }: { actor: ResourceActor }) {
    const who = actor.name || actor.email;
    const [bg, ink] = AVATAR_TONES[hashOf((actor.email || actor.name).toLowerCase()) % AVATAR_TONES.length];
    return <span className="rs-avatar" style={{ background: bg, color: ink }} title={who}>{initialsOf(who)}</span>;
}

function Photo({ actor, url }: { actor: ResourceActor; url: string }) {
    const [failed, setFailed] = useState(false);
    const who = actor.name || actor.email;
    if (failed) return <Initials actor={actor} />;
    return (
        // eslint-disable-next-line @next/next/no-img-element -- profile pictures come from hosts next/image isn't set up for
        <img className="rs-avatar rs-avatar--photo" src={url} alt={who} title={who} loading="lazy" decoding="async" referrerPolicy="no-referrer" draggable={false} onError={() => setFailed(true)} />
    );
}

/** A person's profile picture, or their initials on a soft tint when there is none or it fails to load. */
export function Avatar({ actor, photoUrl }: { actor: ResourceActor; photoUrl?: string }) {
    const url = photoUrl || actor.photo_url;
    return url ? <Photo key={url} actor={actor} url={url} /> : <Initials actor={actor} />;
}

export function AvatarStack({ people, max = 3 }: { people: ResourceActor[]; max?: number }) {
    if (!people.length) return <span className="rs-avatars" />;
    const shown = people.length > max ? people.slice(0, max - 1) : people;
    const more = people.length - shown.length;
    return (
        <span className="rs-avatars" aria-label={`Added by ${people.map(p => p.name || p.email).join(', ')}`}>
            {shown.map(p => <Avatar key={(p.email || p.name).toLowerCase()} actor={p} />)}
            {more > 0 && <span className="rs-avatar rs-avatar--more">+{more}</span>}
        </span>
    );
}

export const CATEGORY_META: Record<ResourceCategory, { icon: string; blurb: string }> = {
    forms: { icon: 'assignment', blurb: 'Forms staff fill in: consent, referral, request and record forms.' },
    policies: { icon: 'policy', blurb: 'Policies, protocols, guidelines and standard procedures.' },
};

export const folderIcon = (f: ResourceFolder) => (f.system ? CATEGORY_META[f.category].icon : 'folder');

export type FileKind = 'pdf' | 'doc' | 'sheet' | 'image' | 'slides' | 'archive' | 'text' | 'other';

const KIND_BY_EXT: Record<string, FileKind> = {
    pdf: 'pdf',
    doc: 'doc', docx: 'doc', odt: 'doc', rtf: 'doc', pages: 'doc',
    xls: 'sheet', xlsx: 'sheet', csv: 'sheet', ods: 'sheet', numbers: 'sheet',
    png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', svg: 'image', heic: 'image', bmp: 'image',
    ppt: 'slides', pptx: 'slides', key: 'slides', odp: 'slides',
    zip: 'archive', rar: 'archive', '7z': 'archive',
    txt: 'text', md: 'text',
};

const KIND_META: Record<FileKind, { icon: string; label: string; short: string }> = {
    pdf: { icon: 'picture_as_pdf', label: 'PDF', short: 'PDF' },
    doc: { icon: 'description', label: 'Document', short: 'Word' },
    sheet: { icon: 'table_chart', label: 'Spreadsheet', short: 'Excel' },
    image: { icon: 'image', label: 'Image', short: 'Image' },
    slides: { icon: 'slideshow', label: 'Presentation', short: 'Slides' },
    archive: { icon: 'folder_zip', label: 'Archive', short: 'Archive' },
    text: { icon: 'article', label: 'Text', short: 'Text' },
    other: { icon: 'insert_drive_file', label: 'File', short: 'File' },
};

export const extensionOf = (name: string) => (name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '');

export function fileKind(file: Pick<ResourceFile, 'name' | 'mime_type'>): FileKind {
    const byExt = KIND_BY_EXT[extensionOf(file.name)];
    if (byExt) return byExt;
    if (file.mime_type === 'application/pdf') return 'pdf';
    if (file.mime_type.startsWith('image/')) return 'image';
    if (file.mime_type.startsWith('text/')) return 'text';
    return 'other';
}

/**
 * How a file can be shown in the page, if at all. Only ways that run nothing from the file:
 * images in an <img>, PDFs in the browser's viewer, and text shown as plain text.
 */
export function previewMode(file: ResourceFile): 'image' | 'pdf' | 'text' | null {
    const ext = extensionOf(file.name);
    if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'].includes(ext)) return 'image';
    if (ext === 'pdf') return 'pdf';
    if (ext === 'txt' || ext === 'md' || ext === 'csv') return 'text';
    return null;
}

export const fileKindLabel = (file: ResourceFile) => {
    const ext = extensionOf(file.name);
    const kind = fileKind(file);
    return kind === 'other' && ext ? `${ext.toUpperCase()} file` : KIND_META[kind].label;
};

/** The short type name for a card's meta line: PDF, Word, Excel, Image… */
export const fileKindShort = (file: ResourceFile) => {
    const ext = extensionOf(file.name);
    const kind = fileKind(file);
    return kind === 'other' && ext ? ext.toUpperCase() : KIND_META[kind].short;
};

/* ── ⋮ menu ──────────────────────────────────────────────────────────────────── */

export type MenuItem = { icon: string; label: string; onSelect: () => void; danger?: boolean; sepBefore?: boolean };

const MENU_WIDTH = 188;

/** A ⋮ pill with a small action menu. The menu is fixed to the viewport so cards can't clip it. */
export function KebabMenu({ label, items }: { label: string; items: MenuItem[] }) {
    const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
    const btnRef = useRef<HTMLButtonElement>(null);
    const menuRef = useRef<HTMLDivElement>(null);
    const open = pos !== null;

    const toggle = () => {
        if (open) return setPos(null);
        const r = btnRef.current?.getBoundingClientRect();
        if (!r) return;
        const height = items.length * 36 + items.filter(i => i.sepBefore).length * 9 + 10;
        const below = r.bottom + 4;
        setPos({
            top: below + height > window.innerHeight - 8 ? Math.max(8, r.top - height - 4) : below,
            left: Math.min(Math.max(8, r.right - MENU_WIDTH), window.innerWidth - MENU_WIDTH - 8),
        });
    };

    useEffect(() => {
        if (!open) return;
        menuRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
        const close = () => setPos(null);
        const onDown = (e: MouseEvent) => {
            const t = e.target as Node;
            if (!menuRef.current?.contains(t) && !btnRef.current?.contains(t)) close();
        };
        document.addEventListener('mousedown', onDown);
        window.addEventListener('resize', close);
        window.addEventListener('scroll', close, true);
        return () => {
            document.removeEventListener('mousedown', onDown);
            window.removeEventListener('resize', close);
            window.removeEventListener('scroll', close, true);
        };
    }, [open]);

    const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
        if (e.key === 'Escape' || e.key === 'Tab') {
            e.preventDefault();
            setPos(null);
            btnRef.current?.focus();
            return;
        }
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        const buttons = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? []);
        const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
        buttons[(at + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
    };

    return (
        <>
            <button
                ref={btnRef}
                type="button"
                className={`rs-dots${open ? ' is-open' : ''}`}
                aria-label={label}
                aria-haspopup="menu"
                aria-expanded={open}
                onClick={toggle}
            >
                <Icon name="more_vert" size={18} />
            </button>
            {pos && createPortal(
                <div ref={menuRef} className="rs-menu" role="menu" aria-label={label} style={{ top: pos.top, left: pos.left, width: MENU_WIDTH }} onKeyDown={onKeyDown}>
                    {items.map(item => (
                        <div key={item.label} role="none">
                            {item.sepBefore && <div className="rs-menu__sep" role="separator" />}
                            <button
                                type="button"
                                role="menuitem"
                                className={`rs-menu__item${item.danger ? ' rs-menu__item--danger' : ''}`}
                                onClick={() => { setPos(null); item.onSelect(); }}
                            >
                                <Icon name={item.icon} size={17} />{item.label}
                            </button>
                        </div>
                    ))}
                </div>,
                document.body,
            )}
        </>
    );
}

/* ── Filter chips ────────────────────────────────────────────────────────────── */

export type ChipOption<T extends string> = { value: T; label: string };

/** "Type: All ⌄": a pill that opens a small single-choice list. */
export function ChipSelect<T extends string>({ label, value, options, onChange, neutral }: {
    label: string;
    value: T;
    options: ReadonlyArray<ChipOption<T>>;
    onChange: (value: T) => void;
    /** The value that means "no filter"; any other value marks the chip as on. */
    neutral?: T;
}) {
    const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
    const btnRef = useRef<HTMLButtonElement>(null);
    const menuRef = useRef<HTMLDivElement>(null);
    const open = pos !== null;
    const width = 176;

    const toggle = () => {
        if (open) return setPos(null);
        const r = btnRef.current?.getBoundingClientRect();
        if (!r) return;
        const height = options.length * 36 + 10;
        const below = r.bottom + 6;
        setPos({
            top: below + height > window.innerHeight - 8 ? Math.max(8, r.top - height - 6) : below,
            left: Math.max(8, Math.min(r.right - width, window.innerWidth - width - 8)),
        });
    };

    useEffect(() => {
        if (!open) return;
        (menuRef.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]') ?? menuRef.current?.querySelector<HTMLButtonElement>('button'))?.focus();
        const close = () => setPos(null);
        const onDown = (e: MouseEvent) => {
            const t = e.target as Node;
            if (!menuRef.current?.contains(t) && !btnRef.current?.contains(t)) close();
        };
        document.addEventListener('mousedown', onDown);
        window.addEventListener('resize', close);
        window.addEventListener('scroll', close, true);
        return () => {
            document.removeEventListener('mousedown', onDown);
            window.removeEventListener('resize', close);
            window.removeEventListener('scroll', close, true);
        };
    }, [open]);

    const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
        if (e.key === 'Escape' || e.key === 'Tab') {
            e.preventDefault();
            setPos(null);
            btnRef.current?.focus();
            return;
        }
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        const buttons = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? []);
        const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
        buttons[(at + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
    };

    const current = options.find(o => o.value === value);
    return (
        <>
            <button
                ref={btnRef}
                type="button"
                className={`rs-chip${open ? ' is-open' : ''}${neutral !== undefined && value !== neutral ? ' is-on' : ''}`}
                aria-haspopup="menu"
                aria-expanded={open}
                onClick={toggle}
            >
                <span className="rs-chip__label">{label}:</span>
                <span className="rs-chip__value">{current?.label ?? ''}</span>
                <Icon name="expand_more" size={18} />
            </button>
            {pos && createPortal(
                <div ref={menuRef} className="rs-menu" role="menu" aria-label={label} style={{ top: pos.top, left: pos.left, width }} onKeyDown={onKeyDown}>
                    {options.map(o => (
                        <button
                            key={o.value}
                            type="button"
                            role="menuitemradio"
                            aria-checked={o.value === value}
                            className="rs-menu__item"
                            onClick={() => { setPos(null); onChange(o.value); btnRef.current?.focus(); }}
                        >
                            <span className="rs-menu__text">{o.label}</span>
                            {o.value === value && <Icon name="check" size={16} />}
                        </button>
                    ))}
                </div>,
                document.body,
            )}
        </>
    );
}

/* ── Folder cards ────────────────────────────────────────────────────────────── */

export type FolderTint = 'lavender' | 'blue' | 'peach' | 'mint';
const SUB_TINTS: FolderTint[] = ['lavender', 'blue', 'peach', 'mint'];

/** Forms is lavender and Policies peach; sub-folders each keep one of the four tints. */
export const folderTint = (f: ResourceFolder): FolderTint =>
    f.system ? (f.category === 'forms' ? 'lavender' : 'peach') : SUB_TINTS[hashOf(f.id) % SUB_TINTS.length];

const TAB_HEIGHT = 22;

/**
 * The outline of a folder: a tab on the top-left whose right edge slopes down into the body
 * in an S-curve. Drawn at the element's real size so the curve never stretches.
 */
function folderPath(w: number, h: number, inset = 0): string {
    const x0 = inset, y0 = inset, x1 = w - inset, y1 = h - inset;
    const top = TAB_HEIGHT + inset;
    const r = 16, rt = 12, slope = 34;
    const flat = Math.max(rt + 8, Math.round(w * 0.4) - slope);
    return [
        `M${x0},${y0 + rt}`,
        `A${rt},${rt} 0 0 1 ${x0 + rt},${y0}`,
        `L${flat},${y0}`,
        `C${flat + slope * 0.5},${y0} ${flat + slope * 0.5},${top} ${flat + slope},${top}`,
        `L${x1 - r},${top}`,
        `A${r},${r} 0 0 1 ${x1},${top + r}`,
        `L${x1},${y1 - r}`,
        `A${r},${r} 0 0 1 ${x1 - r},${y1}`,
        `L${x0 + r},${y1}`,
        `A${r},${r} 0 0 1 ${x0},${y1 - r}`,
        'Z',
    ].join(' ');
}

function FolderShape({ dashed }: { dashed?: boolean }) {
    const ref = useRef<SVGSVGElement>(null);
    const [size, setSize] = useState<{ w: number; h: number } | null>(null);
    useLayoutEffect(() => {
        const el = ref.current;
        if (!el) return;
        const measure = () => {
            const r = el.getBoundingClientRect();
            setSize(prev => (prev && prev.w === r.width && prev.h === r.height ? prev : { w: r.width, h: r.height }));
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => observer.disconnect();
    }, []);
    return (
        <svg ref={ref} className={`rs-folder__shape${dashed ? ' rs-folder__shape--dashed' : ''}`} aria-hidden focusable="false">
            {size && size.w > 0 && <path d={folderPath(size.w, size.h, dashed ? 0.75 : 0)} />}
        </svg>
    );
}

/** A folder drawn as a folder: a deeper back sheet with the tab, and a lighter front sheet. */
export function FolderTile({ folder, items, people, onOpen, menu, location }: {
    folder: ResourceFolder;
    /** How many things are directly inside. */
    items: number;
    /** Who added the files inside. */
    people: ResourceActor[];
    onOpen: () => void;
    menu?: ReactNode;
    /** Where the folder lives, for search results. */
    location?: string;
}) {
    const shown = people.length ? people : folder.created_by ? [folder.created_by] : [];
    return (
        <div className="rs-folder" data-tint={folderTint(folder)}>
            <FolderShape />
            <div className="rs-folder__front">
                <div className="rs-folder__top">
                    <span className="rs-folder__where" title={location}>{location ? `in ${location}` : ''}</span>
                    {menu ?? <span className="rs-dots rs-dots--still" aria-hidden><Icon name="north_east" size={15} /></span>}
                </div>
                <button type="button" className="rs-folder__name" onClick={onOpen} title={folder.name}>{folder.name}</button>
                <div className="rs-folder__foot">
                    <AvatarStack people={shown} />
                    <span className="rs-folder__count">{items ? plural(items, 'item') : 'Empty'}</span>
                </div>
            </div>
        </div>
    );
}

export function NewFolderTile({ onClick }: { onClick: () => void }) {
    return (
        <button type="button" className="rs-newfolder" onClick={onClick}>
            <FolderShape dashed />
            <span className="rs-newfolder__in">
                <Icon name="add" size={22} />
                <span>New folder</span>
            </span>
        </button>
    );
}

/* ── File cards ──────────────────────────────────────────────────────────────── */

/** The coloured band on a file card: the image itself for pictures, else a large faint type icon. */
function FileBand({ file, kind, facilityId }: { file: ResourceFile; kind: FileKind; facilityId: string | null }) {
    const [thumb, setThumb] = useState<string | null>(null);
    const wantsThumb = kind === 'image' && !!facilityId;
    useEffect(() => {
        if (!wantsThumb || !facilityId) return;
        let alive = true;
        let url: string | null = null;
        getFileBlob(facilityId, file.id).then(blob => {
            if (!alive) return;
            url = URL.createObjectURL(blob);
            setThumb(url);
        }).catch(() => { /* keep the icon */ });
        return () => {
            alive = false;
            if (url) URL.revokeObjectURL(url);
        };
    }, [wantsThumb, facilityId, file.id]);

    return (
        <div className="rs-card__band" aria-hidden>
            {wantsThumb && thumb
                // eslint-disable-next-line @next/next/no-img-element -- a local blob URL; next/image can't optimise it
                ? <img src={thumb} alt="" draggable={false} />
                : <Icon name={KIND_META[kind].icon} className="rs-card__glyph" />}
        </div>
    );
}

export function FileCard({ file, facilityId, now, location, onOpen, onOpenLocation, menu }: {
    file: ResourceFile;
    facilityId: string | null;
    /** The time the relative dates are measured from. */
    now: number;
    /** The file's folder path, for search results and recent files. */
    location?: string;
    onOpen: () => void;
    onOpenLocation?: () => void;
    menu: ReactNode;
}) {
    const kind = fileKind(file);
    const by = file.added_by;
    return (
        <article className="rs-card" data-kind={kind}>
            <FileBand file={file} kind={kind} facilityId={facilityId} />
            <div className="rs-card__body">
                <div className="rs-card__notch">{menu}</div>
                <p className="rs-card__meta">
                    <span className="rs-card__when" title={formatDate(file.created_at)}>{formatRelative(file.created_at, now)}</span>
                    <span className="rs-card__dot" aria-hidden>•</span>
                    {location
                        ? <button type="button" className="rs-card__path" onClick={onOpenLocation} title={`Open ${location}`}>{location}</button>
                        : <span className="rs-card__kind">{fileKindShort(file)} · {formatSize(file.size)}</span>}
                </p>
                <button type="button" className="rs-card__name" onClick={onOpen} title={file.name}>{file.name}</button>
                <div className="rs-card__foot">
                    {by ? (
                        <>
                            <Avatar actor={by} photoUrl={file.added_by_photo_url} />
                            <span className="rs-card__by" title={by.name && by.email ? `${by.name} · ${by.email}` : undefined}>{by.name || by.email}</span>
                        </>
                    ) : <span className="rs-card__by">Unknown uploader</span>}
                    <span className="rs-card__type" title={`${fileKindShort(file)} · ${formatSize(file.size)}`}><Icon name={KIND_META[kind].icon} size={15} /></span>
                </div>
            </div>
        </article>
    );
}

/** Placeholder cards in the page's own shapes while the first load runs. */
export function LoadingSkeleton() {
    return (
        <div className="rs-skel" role="status" aria-label="Loading resources">
            <section>
                <div className="rs-skel__heading" />
                <div className="rs-grid">
                    {[0, 1, 2].map(i => <div key={i} className="rs-skel__folder"><FolderShape /></div>)}
                </div>
            </section>
            <section>
                <div className="rs-skel__heading" />
                <div className="rs-grid">
                    {[0, 1, 2, 3].map(i => (
                        <div key={i} className="rs-skel__card">
                            <div className="rs-skel__band" />
                            <div className="rs-skel__body">
                                <span className="rs-skel__line" style={{ width: '46%' }} />
                                <span className="rs-skel__line rs-skel__line--name" style={{ width: '78%' }} />
                                <span className="rs-skel__foot"><span className="rs-skel__dot" /><span className="rs-skel__line" style={{ width: '38%' }} /></span>
                            </div>
                        </div>
                    ))}
                </div>
            </section>
        </div>
    );
}

export function SectionHeading({ title, count, children }: { title: string; count?: number; children?: ReactNode }) {
    return (
        <div className="rs-heading">
            <h2>{title}</h2>
            {count !== undefined && <span className="rs-count">{count.toLocaleString()}</span>}
            {children && <div className="rs-heading__side">{children}</div>}
        </div>
    );
}

export function Empty({ icon, title, text, action }: { icon: string; title: string; text?: string; action?: ReactNode }) {
    return (
        <div className="rs-empty">
            <span className="rs-empty__icon"><Icon name={icon} size={24} /></span>
            <p className="rs-empty__title">{title}</p>
            {text && <p className="rs-empty__text">{text}</p>}
            {action}
        </div>
    );
}

/* ── Dialogs ─────────────────────────────────────────────────────────────────── */

export function Dialog({ title, onClose, children, footer, width = 440, flush }: {
    title: string;
    onClose: () => void;
    children: ReactNode;
    footer?: ReactNode;
    width?: number;
    /** No padding around the body (lists, previews). */
    flush?: boolean;
}) {
    const titleId = useId();
    const panelRef = useRef<HTMLDivElement>(null);
    const onCloseRef = useRef(onClose);
    useLayoutEffect(() => { onCloseRef.current = onClose; });

    useEffect(() => {
        const previous = document.activeElement as HTMLElement | null;
        const panel = panelRef.current;
        if (panel && !panel.contains(document.activeElement)) {
            (panel.querySelector<HTMLElement>('[data-autofocus]') ?? panel).focus();
        }
        const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') onCloseRef.current(); };
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('keydown', onKey);
            previous?.focus?.();
        };
    }, []);

    return (
        <div className="modal-overlay rs-overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
            <div ref={panelRef} className="modal-content rs-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} style={{ maxWidth: width }}>
                <div className="rs-dialog__head">
                    <h2 id={titleId}>{title}</h2>
                    <button type="button" className="rs-iconbtn" aria-label="Close" onClick={onClose}><Icon name="close" size={18} /></button>
                </div>
                <div className={`rs-dialog__body${flush ? ' rs-dialog__body--flush' : ''}`}>{children}</div>
                {footer && <div className="rs-dialog__foot">{footer}</div>}
            </div>
        </div>
    );
}

/** New folder / rename. `onSubmit` resolves to an error to show under the field, or null when done. */
export function NameDialog({ title, label, initial = '', selectBase, submitLabel, hint, onSubmit, onClose }: {
    title: string;
    label: string;
    initial?: string;
    /** Select the name without its extension, for renaming files. */
    selectBase?: boolean;
    submitLabel: string;
    hint?: string;
    onSubmit: (name: string) => Promise<string | null>;
    onClose: () => void;
}) {
    const [name, setName] = useState(initial);
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);
    const fieldId = useId();

    useEffect(() => {
        const el = inputRef.current;
        if (!el) return;
        const dot = el.value.lastIndexOf('.');
        el.setSelectionRange(0, selectBase && dot > 0 ? dot : el.value.length);
    }, [selectBase]);

    const unchanged = name.trim() === initial.trim();
    const submit = async () => {
        if (saving || !name.trim()) return;
        if (initial && unchanged) return onClose();
        setSaving(true);
        const problem = await onSubmit(name);
        setSaving(false);
        if (problem) {
            setError(problem);
            inputRef.current?.focus();
        }
    };

    return (
        <Dialog
            title={title}
            onClose={onClose}
            footer={<>
                <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
                <button type="submit" form={`${fieldId}-form`} className="btn btn-primary" disabled={saving || !name.trim()}>{saving ? 'Saving…' : submitLabel}</button>
            </>}
        >
            <form id={`${fieldId}-form`} onSubmit={e => { e.preventDefault(); void submit(); }}>
                <label className="label" htmlFor={fieldId}>{label}</label>
                <input
                    ref={inputRef}
                    id={fieldId}
                    className="input"
                    data-autofocus
                    value={name}
                    maxLength={120}
                    autoComplete="off"
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error || hint ? `${fieldId}-note` : undefined}
                    onChange={e => { setName(e.target.value); setError(null); }}
                />
                {error
                    ? <p id={`${fieldId}-note`} className="rs-field-error" role="alert">{error}</p>
                    : hint && <p id={`${fieldId}-note`} className="rs-field-hint">{hint}</p>}
            </form>
        </Dialog>
    );
}

/** Pick a destination folder. A folder can't go into itself or anything inside it. */
export function MoveDialog({ item, index, onMove, onClose }: {
    item: ResourceItem;
    index: ResourceIndex;
    onMove: (targetId: string) => Promise<string | null>;
    onClose: () => void;
}) {
    const [target, setTarget] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);

    /** Why a folder can't be the destination, or null when it can. */
    const blocked = (f: ResourceFolder): string | null => {
        if (f.id === item.parent_id) return 'Current location';
        if (item.type === 'folder' && pathTo(index, f.id).some(p => p.id === item.id)) {
            return f.id === item.id ? 'This folder' : 'Inside this folder';
        }
        return null;
    };

    const rows = (parentId: string | null, depth: number): ReactNode[] => (index.childFolders.get(parentId) ?? []).flatMap(f => {
        const why = blocked(f);
        return [
            <li key={f.id}>
                <button
                    type="button"
                    className={`rs-pick${target === f.id ? ' is-on' : ''}`}
                    data-cat={f.category}
                    style={{ paddingLeft: 14 + depth * 18 }}
                    disabled={!!why}
                    aria-pressed={target === f.id}
                    onClick={() => { setTarget(f.id); setError(null); }}
                >
                    <Icon name={folderIcon(f)} size={18} className={`rs-tree__icon${f.system ? '' : ' rs-tree__icon--sub'}`} />
                    <span className="rs-pick__name">{f.name}</span>
                    {why && <span className="rs-pick__why">{why}</span>}
                    {target === f.id && <Icon name="check" size={17} />}
                </button>
            </li>,
            ...rows(f.id, depth + 1),
        ];
    });

    const submit = async () => {
        if (!target || saving) return;
        setSaving(true);
        const problem = await onMove(target);
        setSaving(false);
        if (problem) setError(problem);
    };

    return (
        <Dialog
            title={`Move “${item.name}”`}
            onClose={onClose}
            width={480}
            flush
            footer={<>
                <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
                <button type="button" className="btn btn-primary" disabled={!target || saving} onClick={() => void submit()}>
                    {saving ? 'Moving…' : target ? `Move to ${index.folderById.get(target)?.name ?? 'folder'}` : 'Move here'}
                </button>
            </>}
        >
            <p className="rs-pick__intro">Choose where to move this {item.type === 'folder' ? 'folder and everything in it' : 'file'}.</p>
            <ul className="rs-picklist">{rows(null, 0)}</ul>
            {error && <p className="rs-field-error rs-pick__error" role="alert">{error}</p>}
        </Dialog>
    );
}

export function ConfirmDeleteDialog({ item, counts, onConfirm, onClose }: {
    item: ResourceItem;
    /** What a folder holds, at any depth. */
    counts?: Counts;
    onConfirm: () => Promise<void>;
    onClose: () => void;
}) {
    const [working, setWorking] = useState(false);
    const inside = [
        counts?.folders ? plural(counts.folders, 'sub-folder') : '',
        counts?.files ? plural(counts.files, 'file') : '',
    ].filter(Boolean);

    return (
        <Dialog
            title={item.type === 'folder' ? 'Delete folder?' : 'Delete file?'}
            onClose={onClose}
            footer={<>
                <button type="button" className="btn btn-secondary" data-autofocus onClick={onClose}>Cancel</button>
                <button
                    type="button"
                    className="btn btn-danger"
                    disabled={working}
                    onClick={async () => { setWorking(true); await onConfirm(); setWorking(false); }}
                >
                    <Icon name="delete" size={16} />
                    {working ? 'Deleting…' : inside.length ? 'Delete everything' : 'Delete'}
                </button>
            </>}
        >
            <p className="rs-confirm">
                <strong>{item.name}</strong> will be permanently deleted{inside.length ? ', along with everything inside it:' : '.'}
            </p>
            {inside.length > 0 && (
                <ul className="rs-confirm__list">
                    {inside.map(line => <li key={line}><Icon name={line.includes('file') ? 'insert_drive_file' : 'folder'} size={16} />{line}</li>)}
                </ul>
            )}
            <p className="rs-confirm rs-confirm--muted">This can’t be undone.</p>
        </Dialog>
    );
}
