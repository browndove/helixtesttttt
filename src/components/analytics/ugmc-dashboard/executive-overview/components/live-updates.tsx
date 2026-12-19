'use client';

import { useMemo } from "react";
import Text from "@/components/analytics/text";
import { HiOutlineBellAlert, HiOutlineClock, HiOutlineEnvelopeOpen, HiOutlineChartBar, HiOutlinePhone } from "react-icons/hi2";
import ChartCardHeader from "@/components/analytics/ui/ChartCardHeader";
import {
    formatMinutes,
    pickTypicalMinutes,
    resolveCriticalAckMinutes,
    resolveReadMinutes,
} from "@/lib/analytics/distribution-metrics";

const infoText = "Median response and acknowledgment times for critical and non-critical messages.";

export interface ResponseTimesData {
    avg_critical_ack_minutes: number;
    avg_first_read_minutes_all: number;
    avg_first_read_minutes_critical: number;
    avg_first_read_minutes_non_critical: number;
    total_calls_made?: number;
}

interface LiveUpdatesProps {
    responseTimes?: ResponseTimesData | Record<string, unknown>;
}

function fmtMin(minutes: number | null | undefined): string {
    if (minutes == null) return "—";
    return formatMinutes(minutes);
}

const LiveUpdates = ({ responseTimes }: LiveUpdatesProps) => {
    const root = responseTimes as Record<string, unknown> | undefined;
    const ackTypical = pickTypicalMinutes(resolveCriticalAckMinutes(root));
    const readCriticalTypical = pickTypicalMinutes(resolveReadMinutes(root, "critical"));
    const readStandardTypical = pickTypicalMinutes(resolveReadMinutes(root, "standard"));
    const readAllTypical = pickTypicalMinutes(resolveReadMinutes(root, "all"));
    const calls = Number(responseTimes?.total_calls_made ?? 0);

    const items = useMemo(() => [
        { label: "Critical ack time", value: fmtMin(ackTypical), Icon: HiOutlineBellAlert },
        { label: "Critical read time", value: fmtMin(readCriticalTypical), Icon: HiOutlineClock },
        { label: "Non-critical read time", value: fmtMin(readStandardTypical), Icon: HiOutlineEnvelopeOpen },
        { label: "Overall read time", value: fmtMin(readAllTypical), Icon: HiOutlineChartBar },
        { label: "Total calls made", value: (Number.isFinite(calls) ? calls : 0).toLocaleString(), Icon: HiOutlinePhone },
    ], [ackTypical, readCriticalTypical, readStandardTypical, readAllTypical, calls]);

    return (
        <div className="flex w-full flex-col overflow-hidden rounded-[14px] border border-[rgba(15,23,42,0.08)] bg-primary p-4">
            <ChartCardHeader title="Response Times" subtitle="Median acknowledgment & read times" infoText={infoText} />

            <div className="mt-2 flex flex-col">
                {items.map(({ label, value, Icon }, index) => (
                    <div
                        key={label}
                        className={index < items.length - 1 ? "border-b border-[rgba(15,23,42,0.06)] py-2.5" : "py-2.5"}
                    >
                        <div className="flex items-center gap-2.5">
                            <div className="flex size-[30px] shrink-0 items-center justify-center rounded-[8px] bg-[rgba(41,128,211,0.1)]">
                                <Icon className="h-4 w-4 text-[#2980d3]" aria-hidden />
                            </div>
                            <Text variant="body-sm" color="text-secondary" className="min-w-0 flex-1 truncate">
                                {label}
                            </Text>
                            <Text variant="body-sm-semibold" color="text-primary" className="shrink-0 tabular-nums">
                                {value}
                            </Text>
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
};

export default LiveUpdates;
