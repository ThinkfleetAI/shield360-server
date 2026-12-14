"use client";

import { Info } from "lucide-react";
import getMessage from "@/constants/messages";
import { useRootStore } from "@/store";
import { getFilterDetails } from "@/selectors/filter";
import { getCurrentProjectEnvironment } from "@/selectors/project";
import {
	useSignalCapabilities,
	type Signal,
} from "@/utils/hooks/useSignalCapabilities";
import { retentionNoticeFor } from "./retention";

/** How long the bound source keeps `signal`'s raw rows, when it says. */
export function useRawTelemetryRetentionMs(signal: Signal = "traces"): number | undefined {
	const environment = useRootStore(getCurrentProjectEnvironment);
	const { capabilities } = useSignalCapabilities(environment || undefined);
	return capabilities?.[signal]?.capabilities?.retentionMs ?? undefined;
}

/**
 * SHIELD: on a page that reads raw telemetry, says when the selected range
 * reaches further back than the rows are kept, instead of showing 30 days of
 * data under a "3M" label. Renders nothing otherwise.
 */
export default function RawTelemetryRetentionNotice({
	signal = "traces",
	className = "",
}: {
	signal?: Signal;
	className?: string;
}) {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const retentionMs = useRawTelemetryRetentionMs(signal);
	const notice = retentionNoticeFor(filter.timeLimit, retentionMs);
	if (!notice) return null;

	return (
		<div
			role="status"
			className={`flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-200 ${className}`}
		>
			<Info className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
			<span>
				{notice.kind === "preset"
					? m.RAW_TELEMETRY_RETENTION_NOTICE(notice.days)
					: m.RAW_TELEMETRY_RETENTION_NOTICE_CUSTOM(notice.days)}
			</span>
		</div>
	);
}
