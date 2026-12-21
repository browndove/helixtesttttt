/**
 * Admin portal sidebar. `clinical` items are hidden for Scheduling-only facilities
 * (no patients, beds, escalations, messaging or clinical tools there). `scheduling` items are
 * hidden when a Full Helix facility has scheduling turned off.
 */
const navSections = [
    {
        title: 'Setup',
        items: [
            { icon: 'home', label: 'Home', href: '/home' },
            { icon: 'domain', label: 'Department & Units', href: '/departments' },
            { icon: 'bed', label: 'Beds', href: '/beds', clinical: true },
            { icon: 'badge', label: 'Roles', href: '/roles' },
            { icon: 'notifications_active', label: 'Escalation Config', href: '/escalation', clinical: true },
            { icon: 'groups', label: 'Staff Management', href: '/staff' },
            { icon: 'folder_open', label: 'Resources', href: '/resources' },
            { icon: 'event_note', label: 'Scheduling', href: '/scheduling', scheduling: true },
            { icon: 'personal_injury', label: 'Patients', href: '/patients', clinical: true },
            { icon: 'folder_shared', label: 'Patient List Folders', href: '/patient-list', clinical: true },
            { icon: 'diversity_3', label: 'Provider Teams', href: '/provider-teams', clinical: true },
            { icon: 'forum', label: 'External communication', href: '/external-communication', clinical: true },
        ],
    },
    {
        title: 'Monitoring',
        items: [
            { icon: 'history', label: 'Audit Log', href: '/audit-log' },
            { icon: 'insights', label: 'Analytics', href: '/analytics' },
        ],
    },
];

/** Sidebar inside the Analytics section (its own pages, separate from the admin portal nav). */
export const analyticsNavSections = [
    {
        title: 'Analytics',
        items: [
            { icon: 'dashboard', label: 'Usage Summary', href: '/analytics' },
            { icon: 'speed', label: 'Response Performance', href: '/analytics/response-performance' },
            { icon: 'badge', label: 'Staffing & Coverage', href: '/analytics/staffing-coverage' },
            { icon: 'swap_horiz', label: 'Transfer Insight', href: '/analytics/transfers' },
            { icon: 'call', label: 'Call Insight', href: '/analytics/calls' },
        ],
    },
];

export default navSections;
