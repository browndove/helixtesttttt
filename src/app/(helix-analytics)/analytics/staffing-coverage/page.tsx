'use client';

import StaffBreakdownCard from '@/components/analytics/staff-breakdown/StaffBreakdownCard';
import BillingFinancePage from '@/components/analytics/ugmc-dashboard/billing-finance/BillingFinancePage';
import { useAnalytics } from '../AnalyticsProvider';

export default function StaffingCoveragePage() {
    const { data } = useAnalytics();
    return <BillingFinancePage data={data} afterKpis={<StaffBreakdownCard data={data} />} />;
}
