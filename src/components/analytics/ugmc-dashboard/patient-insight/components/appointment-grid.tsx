'use client';

import { useState, useEffect } from 'react';
import DashboardCard from "@/components/analytics/ugmc-dashboard/shared/dashboard-card";
import Text from "@/components/analytics/text";
import { FaCalendar, FaExpandAlt, FaCompressAlt } from "react-icons/fa";
import dynamic from "next/dynamic";
import { BLUE, STATUS, barColumnWidth, chartOptions as themedChart } from "@/components/analytics/ui/analytics-theme";
import ChartCardHeader from "@/components/analytics/ui/ChartCardHeader";
import FullscreenOverlay from "@/components/analytics/fullscreen-overlay";
import { responseMinutes } from "@/lib/analytics/distribution-metrics";

const Chart = dynamic(() => import("react-apexcharts"), { ssr: false });

const MiniDonut = ({ percentage, color }: { percentage: number; color: string }) => {
	const radius = 18;
	const strokeWidth = 3.5;
	const circumference = 2 * Math.PI * radius;
	const strokeDasharray = `${(percentage / 100) * circumference} ${circumference}`;

	return (
		<div className="relative flex items-center justify-center w-[48px] h-[48px]">
			<svg width="48" height="48" viewBox="0 0 48 48">
				<circle cx="24" cy="24" r={radius} fill="none" stroke="rgba(15,23,42,0.08)" strokeWidth={strokeWidth} />
				<circle cx="24" cy="24" r={radius} fill="none" stroke={color} strokeWidth={strokeWidth} strokeDasharray={strokeDasharray} strokeLinecap="round" transform="rotate(-90 24 24)" />
			</svg>
			<span className="absolute font-semibold text-[12px] leading-[100%]" style={{ color: color }}>{percentage}%</span>
		</div>
	);
};

const AppointmentCancellationBreakdown = ({ data }: { data: any }) => {
	const deptRate = (d: any) => {
		const esc = Number(d?.escalation_notifications) || 0;
		const crit = Number(d?.critical_messages_sent) || 0;
		const denom = crit + esc;
		return denom > 0 ? (esc / denom) * 100 : 0;
	};
	const depts = (data?.department_metrics || [])
		.filter((d: any) => {
			const esc = Number(d?.escalation_notifications) || 0;
			const crit = Number(d?.critical_messages_sent) || 0;
			return esc + crit > 0;
		})
		.slice()
		.sort((a: any, b: any) => deptRate(b) - deptRate(a))
		.slice(0, 4);

	return (
		<DashboardCard padding="none" className="flex flex-col gap-4" style={{ padding: 16, height: 380, gridColumn: 'span 4' }}>
			<ChartCardHeader title="Department Escalation Rates" subtitle="Top escalated departments" />
			<div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
				{depts.map((dept: any, index: number) => (
					<div key={index}>
						<div className="flex items-center justify-between min-h-[48px]">
							<Text variant="body-sm-semibold" color="text-primary" className="truncate pr-4">{dept.department_name || 'No department'}</Text>
							<MiniDonut percentage={Math.round(deptRate(dept))} color={STATUS.critical} />
						</div>
						{index < depts.length - 1 && <div className="w-full h-px border-b border-tertiary" style={{ marginTop: 12 }} />}
					</div>
				))}
				{depts.length === 0 && <div className="flex-1 flex items-center justify-center text-sm text-text-secondary">No data available</div>}
			</div>
		</DashboardCard>
	);
};

const shortenRole = (name: string) => {
	if (!name) return '';
	if (name.length > 20) return name.substring(0, 18) + '...';
	return name;
};

