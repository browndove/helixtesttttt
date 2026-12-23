'use client';

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { initialsOf, type Person } from '@/lib/roster-api';

/** Building blocks for the roster tabs, on the standard Helix classes in globals.css
 *  (settings-section, settings-row, settings-pill, btn, input, toggle, badge). */

export type Notify = (message: string, variant?: 'success' | 'error' | 'info') => void;

export const Icon = ({ name, className, size }: { name: string; className?: string; size?: number }) => (
    <span className={`material-icons-round${className ? ` ${className}` : ''}`} style={size ? { fontSize: size } : undefined} aria-hidden>{name}</span>
);

/** A settings card: header (title, description, actions) then rows or a padded body. */
export function Card({ title, sub, actions, children, id, flush, icon, wide }: {
    title: ReactNode;
    /** On wide screens, span the full width instead of one column. */
    wide?: boolean;
    /** Material icon shown beside the title. */
    icon?: string;
    sub?: ReactNode;
    actions?: ReactNode;
    children: ReactNode;
    id?: string;
    /** Children are settings rows (no extra padding). */
    flush?: boolean;
}) {
    return (
        <section className={`settings-section${wide ? ' ro-wide' : ''}`} id={id}>
            <div className="settings-section__header">
                <div className="ro-card-head">
                    {icon && <span className="ro-card-icon"><Icon name={icon} size={16} /></span>}
                    <div style={{ minWidth: 0 }}>
                        <h3 className="settings-section__title ro-title">{title}</h3>
                        {sub && <p className="settings-section__desc">{sub}</p>}
                    </div>
                </div>
                {actions && <div className="ro-actions">{actions}</div>}
            </div>
            {flush ? children : <div className="ro-body">{children}</div>}
        </section>
    );
}

/** One setting: label + help on the left, control on the right. */
export function Row({ label, help, children, stack, tag }: { label: ReactNode; help?: ReactNode; children: ReactNode; stack?: boolean; tag?: ReactNode }) {
    return (
        <div className={`settings-row${stack ? ' settings-row--wrap' : ''}`}>
            <div className="ro-row__text">
                <div className="settings-row__label">{label}{tag}</div>
                {help && <div className="settings-row__desc">{help}</div>}
            </div>
            <div className="ro-row__control">{children}</div>
        </div>
    );
}

/** Marks a field the backend can't store yet. */
export const SoonTag = () => (
    <span className="badge badge-warning ro-soon" title="The backend doesn’t store this yet, so it can’t be saved.">Not saved yet</span>
);

export function Segmented<T extends string>({ value, options, onChange, label, disabled }: {
    value: T;
    options: Array<{ value: T; label: string }>;
    onChange: (v: T) => void;
    label: string;
    disabled?: boolean;
    small?: boolean;
}) {
    return (
        <div className="settings-pill-group" role="radiogroup" aria-label={label}>
            {options.map(o => (
                <button
                    key={o.value}
                    type="button"
                    role="radio"
                    aria-checked={value === o.value}
                    disabled={disabled}
                    className={`settings-pill${value === o.value ? ' active' : ''}`}
                    onClick={() => onChange(o.value)}
                >
                    {o.label}
                </button>
            ))}
        </div>
    );
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
    return (
        <label className={`toggle${disabled ? ' ro-disabled' : ''}`}>
            <input type="checkbox" role="switch" aria-label={label} checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} />
            <span className="toggle-slider" />
        </label>
    );
}

