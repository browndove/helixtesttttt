"use client";

import * as React from "react";
import AnalyticsKpiCard from "@/components/analytics/ui/AnalyticsKpiCard";

type TransferStatCardProps = {
    title: string;
    description: string;
    icon: React.ReactNode;
};

/** Placeholder transfer stat (no value yet): the shared Analytics KPI card showing a dash. */
const TransferStatCard: React.FC<TransferStatCardProps> = ({ title, description, icon }) => (
    <AnalyticsKpiCard label={title} value="—" subtitle={description} icon={icon} />
);

export default TransferStatCard;
