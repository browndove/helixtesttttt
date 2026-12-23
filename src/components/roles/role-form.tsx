'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { Icon } from '@/components/scheduling/roster-ui';
import './roles.css';

/**
 * The shell and rows of the Roles page's dialogs (add, edit, remove): a header with the two
 * steps, a scrolling body, and the actions in a footer that stays put. The fields and what
 * they save stay in the page.
 */

const STEPS = ['Basic info', 'Escalation'];

export function RoleDialog({ icon, title, subtitle, step, tone, width = 600, onClose, footer, children }: {
    icon: string;
    title: ReactNode;
    subtitle?: ReactNode;
    /** 1 or 2 shows the steps; left out for a one-step dialog. */
    step?: number;
    tone?: 'danger';
    width?: number;
    onClose: () => void;
    footer: ReactNode;
    children: ReactNode;
}) {
    const ref = useRef<HTMLDivElement>(null);
    // Keyboard users start inside the dialog, not behind it.
    useEffect(() => { ref.current?.focus(); }, []);
    return (
        <div className="rl-modal">
            <div ref={ref} className={`rl-dialog fade-in${tone ? ` rl-dialog--${tone}` : ''}`} style={{ width: `min(${width}px, 100%)` }} role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined} tabIndex={-1}>
                <header className="rl-dialog__head">
                    <div className="rl-dialog__title">
                        <span className="sd-panel__icon"><Icon name={icon} size={20} /></span>
                        <div className="rl-dialog__text">
                            <h3>{title}</h3>
                            {subtitle && <p>{subtitle}</p>}
                        </div>
                        <button type="button" className="btn btn-ghost btn-xs ro-icon-btn rl-detail__close" aria-label="Close" title="Close" onClick={onClose}>
                            <Icon name="close" size={18} />
                        </button>
                    </div>
                    {step != null && (
                        <ol className="rl-steps" aria-label="Steps">
                            {STEPS.map((label, i) => {
                                const n = i + 1;
                                return (
                                    <li key={label} className={`rl-stepdot${step === n ? ' is-on' : ''}${step > n ? ' is-done' : ''}`} aria-current={step === n ? 'step' : undefined}>
                                        <span className="rl-stepdot__num">{step > n ? <Icon name="check" size={14} /> : n}</span>
                                        <span className="rl-stepdot__label">{label}</span>
                                    </li>
                                );
                            })}
                        </ol>
                    )}
                </header>
                <div className="rl-dialog__body">{children}</div>
                <footer className="rl-dialog__foot">{footer}</footer>
            </div>
        </div>
    );
}

/** A labelled field; `aside` sits on the label's line (a character count). */
export function Field({ label, aside, hint, children }: { label: ReactNode; aside?: ReactNode; hint?: ReactNode; children: ReactNode }) {
    return (
        <div className="rl-field">
            <div className="rl-field__label">
                <span className="label">{label}</span>
                {aside && <span className="rl-field__aside">{aside}</span>}
            </div>
            {children}
            {hint && <div className="rl-field__hint">{hint}</div>}
        </div>
    );
}

/** Switch rows that belong together, in one bordered list. */
export function OptionList({ title, children }: { title?: ReactNode; children: ReactNode }) {
    return (
        <div className="rl-optgroup">
            {title && <div className="sd-block__head"><h4>{title}</h4></div>}
            <div className="rl-opts">{children}</div>
        </div>
    );
}

/** One setting: icon, name and what it does, its switch; `children` show under it while it is on. */
export function OptionRow({ icon, title, text, tone = 'plain', on, tag, control, children }: {
    icon: string;
    title: ReactNode;
    text: ReactNode;
    tone?: 'plain' | 'crit' | 'info';
    on: boolean;
    tag?: ReactNode;
    control: ReactNode;
    children?: ReactNode;
}) {
    return (
        <div className={`rl-opt rl-opt--${tone}${on ? ' is-on' : ''}`}>
            <div className="rl-opt__main">
                <span className="rl-opt__icon"><Icon name={icon} size={18} /></span>
                <div className="rl-opt__text">
                    <div className="rl-opt__title">{title}{tag}</div>
                    <div className="rl-opt__desc">{text}</div>
                </div>
                <div className="rl-opt__control">{control}</div>
            </div>
            {children && <div className="rl-opt__more">{children}</div>}
        </div>
    );
}
