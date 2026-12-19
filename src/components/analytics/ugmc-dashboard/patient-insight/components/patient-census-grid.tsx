'use client';

import { useState, useEffect, useMemo } from 'react';
import DashboardCard from "@/components/analytics/ugmc-dashboard/shared/dashboard-card";
import Text from "@/components/analytics/text";
import dynamic from "next/dynamic";
import { FaTriangleExclamation } from "react-icons/fa6";
import { RiExpandDiagonalLine } from "react-icons/ri";
import { GrContract } from "react-icons/gr";
import { BLUE, SERIES, STATUS, chartOptions as themedChart } from "@/components/analytics/ui/analytics-theme";
import ChartCardHeader from "@/components/analytics/ui/ChartCardHeader";
import FullscreenOverlay from "@/components/analytics/fullscreen-overlay";
import clsx from "clsx";
import { buildNiceYAxisScale } from "@/lib/analytics/nice-chart-axis";
import { fillDailyMessageVolumePeriod, fillDailyMessageVolumeRange } from "@/lib/analytics/daily-volume";

const Chart = dynamic(() => import("react-apexcharts"), { ssr: false });

type MessageVolumeTab = 'all' | 'critical' | 'standard';

const MESSAGE_TABS: { id: MessageVolumeTab; label: string }[] = [
	{ id: 'all', label: 'All' },
	{ id: 'critical', label: 'Critical' },
	{ id: 'standard', label: 'Standard' },
];

const AlertIcon = () => (
	<div className="w-[32px] h-[32px] flex items-center justify-center rounded-full bg-accent-red/10">
		<FaTriangleExclamation className="text-accent-red w-[18px] h-[18px]" />
	</div>
);

const PatientSatisfactionScore = ({ data }: { data: any }) => {
	const satisfactionData = useMemo(
		() => [
			{ label: 'Active Users', percentage: data?.active_users_rate_percent || 0, color: SERIES[0], scoreRange: 'Of total staff' },
			{ label: 'Critical Msgs', percentage: data?.critical_messages_rate_percent || 0, color: SERIES[1], scoreRange: 'Of total messages' },
			{ label: 'Role Coverage', percentage: data?.role_fill_rate_percent || 0, color: SERIES[2], scoreRange: 'Of required roles' },
		],
		[
			data?.critical_messages_rate_percent,
			data?.role_fill_rate_percent,
			data?.active_users_rate_percent,
		]
	);

	const radius = 90;
	const strokeWidth = 45;
	const circumference = Math.PI * radius;

	const targetScore = data?.escalation_rate_percent || 0;
	const animatedScore = targetScore;
	const animatedArc = Math.min(1, Math.max(0, targetScore / 100));
	const animatedBars = satisfactionData.map(item => item.percentage);

	return (
		<DashboardCard padding="none" className="flex flex-col gap-4" style={{ padding: 16, height: 440, gridColumn: 'span 4' }}>
			<ChartCardHeader title="Escalation Overview" subtitle="Summary profile" />
			<div className="flex justify-center items-center relative h-[180px]">
				<svg width="240" height="140" viewBox="0 0 240 140">
					<path d="M 30 120 A 90 90 0 0 1 210 120" fill="none" stroke="rgba(15,23,42,0.06)" strokeWidth={strokeWidth} strokeLinecap="butt" />
					<path d="M 30 120 A 90 90 0 0 1 210 120" fill="none" stroke={STATUS.critical} strokeWidth={strokeWidth} strokeLinecap="butt" strokeDasharray={`${circumference * animatedArc} ${circumference}`} style={{ transition: 'stroke-dasharray 0.6s ease-out' }} />
				</svg>
				<div className="absolute top-[85px] flex flex-col items-center">
					<AlertIcon />
					<span className="font-bold text-[24px] leading-[100%] text-accent-red tabular-nums" style={{ marginTop: 8 }}>{animatedScore.toFixed(1)}%</span>
					<span className="font-semibold text-[12px] leading-[100%] text-text-secondary" style={{ marginTop: 4 }}>Escalation Rate</span>
				</div>
			</div>
			<div style={{ display: 'flex', flexDirection: 'column', gap: 16, marginTop: 16 }}>
				{satisfactionData.map((item, index) => (
					<div key={index} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
						<div className="flex items-center justify-between">
							<div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
								<div className="w-2 h-2 rounded-full" style={{ backgroundColor: item.color }} />
								<span className="font-medium text-[12px] leading-[100%] text-text-secondary">{item.label}</span>
							</div>
							<div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
								<span className="font-semibold text-[12px] leading-[100%] tabular-nums text-text-primary">{Math.round(animatedBars[index])}%</span>
								<span className="font-medium text-[12px] leading-[100%] text-text-tertiary">{item.scoreRange}</span>
							</div>
						</div>
						<div className="w-full h-[6px] rounded-full" style={{ backgroundColor: 'rgba(15,23,42,0.06)' }}>
							<div className="h-full rounded-full transition-[width] duration-500 ease-out" style={{ width: `${Math.min(100, animatedBars[index])}%`, backgroundColor: item.color }} />
						</div>
					</div>
				))}
			</div>
		</DashboardCard>
	);
};