export function NumberInput({ value, onChange, label, suffix, min = 0, max, step = 1, disabled }: {
    value: number;
    onChange: (v: number) => void;
    label: string;
    suffix?: string;
    min?: number;
    max?: number;
    step?: number;
    disabled?: boolean;
}) {
    // Keep the typed text so a field can be cleared while editing.
    const [text, setText] = useState(String(value));
    const [seen, setSeen] = useState(value);
    if (seen !== value) {
        // The value changed from outside (discard, reload): show it unless the typed text already says it.
        setSeen(value);
        if (Number(text) !== value || text === '') setText(String(value));
    }
    return (
        <span className={`ro-num${suffix ? ' has-suffix' : ''}`}>
            <input
                className="input"
                type="number"
                inputMode="decimal"
                aria-label={label}
                value={text}
                min={min}
                max={max}
                step={step}
                disabled={disabled}
                onChange={e => {
                    setText(e.target.value);
                    const n = Number(e.target.value);
                    if (e.target.value !== '' && Number.isFinite(n)) onChange(Math.max(min, max != null ? Math.min(max, n) : n));
                }}
                onBlur={() => { if (text === '' || !Number.isFinite(Number(text))) setText(String(value)); }}
            />
            {suffix && <span className="ro-num__suffix">{suffix}</span>}
        </span>
    );
}

export function Chips({ values, onChange, label, placeholder, upper }: { values: string[]; onChange: (v: string[]) => void; label: string; placeholder?: string; upper?: boolean }) {
    const [text, setText] = useState('');
    const add = () => {
        const v = (upper ? text.toUpperCase() : text).trim();
        if (v && !values.includes(v)) onChange([...values, v]);
        setText('');
    };
    return (
        <div className="input ro-chips">
            {values.map(v => (
                <span key={v} className="ro-chip">
                    {v}
                    <button type="button" className="ro-chip__x" aria-label={`Remove ${v}`} onClick={() => onChange(values.filter(x => x !== v))}><Icon name="close" size={13} /></button>
                </span>
            ))}
            <input
                className="ro-chips__input"
                aria-label={label}
                value={text}
                placeholder={placeholder}
                onChange={e => setText(e.target.value)}
                onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(); }
                    else if (e.key === 'Backspace' && !text && values.length) onChange(values.slice(0, -1));
                }}
                onBlur={add}
            />
        </div>
    );
}

/** Toggle buttons for a fixed set of options (days, shift codes). */
export function ToggleChips<T extends string | number>({ options, values, onChange, label }: {
    options: Array<{ value: T; label: string }>;
    values: T[];
    onChange: (v: T[]) => void;
    label: string;
}) {
    return (
        <div className="ro-toggles" role="group" aria-label={label}>
            {options.map(o => {
                const on = values.includes(o.value);
                return (
                    <button
                        key={String(o.value)}
                        type="button"
                        aria-pressed={on}
                        className={`ro-toggle${on ? ' is-on' : ''}`}
                        onClick={() => onChange(on ? values.filter(v => v !== o.value) : [...values, o.value])}
                    >
                        {o.label}
                    </button>
                );
            })}
        </div>
    );
}

/** Profile photo when there is one; initials if not, or if the photo fails to load. */
export function Avatar({ name, photo }: { name: string; photo?: string }) {
    const [failed, setFailed] = useState(false);
    if (photo && !failed) {
        // eslint-disable-next-line @next/next/no-img-element -- external S3 photo, no image optimisation set up for it
        return <img className="ro-avatar ro-avatar--photo" src={photo} alt="" aria-hidden loading="lazy" onError={() => setFailed(true)} />;
    }
    return <span className="ro-avatar" aria-hidden>{initialsOf(name)}</span>;
}

