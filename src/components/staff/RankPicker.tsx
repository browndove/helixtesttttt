'use client';
/**
 * Rank picker for the staff edit form: the official rank list (GET /auth/join/ranks) grouped
 * by rank group, searchable by name or abbreviation, with group filters, keyboard support,
 * a quick "No rank" choice, and a typed rank when the list doesn't have it.
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { RANK_NOT_APPLICABLE, type StaffRank, type StaffRankList } from '@/lib/staff-ranks';
import './rank-picker.css';

export type RankChoice = { rankId: string } | { custom: string };

type Props = {
    list: StaffRankList | 'error' | null;
    /** Official rank id when the current rank is on the list. */
    rankId: string;
    /** Current rank text (a typed rank, or the stored name when it isn't on the list). */
    text: string;
    onChange: (choice: RankChoice) => void;
    disabled?: boolean;
    maxLength?: number;
};

const ALL = '__all';

function Highlight({ text, query }: { text: string; query: string }) {
    const q = query.trim();
    if (!q) return <>{text}</>;
    const i = text.toLowerCase().indexOf(q.toLowerCase());
    if (i < 0) return <>{text}</>;
    return <>{text.slice(0, i)}<mark>{text.slice(i, i + q.length)}</mark>{text.slice(i + q.length)}</>;
}

