'use client';

import { staffRecordFrom } from '@/lib/staff-workstations';
import { DetailRow, DetailSection } from '@/components/staff/StaffDetailParts';

/**
 * "How they joined" section on staff detail: how the person joined and the details they gave
 * (from GET /staff/{id}, loaded by the panel). The `signup` object only exists for people who
 * used the self-join form. Rows with nothing to show are left out.
 */

type SignupInfo = {
    source: string;
    outcome: string;
    requestedAt: string;
    completedAt: string;
    emailVerifiedAt: string;
    departmentGiven: string;
    departments: string[];
    jobCategory: string;
    jobType: string;
};

const SOURCE_LABELS: Record<string, string> = {
    admin_created: 'Added by an admin',
    directory: 'From a staff list upload',
    self_join: 'Signed up in the app',
};

const OUTCOME_LABELS: Record<string, string> = {
    verify_identity: 'Already on the staff list, confirmed with an emailed code',
    pending_approval: 'New to the facility, approved by an admin',
};

const JOB_CATEGORY_LABELS: Record<string, string> = { clinical: 'Clinical', non_clinical: 'Non-clinical' };
const JOB_TYPE_LABELS: Record<string, string> = { permanent: 'Permanent', temporary: 'Temporary' };

function rec(v: unknown): Record<string, unknown> | null {
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function str(v: unknown): string {
    return typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
}

function nameOf(v: unknown): string {
    const r = rec(v);
    return r ? str(r.name || r.department_name || r.title) : str(v);
}

function parseSignupInfo(raw: unknown): SignupInfo {
    const r = staffRecordFrom(raw);
    const signup = rec(r.signup) || {};
    return {
        source: str(r.source),
        outcome: str(signup.outcome),
        requestedAt: str(signup.requested_at),
        completedAt: str(signup.completed_at),
        emailVerifiedAt: str(signup.email_verified_at),
        departmentGiven: str(signup.department_name),
        departments: (Array.isArray(r.departments) ? r.departments : []).map(nameOf).filter(Boolean),
        jobCategory: str(r.job_category),
        jobType: str(r.job_type),
    };
}

function formatDate(iso: string, withTime = false): string {
    if (!iso) return '';
    const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
    });
}

const normalize = (s: string) => s.trim().toLowerCase();

/** `record` is the GET /staff/{id} body: undefined while loading, null if it failed. */
export default function StaffSignupCard({ record }: { record: unknown }) {
    if (record === undefined || record === null) return null;
    const info = parseSignupInfo(record);
    const departmentMismatch = Boolean(
        info.departmentGiven
        && !info.departments.some(d => normalize(d) === normalize(info.departmentGiven)),
    );
    const emailChecked = info.outcome
        ? info.emailVerifiedAt
            ? `Yes, ${formatDate(info.emailVerifiedAt, true)}`
            : info.outcome === 'verify_identity' ? 'Yes, with the emailed code' : 'Not yet'
        : '';

    return (
        <DetailSection title="How they joined">
            <dl className="sdp-rows">
                <DetailRow label="Joined by" value={SOURCE_LABELS[info.source] || info.source} />
                <DetailRow label="How it was checked" value={OUTCOME_LABELS[info.outcome] || info.outcome} />
                <DetailRow label="Asked to join" value={formatDate(info.requestedAt, true)} />
                <DetailRow
                    label={info.outcome === 'pending_approval' ? 'Approved on' : 'Confirmed on'}
                    value={formatDate(info.completedAt, true)}
                />
                <DetailRow label="Email checked" value={emailChecked} />
                {info.departmentGiven && (
                    <DetailRow label="Department typed">
                        <span className="sdp-value">
                            {info.departmentGiven}
                            {departmentMismatch && (
                                <span
                                    className="sdp-chip sdp-chip--warn"
                                    style={{ marginLeft: 6 }}
                                    title="The department they typed at signup is different from the one they were put in. Check they were matched to the right person."
                                >
                                    {info.departments.length ? `Put in ${info.departments.join(', ')}` : 'No department'}
                                </span>
                            )}
                        </span>
                    </DetailRow>
                )}
                <DetailRow label="Job category" value={JOB_CATEGORY_LABELS[info.jobCategory] || info.jobCategory} />
                <DetailRow label="Job type" value={JOB_TYPE_LABELS[info.jobType] || info.jobType} />
            </dl>
        </DetailSection>
    );
}