/** Pick one or more people from a list, with search. */
export function PeoplePicker({ people, value, onChange, label, multiple = true, placeholder = 'Add a person…', disabled }: {
    people: Person[];
    value: string[];
    onChange: (ids: string[]) => void;
    label: string;
    multiple?: boolean;
    placeholder?: string;
    disabled?: boolean;
}) {
    const [open, setOpen] = useState(false);
    const [q, setQ] = useState('');
    const wrap = useRef<HTMLDivElement>(null);
    const listId = useId();
    const byId = useMemo(() => new Map(people.map(p => [p.id, p])), [people]);
    const matches = useMemo(() => {
        const s = q.trim().toLowerCase();
        return people.filter(p => !value.includes(p.id) && (!s || p.name.toLowerCase().includes(s) || p.sub.toLowerCase().includes(s))).slice(0, 40);
    }, [people, q, value]);

    useEffect(() => {
        if (!open) return;
        const close = (e: MouseEvent) => { if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false); };
        document.addEventListener('mousedown', close);
        return () => document.removeEventListener('mousedown', close);
    }, [open]);

    const pick = (id: string) => {
        onChange(multiple ? [...value, id] : [id]);
        setQ('');
        if (!multiple) setOpen(false);
    };

    return (
        <div className={`ro-people${disabled ? ' ro-disabled' : ''}`} ref={wrap}>
            {value.length > 0 && (
                <div className="ro-people__chosen">
                    {value.map(id => {
                        const name = byId.get(id)?.name || 'Unknown person';
                        return (
                            <span key={id} className="ro-person">
                                <Avatar name={name} photo={byId.get(id)?.photo} />
                                <span className="ro-person__name">{name}</span>
                                {!disabled && (
                                    <button type="button" className="ro-chip__x" aria-label={`Remove ${name}`} onClick={() => onChange(value.filter(v => v !== id))}><Icon name="close" size={13} /></button>
                                )}
                            </span>
                        );
                    })}
                </div>
            )}
            {(multiple || value.length === 0) && (
                <div className="ro-people__search">
                    <Icon name="search" className="ro-people__icon" size={16} />
                    <input
                        className="input"
                        role="combobox"
                        aria-expanded={open}
                        aria-controls={listId}
                        aria-label={label}
                        placeholder={people.length ? placeholder : 'No staff loaded'}
                        disabled={disabled || !people.length}
                        value={q}
                        onFocus={() => setOpen(true)}
                        onChange={e => { setQ(e.target.value); setOpen(true); }}
                        onKeyDown={e => {
                            if (e.key === 'Escape') setOpen(false);
                            if (e.key === 'Enter' && matches[0]) { e.preventDefault(); pick(matches[0].id); }
                        }}
                    />
                    {open && (
                        <ul className="ro-people__list" id={listId} role="listbox">
                            {matches.length === 0 && <li className="ro-people__none">No matches</li>}
                            {matches.map(p => (
                                <li key={p.id} role="option" aria-selected={false}>
                                    <button type="button" className="ro-people__opt" onMouseDown={e => e.preventDefault()} onClick={() => pick(p.id)}>
                                        <Avatar name={p.name} photo={p.photo} />
                                        <span className="ro-people__text">
                                            <span className="ro-people__name">{p.name}</span>
                                            {p.sub && <span className="ro-people__sub">{p.sub}</span>}
                                        </span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            )}
        </div>
    );
}

/** Sticky footer bar shown while there are unsaved edits. */
export function SaveBar({ dirty, saving, onSave, onDiscard }: { dirty: boolean; saving: boolean; onSave: () => void; onDiscard: () => void }) {
    if (!dirty && !saving) return null;
    return (
        <div className="ro-savebar" role="region" aria-label="Unsaved changes">
            <span className="ro-savebar__dot" />
            <span className="ro-savebar__text">Unsaved changes</span>
            <button type="button" className="btn btn-secondary btn-sm" onClick={onDiscard} disabled={saving}>Discard</button>
            <button type="button" className="btn btn-primary btn-sm" onClick={onSave} disabled={saving}>{saving ? 'Saving…' : 'Save changes'}</button>
        </div>
    );
}

export function Callout({ icon = 'info', tone = 'info', children }: { icon?: string; tone?: 'info' | 'warn'; children: ReactNode }) {
    return (
        <div className={`ro-callout ro-callout--${tone}`}>
            <Icon name={icon} size={17} />
            <div>{children}</div>
        </div>
    );
}

export function Empty({ icon, title, text, action }: { icon: string; title: string; text?: string; action?: ReactNode }) {
    return (
        <div className="ro-empty">
            <Icon name={icon} size={28} />
            <p className="ro-empty__title">{title}</p>
            {text && <p className="ro-empty__text">{text}</p>}
            {action}
        </div>
    );
}

export function Loading() {
    return (
        <div className="ro-stack" aria-busy="true" aria-label="Loading">
            {[0, 1].map(i => <div key={i} className="skeleton" style={{ height: 150, borderRadius: 12 }} />)}
        </div>
    );
}
