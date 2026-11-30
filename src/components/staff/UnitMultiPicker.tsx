'use client';
/**
 * "Also works in" picker: chosen units as removable chips, plus an "Add units" popover with
 * search across unit, department and building. Built for large facilities: only the first
 * RENDER_LIMIT matches are drawn, so thousands of units stay fast.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CareUnit } from '@/lib/care-units';
import './rank-picker.css';
import './unit-multi-picker.css';

type Props = {
    units: CareUnit[] | null;
    /** Main workstation id; never offered here. */
    excludeId?: string;
    value: string[];
    /** Names for chosen ids that aren't in `units` (e.g. a department workstation). */
    knownNames?: Record<string, string>;
    onChange: (ids: string[]) => void;
    disabled?: boolean;
};

const RENDER_LIMIT = 50;
const CHIP_LIMIT = 8;

function where(u: CareUnit): string {
    return [u.department_name, u.block_name].filter(Boolean).join(' · ');
}

export default function UnitMultiPicker({ units, excludeId, value, knownNames, onChange, disabled }: Props) {
    const [open, setOpen] = useState(false);
    const [q, setQ] = useState('');
    const [showAllChips, setShowAllChips] = useState(false);
    const [active, setActive] = useState(0);
    /** Units chosen when the popover opened; listed first and kept in place while ticking. */
    const [pinned, setPinned] = useState<Set<string>>(new Set());
    const [pos, setPos] = useState({ top: 0, left: 0, width: 380, maxH: 380 });
    const btnRef = useRef<HTMLButtonElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);

    const byId = useMemo(() => new Map((units || []).map(u => [u.id, u])), [units]);
    const chosen = useMemo(() => new Set(value), [value]);
    const pool = useMemo(
        () => (units || []).filter(u => u.id !== excludeId).sort((a, b) => a.name.localeCompare(b.name)),
        [units, excludeId],
    );

    const query = q.trim().toLowerCase();
    const matches = useMemo(() => {
        if (!query) {
            // Units already chosen first, so they're easy to untick.
            return [...pool.filter(u => pinned.has(u.id)), ...pool.filter(u => !pinned.has(u.id))];
        }
        const terms = query.split(/\s+/);
        return pool.filter(u => {
            const hay = `${u.name} ${u.code || ''} ${u.department_name || ''} ${u.block_name || ''} ${u.floor_name || ''}`.toLowerCase();
            return terms.every(t => hay.includes(t));
        });
    }, [pool, query, pinned]);
    const shown = matches.slice(0, RENDER_LIMIT);

    const close = useCallback(() => { setOpen(false); setQ(''); }, []);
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

    useEffect(() => {
        listRef.current?.querySelector<HTMLElement>(`[data-idx="${active}"]`)?.scrollIntoView({ block: 'nearest' });
    }, [active]);

    const toggle = (id: string) => onChange(chosen.has(id) ? value.filter(x => x !== id) : [...value, id]);

    const onKey = (e: React.KeyboardEvent) => {
        if (e.key === 'ArrowDown') { e.preventDefault(); setActive(a => Math.min(a + 1, Math.max(0, shown.length - 1))); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(a => Math.max(a - 1, 0)); }
        else if (e.key === 'Enter') { e.preventDefault(); if (shown[active]) toggle(shown[active].id); }
        else if (e.key === 'Escape') { e.preventDefault(); close(); btnRef.current?.focus(); }
    };

    const chips = value
        .map(id => byId.get(id) || (knownNames?.[id] ? { id, name: knownNames[id] } as CareUnit : undefined))
        .filter((u): u is CareUnit => Boolean(u));
    const visibleChips = showAllChips ? chips : chips.slice(0, CHIP_LIMIT);
    const loading = units === null;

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
                    placeholder={`Search ${pool.length.toLocaleString()} units by name, department or building`}
                    aria-label="Search units"
                />
                {q && (
                    <button type="button" className="rank-picker__clear" aria-label="Clear search" onClick={() => { setQ(''); setActive(0); inputRef.current?.focus(); }}>
                        <span className="material-icons-round">close</span>
                    </button>
                )}
            </div>
            <div ref={listRef} className="rank-picker__list" role="listbox" aria-multiselectable aria-label="Units">
                {shown.map((u, i) => {
                    const on = chosen.has(u.id);
                    return (
                        <button
                            key={u.id}
                            type="button"
                            role="option"
                            aria-selected={on}
                            data-idx={i}
                            className={`unit-picker__option${i === active ? ' is-active' : ''}${on ? ' is-on' : ''}`}
                            onMouseEnter={() => setActive(i)}
                            onClick={() => toggle(u.id)}
                        >
                            <span className="unit-picker__box" aria-hidden>
                                {on && <span className="material-icons-round">check</span>}
                            </span>
                            <span className="unit-picker__text">
                                <span className="unit-picker__name">{u.name}</span>
                                {where(u) && <span className="unit-picker__where">{where(u)}</span>}
                            </span>
                        </button>
                    );
                })}
                {shown.length === 0 && (
                    <div className="rank-picker__empty">{query ? 'No units match.' : 'No other units.'}</div>
                )}
                {matches.length > shown.length && (
                    <div className="rank-picker__empty">
                        Showing {shown.length} of {matches.length.toLocaleString()}. Type to narrow the list.
                    </div>
                )}
            </div>
            <div className="rank-picker__footer">
                <span className="unit-picker__count">{value.length ? `${value.length} selected` : 'None selected'}</span>
                <span style={{ display: 'flex', gap: 6 }}>
                    {value.length > 0 && (
                        <button type="button" className="rank-picker__none-btn" onClick={() => onChange([])}>Clear all</button>
                    )}
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => { close(); btnRef.current?.focus(); }}>Done</button>
                </span>
            </div>
        </div>,
        document.body,
    ) : null;

    return (
        <div className="unit-picker">
            {chips.length > 0 && (
                <div className="unit-picker__chips">
                    {visibleChips.map(u => (
                        <span key={u.id} className="unit-picker__chip" title={[u.name, where(u)].filter(Boolean).join(' · ')}>
                            <span className="unit-picker__chip-name">{u.name}</span>
                            {!disabled && (
                                <button type="button" aria-label={`Remove ${u.name}`} onClick={() => toggle(u.id)}>
                                    <span className="material-icons-round">close</span>
                                </button>
                            )}
                        </span>
                    ))}
                    {chips.length > CHIP_LIMIT && (
                        <button type="button" className="unit-picker__more" onClick={() => setShowAllChips(s => !s)}>
                            {showAllChips ? 'Show less' : `+${chips.length - CHIP_LIMIT} more`}
                        </button>
                    )}
                </div>
            )}
            <button
                ref={btnRef}
                type="button"
                className="unit-picker__add"
                disabled={disabled || loading || pool.length === 0}
                onClick={() => { if (open) { close(); return; } setPinned(new Set(value)); setActive(0); place(); setOpen(true); }}
            >
                <span className="material-icons-round" aria-hidden>add</span>
                {loading ? 'Loading units…' : chips.length ? 'Add or remove units' : 'Add units'}
            </button>
            {panel}
        </div>
    );
}
