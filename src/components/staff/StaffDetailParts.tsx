'use client';
/** Building blocks for the staff detail side panel (styles in staff-detail.css). */
import { useState, type ReactNode } from 'react';
import './staff-detail.css';

export function DetailSection({ title, action, note, children }: {
    title: string;
    action?: ReactNode;
    note?: ReactNode;
    children: ReactNode;
}) {
    return (
        <section className="sdp-section">
            <header className="sdp-section__head">
                <h4 className="sdp-section__title">{title}</h4>
                {action}
            </header>
            {note && <p className="sdp-section__note">{note}</p>}
            {children}
        </section>
    );
}

/** A label/value row. Left out entirely when there's nothing to show (no "—"). */
export function DetailRow({ label, value, children }: { label: string; value?: string | null; children?: ReactNode }) {
    const text = (value ?? '').trim();
    if (children === undefined && !text) return null;
    return (
        <div className="sdp-row">
            <dt>{label}</dt>
            <dd>{children ?? <span className="sdp-value">{text}</span>}</dd>
        </div>
    );
}

export function FormField({ label, optional, hint, hintError, full, children }: {
    label: string;
    optional?: boolean;
    hint?: ReactNode;
    hintError?: boolean;
    full?: boolean;
    children: ReactNode;
}) {
    return (
        <div className={`sdp-field${full ? ' sdp-field--full' : ''}`}>
            <span className="sdp-label">
                {label}{optional && <span className="sdp-optional"> (optional)</span>}
            </span>
            {children}
            {hint && <div className={`sdp-hint${hintError ? ' sdp-hint--error' : ''}`}>{hint}</div>}
        </div>
    );
}

/** Profile photo when they have one; initials if not, or if the photo fails to load. */
export function StaffAvatar({ photoUrl, firstName, lastName }: { photoUrl?: string; firstName: string; lastName: string }) {
    const [failed, setFailed] = useState(false);
    const initials = initialsOf(firstName, lastName);
    if (photoUrl && !failed) {
        return (
            // eslint-disable-next-line @next/next/no-img-element -- external S3 photo, no image optimisation set up for it
            <img
                className="sdp-avatar sdp-avatar--photo"
                src={photoUrl}
                alt={`${firstName} ${lastName}`.trim()}
                loading="lazy"
                onError={() => setFailed(true)}
            />
        );
    }
    return <div className="sdp-avatar" aria-hidden>{initials}</div>;
}

export function initialsOf(first: string, last: string): string {
    return `${(first || '').trim().charAt(0)}${(last || '').trim().charAt(0)}`.toUpperCase() || '?';
}

/** "13 Dec 1977 · 48 years" for a YYYY-MM-DD date of birth. */
export function formatDob(dob: string | undefined): string {
    const v = (dob || '').trim();
    if (!v) return '';
    const d = new Date(`${v.slice(0, 10)}T00:00:00`);
    if (Number.isNaN(d.getTime())) return v;
    const now = new Date();
    let age = now.getFullYear() - d.getFullYear();
    if (now.getMonth() < d.getMonth() || (now.getMonth() === d.getMonth() && now.getDate() < d.getDate())) age -= 1;
    const date = d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
    return age >= 0 && age < 130 ? `${date} · ${age} years` : date;
}
