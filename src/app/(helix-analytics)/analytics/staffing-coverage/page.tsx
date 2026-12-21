'use client';

import { useMemo } from 'react';
import StaffBreakdownCard from '@/components/analytics/staff-breakdown/StaffBreakdownCard';
import BillingFinancePage from '@/components/analytics/ugmc-dashboard/billing-finance/BillingFinancePage';
import { parseStaffBreakdowns } from '@/lib/analytics/staff-breakdowns';
import { useAnalytics } from '../AnalyticsProvider';

export default function StaffingCoveragePage() {
    const { data, loading } = useAnalytics();
    const breakdowns = useMemo(() => parseStaffBreakdowns(data), [data]);
    // Nothing is passed when there's no staff data, so the page doesn't keep an empty row for the card.
    const showCard = breakdowns !== null || (loading && !data);
    return (
        <BillingFinancePage
            data={data}
            afterKpis={showCard ? <StaffBreakdownCard breakdowns={breakdowns} loading={loading} /> : undefined}
        />
    );
}