const PatientCensusChart = ({ isFullscreen = false, onToggleFullscreen, data }: { isFullscreen?: boolean; onToggleFullscreen?: () => void; data?: any }) => {
	const [activeTab, setActiveTab] = useState<MessageVolumeTab>('all');

	const dailyVolume = useMemo(() => {
		const raw = Array.isArray(data?.daily_message_volume) ? data.daily_message_volume : [];
		const from =
			typeof data?.daily_message_volume_from === "string" ? data.daily_message_volume_from : null;
		const to = typeof data?.daily_message_volume_to === "string" ? data.daily_message_volume_to : null;
		if (from && to) return fillDailyMessageVolumeRange(raw, from, to);
		const windowDays = Number(data?.daily_message_volume_window_days);
		return fillDailyMessageVolumePeriod(
			raw,
			Number.isFinite(windowDays) && windowDays > 0 ? windowDays : 7
		);
	}, [
		data?.daily_message_volume,
		data?.daily_message_volume_from,
		data?.daily_message_volume_to,
		data?.daily_message_volume_window_days,
	]);

	const categories = useMemo(
		() =>
			dailyVolume.map((d: { day: string }) =>
				new Date(`${d.day}T00:00:00`).toLocaleDateString('en-US', {
					month: 'short',
					day: 'numeric',
				})
			),
		[dailyVolume]
	);

	const seriesData = useMemo(() => {
		if (activeTab === 'critical') {
			return dailyVolume.map((d: { critical_messages: number }) => Number(d.critical_messages) || 0);
		}
		if (activeTab === 'standard') {
			return dailyVolume.map((d: { standard_messages: number }) => Number(d.standard_messages) || 0);
		}
		return dailyVolume.map((d: { total_messages: number }) => Number(d.total_messages) || 0);
	}, [dailyVolume, activeTab]);

	const yAxisScale = useMemo(() => {
		const maxVal = Math.max(...seriesData, 0);
		return buildNiceYAxisScale(maxVal, 5);
	}, [seriesData]);

	const showMarkers = seriesData.length > 0 && seriesData.length <= 31;

	const chartOptions: ApexCharts.ApexOptions = useMemo(
		() => themedChart({
			chart: { type: 'area' },
			// One measure, one blue: a 2px line over a light solid fill.
			colors: [BLUE[500]],
			fill: { type: 'solid', opacity: 0.1 },
			stroke: { curve: 'smooth', width: 2 },
			markers: {
				size: showMarkers ? 3 : 0,
				colors: [BLUE[500]],
				strokeColors: '#fff',
				strokeWidth: 2,
				hover: { size: 6 },
			},
			grid: { padding: { left: 8, right: 12, top: 4, bottom: 0 } },
			xaxis: {
				categories,
				tickAmount: Math.min(6, Math.max(categories.length - 1, 1)),
				labels: { rotate: 0, rotateAlways: false, hideOverlappingLabels: true },
			},
			yaxis: {
				min: 0,
				max: yAxisScale.max,
				tickAmount: yAxisScale.tickAmount,
				forceNiceScale: false,
				decimalsInFloat: 0,
				labels: {
					formatter: (val) => {
						const step = yAxisScale.step;
						const snapped = Math.round(val / step) * step;
						if (snapped > yAxisScale.max || Math.abs(val - snapped) > step * 0.01) {
							return '';
						}
						return snapped.toLocaleString();
					},
				},
			},
			legend: { show: false },
			tooltip: {
				x: {
					formatter: (_val, opts) => {
						const row = dailyVolume[opts?.dataPointIndex ?? 0];
						if (!row?.day) return String(_val ?? '');
						return new Date(`${row.day}T00:00:00`).toLocaleDateString('en-US', {
							month: 'short',
							day: 'numeric',
							year: 'numeric',
						});
					},
				},
				y: { formatter: (val) => `${Math.round(val).toLocaleString()} messages` },
			},
		}),
		[categories, yAxisScale, dailyVolume, showMarkers]
	);

	const chartSeries = [{ name: 'Messages', data: seriesData }];
	const chartHeight = isFullscreen ? 500 : 340;

	useEffect(() => {
		if (isFullscreen) document.body.style.overflow = 'hidden';
		else document.body.style.overflow = 'unset';
		return () => { document.body.style.overflow = 'unset'; };
	}, [isFullscreen]);

	const chartContent = (
		<>
			<ChartCardHeader
				title="Message Volume"
				subtitle={<>All departments · {data?.window_days ? `Last ${data.window_days} days` : 'Daily breakdown'}</>}
				actions={(
					<>
						<div className="flex items-center gap-0.5 rounded-[8px] bg-tertiary p-0.5" role="tablist" aria-label="Message type">
							{MESSAGE_TABS.map((tab) => (
								<button
									key={tab.id}
									type="button"
									role="tab"
									aria-selected={activeTab === tab.id}
									onClick={() => setActiveTab(tab.id)}
									className={clsx(
										'h-6 rounded-[6px] border-none cursor-pointer px-2.5 text-[12px] font-semibold leading-none transition-colors',
										activeTab === tab.id
											? 'bg-primary text-text-primary shadow-sm'
											: 'bg-transparent text-text-secondary hover:text-text-primary'
									)}
								>
									{tab.label}
								</button>
							))}
						</div>
						{onToggleFullscreen && (
							<button
								type="button"
								onClick={onToggleFullscreen}
								className="flex size-7 items-center justify-center rounded-[8px] text-text-secondary cursor-pointer hover:bg-secondary hover:text-text-primary transition-colors"
								aria-label={isFullscreen ? 'Exit fullscreen' : 'Expand chart'}
							>
								{isFullscreen ? <GrContract className="size-3.5" /> : <RiExpandDiagonalLine className="size-4" />}
							</button>
						)}
					</>
				)}
			/>
			<div className="flex-1 w-full min-h-0">
				{dailyVolume.length > 0 ? (
					<Chart options={chartOptions} series={chartSeries} type="area" height={chartHeight} width="100%" />
				) : (
					<div className="flex h-full min-h-[280px] items-center justify-center rounded-[12px] bg-tertiary/40">
						<Text variant="body-sm" color="text-secondary">
							No message volume data for this period.
						</Text>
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
		<DashboardCard padding="none" className="flex flex-col gap-4" style={{ padding: 16, height: 440, gridColumn: 'span 8' }}>{chartContent}</DashboardCard>
	);
};

const PatientCensusGrid = ({ data }: { data: any }) => {
	const [isFullscreen, setIsFullscreen] = useState(false);

	return (
		<>
			<div style={{ display: 'grid', gridTemplateColumns: 'repeat(12, 1fr)', gap: 16 }}>
				<PatientCensusChart isFullscreen={isFullscreen} onToggleFullscreen={() => setIsFullscreen(!isFullscreen)} data={data} />
				<PatientSatisfactionScore data={data} />
			</div>
			{isFullscreen && <PatientCensusChart isFullscreen={isFullscreen} onToggleFullscreen={() => setIsFullscreen(!isFullscreen)} data={data} />}
		</>
	);
};

export default PatientCensusGrid;