export default function RankPicker({ list, rankId, text, onChange, disabled, maxLength = 50 }: Props) {
    const [open, setOpen] = useState(false);
    const [q, setQ] = useState('');
    const [group, setGroup] = useState(ALL);
    const [active, setActive] = useState(0);
    const [pos, setPos] = useState({ top: 0, left: 0, width: 380, maxH: 360 });
    const btnRef = useRef<HTMLButtonElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);

    const ranks = useMemo(() => (list && list !== 'error' ? list.ranks : []), [list]);
    const groups = useMemo(() => {
        if (!list || list === 'error') return [];
        const known = list.groups.filter(g => ranks.some(r => r.group === g.id));
        const extra = [...new Set(ranks.map(r => r.group))].filter(id => !known.some(g => g.id === id)).map(id => ({ id, name: id }));
        return [...known, ...extra];
    }, [list, ranks]);
    const selected = ranks.find(r => r.id === rankId);
    const notApplicable = ranks.find(r => r.id === RANK_NOT_APPLICABLE);

    const close = useCallback(() => { setOpen(false); setQ(''); setGroup(ALL); }, []);

    const place = useCallback(() => {
        const b = btnRef.current?.getBoundingClientRect();
        if (!b) return;
        const width = Math.min(Math.max(b.width, 380), window.innerWidth - 16);
        const left = Math.min(Math.max(8, b.left), window.innerWidth - 8 - width);
        const below = window.innerHeight - b.bottom - 12;
        const above = b.top - 12;
        const up = below < 320 && above > below;
        const maxH = Math.min(440, up ? above : below);
        setPos({ top: up ? b.top - 4 - maxH : b.bottom + 4, left, width, maxH });
    }, []);

    useEffect(() => {
        if (!open) return;
        const onDown = (e: MouseEvent) => {
            const t = e.target as Node;
            if (btnRef.current?.contains(t) || panelRef.current?.contains(t)) return;
            close();
        };
        document.addEventListener('mousedown', onDown);
        window.addEventListener('scroll', place, true);
        window.addEventListener('resize', place);
        requestAnimationFrame(() => inputRef.current?.focus());
        return () => {
            document.removeEventListener('mousedown', onDown);
            window.removeEventListener('scroll', place, true);
            window.removeEventListener('resize', place);
        };
    }, [open, place, close]);

    const query = q.trim().toLowerCase();
    const matches = useMemo(() => ranks.filter(r => {
        if (r.id === RANK_NOT_APPLICABLE) return false; // offered as the "No rank" button
        if (group !== ALL && r.group !== group) return false;
        if (!query) return true;
        return r.name.toLowerCase().includes(query) || (r.abbreviation || '').toLowerCase().includes(query);
    }), [ranks, group, query]);
    // Exact abbreviation matches first, so "SSN" puts Senior Staff Nurse on top.
    const ordered = useMemo(() => {
        if (!query) return matches;
        const exact = matches.filter(r => (r.abbreviation || '').toLowerCase() === query || r.name.toLowerCase() === query);
        return [...exact, ...matches.filter(r => !exact.includes(r))];
    }, [matches, query]);
    // Grouped under headings while browsing; one flat best-match list while searching.
    const byGroup = useMemo(() => groups
        .map(g => ({ g, rows: ordered.filter(r => r.group === g.id) }))
        .filter(x => x.rows.length), [groups, ordered]);
    const visible = useMemo(() => (query ? ordered : byGroup.flatMap(x => x.rows)), [query, ordered, byGroup]);
    const indexOf = useMemo(() => new Map(visible.map((r, i) => [r.id, i])), [visible]);
    const exactName = ranks.some(r => r.name.toLowerCase() === query || (r.abbreviation || '').toLowerCase() === query);
    const customText = q.trim().slice(0, maxLength);
    const showCustom = Boolean(customText) && !exactName;
    // Keyboard targets: the ranks shown, then the custom row.
    const targets = visible.length + (showCustom ? 1 : 0);

    useEffect(() => {
        listRef.current?.querySelector<HTMLElement>(`[data-idx="${active}"]`)?.scrollIntoView({ block: 'nearest' });
    }, [active]);

    const pick = (choice: RankChoice) => { onChange(choice); close(); btnRef.current?.focus(); };
    const pickIndex = (i: number) => {
        if (i < visible.length) pick({ rankId: visible[i].id });
        else if (showCustom) pick({ custom: customText });
    };

    const onKey = (e: React.KeyboardEvent) => {
        if (e.key === 'ArrowDown') { e.preventDefault(); setActive(a => Math.min(a + 1, Math.max(0, targets - 1))); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(a => Math.max(a - 1, 0)); }
        else if (e.key === 'Enter') { e.preventDefault(); if (targets) pickIndex(active); }
        else if (e.key === 'Escape') { e.preventDefault(); close(); btnRef.current?.focus(); }
    };

    const loading = list === null;
    const isNone = rankId === RANK_NOT_APPLICABLE;
    const typed = !selected && !isNone && text.trim();

    const trigger = (
        <button
            ref={btnRef}
            type="button"
            className={`rank-picker__trigger${open ? ' is-open' : ''}`}
            disabled={disabled || loading}
            aria-haspopup="listbox"
            aria-expanded={open}
            onClick={() => { if (open) { close(); return; } setActive(0); place(); setOpen(true); }}
            onKeyDown={e => { if (!open && (e.key === 'ArrowDown' || e.key === 'Enter')) { e.preventDefault(); setActive(0); place(); setOpen(true); } }}
        >
            {loading ? (
                <span className="rank-picker__placeholder">Loading ranks…</span>
            ) : selected && !isNone ? (
                <span className="rank-picker__value">
                    {selected.abbreviation && <span className="rank-picker__abbr">{selected.abbreviation}</span>}
                    <span className="rank-picker__name">{selected.name}</span>
                </span>
            ) : isNone ? (
                <span className="rank-picker__value"><span className="rank-picker__none">No rank</span></span>
            ) : typed ? (
                <span className="rank-picker__value">
                    <span className="rank-picker__name">{text}</span>
                    <span className="rank-picker__tag">Typed</span>
                </span>
            ) : (
                <span className="rank-picker__placeholder">Choose a rank</span>
            )}
            <span className="material-icons-round rank-picker__chevron" aria-hidden>expand_more</span>
        </button>
    );

    const renderRow = (r: StaffRank, idx = indexOf.get(r.id) ?? 0) => (
        <button
            key={r.id}
            type="button"
            role="option"
            aria-selected={r.id === rankId}
            data-idx={idx}
            className={`rank-picker__option${idx === active ? ' is-active' : ''}${r.id === rankId ? ' is-selected' : ''}`}
            onMouseEnter={() => setActive(idx)}
            onClick={() => pick({ rankId: r.id })}
        >
            <span className={`rank-picker__abbr${r.abbreviation ? '' : ' is-empty'}`}>
                {r.abbreviation ? <Highlight text={r.abbreviation} query={q} /> : '—'}
            </span>
            <span className="rank-picker__name"><Highlight text={r.name} query={q} /></span>
            {r.id === rankId && <span className="material-icons-round rank-picker__check" aria-hidden>check</span>}
        </button>
    );

    const panel = open && typeof document !== 'undefined' ? createPortal(
        <div
            ref={panelRef}
            className="rank-picker__panel"
            style={{ top: pos.top, left: pos.left, width: pos.width, maxHeight: pos.maxH }}
            onKeyDown={onKey}
        >
            <div className="rank-picker__search">
                <span className="material-icons-round" aria-hidden>search</span>
                <input
                    ref={inputRef}
                    value={q}
                    onChange={e => { setQ(e.target.value); setActive(0); }}
                    placeholder="Search ranks or abbreviations, e.g. SSN"
                    aria-label="Search ranks"
                    maxLength={maxLength}
                />
                {q && (
                    <button type="button" className="rank-picker__clear" aria-label="Clear search" onClick={() => { setQ(''); setActive(0); inputRef.current?.focus(); }}>
                        <span className="material-icons-round">close</span>
                    </button>
                )}
            </div>
            {groups.length > 1 && (
                <div className="rank-picker__chips" role="tablist" aria-label="Rank groups">
                    {[{ id: ALL, name: 'All' }, ...groups].map(g => (
                        <button
                            key={g.id}
                            type="button"
                            role="tab"
                            aria-selected={group === g.id}
                            className={`rank-picker__chip${group === g.id ? ' is-on' : ''}`}
                            onClick={() => { setGroup(g.id); setActive(0); inputRef.current?.focus(); }}
                        >
                            {g.name}
                        </button>
                    ))}
                </div>
            )}
            <div ref={listRef} className="rank-picker__list" role="listbox" aria-label="Ranks">
                {list === 'error' && (
                    <div className="rank-picker__empty">Couldn’t load the official rank list. Type a rank above to use your own.</div>
                )}
                {query
                    ? visible.map(r => renderRow(r))
                    : byGroup.map(({ g, rows }) => (
                        <Fragment key={g.id}>
                            {group === ALL && (
                                <div className="rank-picker__heading">
                                    <span>{g.name}</span><span className="rank-picker__count">{rows.length}</span>
                                </div>
                            )}
                            {rows.map(r => renderRow(r))}
                        </Fragment>
                    ))}
                {list !== 'error' && ordered.length === 0 && (
                    <div className="rank-picker__empty">{query ? 'No official rank matches.' : 'No ranks in this group.'}</div>
                )}
                {showCustom && (
                    <button
                        type="button"
                        data-idx={visible.length}
                        className={`rank-picker__custom${active === visible.length ? ' is-active' : ''}`}
                        onMouseEnter={() => setActive(visible.length)}
                        onClick={() => pick({ custom: customText })}
                    >
                        <span className="material-icons-round" aria-hidden>edit</span>
                        <span>Use “<strong>{customText}</strong>” as a custom rank</span>
                    </button>
                )}
            </div>
            <div className="rank-picker__footer">
                {notApplicable ? (
                    <button
                        type="button"
                        className={`rank-picker__none-btn${isNone ? ' is-on' : ''}`}
                        onClick={() => pick({ rankId: RANK_NOT_APPLICABLE })}
                    >
                        <span className="material-icons-round" aria-hidden>{isNone ? 'check' : 'block'}</span>
                        No rank
                    </button>
                ) : <span />}
                <span className="rank-picker__keys">↑↓ Enter to pick</span>
            </div>
        </div>,
        document.body,
    ) : null;

    return (
        <div className="rank-picker">
            {trigger}
            {panel}
        </div>
    );
}