const AppointmentCancellationChart = ({ isFullscreen = false, onToggleFullscreen, data, onViewMore }: { isFullscreen?: boolean; onToggleFullscreen?: () => void; data?: any; onViewMore?: () => void }) => {
	const ackMinutes = (role: Record<string, unknown>) =>
		responseMinutes(role, "critical_ack", ["avg_critical_ack_minutes"]) ?? 0;
	const rolesList = [...(data?.role_metrics || [])]
		.filter((d: any) => ackMinutes(d) > 0)
		.sort((a: any, b: any) => ackMinutes(b) - ackMinutes(a))
		.slice(0, 6);
	const chartData = rolesList.map((d: any) => ackMinutes(d));
	const categories = rolesList.map((d: any) => shortenRole(d.role_name));
	const hasChartData = rolesList.length > 0;

	const chartOptions: ApexCharts.ApexOptions = themedChart({
		chart: { type: 'bar', height: isFullscreen ? 450 : 280 },
		// One measure (minutes), so one blue.
		colors: [BLUE[500]],
		stroke: { show: false, width: 0 },
		plotOptions: { bar: { columnWidth: barColumnWidth(categories.length) } },
		xaxis: { categories, labels: { rotate: 0, rotateAlways: false } },
		yaxis: { min: 0, tickAmount: 5, labels: { formatter: (val) => `${val.toFixed(1)}m` } },
		legend: { show: false },
		tooltip: { y: { formatter: (val) => `${val.toFixed(1)} mins` } },
	});

	const chartSeries = [{ name: 'Median acknowledgment time', data: chartData }];

	useEffect(() => {
		if (isFullscreen) document.body.style.overflow = 'hidden';
		else document.body.style.overflow = 'unset';
		return () => { document.body.style.overflow = 'unset'; };
	}, [isFullscreen]);

	const chartContent = (
		<>
			<ChartCardHeader
				title="Average Response Time per Role"
				subtitle="Roles with the longest acknowledgment times for critical messages"
				actions={(
					<>
						{onViewMore && (
							<button
								type="button"
								onClick={onViewMore}
								className="h-7 cursor-pointer whitespace-nowrap rounded-[8px] bg-accent-primary/10 px-2.5 text-xs font-semibold text-accent-primary transition-colors hover:bg-accent-primary/15"
								title="View detailed role metrics"
							>
								View more
							</button>
						)}
						{onToggleFullscreen && (
							<button
								type="button"
								onClick={onToggleFullscreen}
								className="flex size-7 cursor-pointer items-center justify-center rounded-[8px] text-text-secondary transition-colors hover:bg-secondary hover:text-text-primary"
								aria-label={isFullscreen ? 'Close' : 'Expand chart'}
								title={isFullscreen ? 'Close' : 'Expand'}
							>
								{isFullscreen ? <FaCompressAlt size={13} /> : <FaExpandAlt size={13} />}
							</button>
						)}
					</>
				)}
			/>
			<div className="flex-1 w-full min-h-0">
				{hasChartData ? (
					<Chart options={chartOptions} series={chartSeries} type="bar" height={isFullscreen ? 450 : 280} width="100%" />
				) : (
					<div className="flex h-full min-h-[200px] items-center justify-center text-sm text-text-secondary">
						No per-role acknowledgment data for this period.
					</div>
				)}
			</div>
		</>
	);

	if (isFullscreen) {
		return (
			<FullscreenOverlay onClose={() => onToggleFullscreen?.()}>
				<div className="bg-primary rounded-[14px] w-full max-w-6xl max-h-[90vh] overflow-auto flex flex-col gap-4" style={{ padding: 24 }}>{chartContent}</div>
			</FullscreenOverlay>
		);
	}

	return (
		<DashboardCard padding="none" className="flex flex-col gap-4" style={{ padding: 16, height: 380, gridColumn: 'span 8' }}>{chartContent}</DashboardCard>
	);
};

const AppointmentGrid = ({ data, onViewMoreRoles }: { data: any; onViewMoreRoles?: () => void }) => {
	const [isFullscreen, setIsFullscreen] = useState(false);

	return (
		<>
			<div style={{ display: 'grid', gridTemplateColumns: 'repeat(12, 1fr)', gap: 16 }}>
				<AppointmentCancellationBreakdown data={data} />
				<AppointmentCancellationChart isFullscreen={isFullscreen} onToggleFullscreen={() => setIsFullscreen(!isFullscreen)} data={data} onViewMore={onViewMoreRoles} />
			</div>
			{isFullscreen && <AppointmentCancellationChart isFullscreen={isFullscreen} onToggleFullscreen={() => setIsFullscreen(!isFullscreen)} data={data} onViewMore={onViewMoreRoles} />}
		</>
	);
};

export default AppointmentGrid;
