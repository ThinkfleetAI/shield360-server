"use client";

// SHIELD: unified explore — the side panel's Request tab: the trace a row
// belongs to as a waterfall, beside every log line written during it. A log
// line written outside any traced request shows the lines its service wrote
// around it instead. Each line and span opens its own record.

import Link from "next/link";
import { ExternalLink } from "lucide-react";
import getMessage from "@/constants/messages";
import { TracePreview } from "@/components/(playground)/detail-panel/record-panels";
import type { DetailPanelTab } from "@/components/(playground)/detail-panel/detail-side-panel";
import TraceLogsPanel from "@/components/(playground)/observability/trace-logs-panel";
import LogContext from "@/components/(playground)/logs/log-context";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";

/** Spans the waterfall draws before pointing to the full trace. */
export const REQUEST_WATERFALL_SPANS = 300;

const HEX_ID = /^[0-9a-fA-F]{1,64}$/;
const ZERO_ID = /^0+$/;
const idOf = (value: unknown) => (typeof value === "string" && HEX_ID.test(value) && !ZERO_ID.test(value) ? value : null);

type RequestRecord = Record<string, unknown>;

/** The trace and span a record names, when it names real ones. */
export function requestIdsOf(record: RequestRecord): { traceId: string | null; spanId: string | null } {
	return { traceId: idOf(record.TraceId), spanId: idOf(record.SpanId) };
}

export function RequestView({ kind, record }: { kind: "log" | "span"; record: RequestRecord }) {
	const m = getMessage();
	const inWorkspace = useWorkspaceHref();
	const { traceId, spanId } = requestIdsOf(record);
	const around = typeof record.Timestamp === "string" ? record.Timestamp : null;

	if (!traceId) {
		if (kind === "log" && record.rowId) {
			return (
				<div className="flex flex-col gap-2 py-2">
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.EXPLORE_PANEL_SURROUNDING}</p>
					<LogContext rowId={String(record.rowId)} record={record as Parameters<typeof LogContext>[0]["record"]} />
				</div>
			);
		}
		return <p className="py-3 text-xs text-stone-500 dark:text-stone-400">{m.DETAIL_PANEL_NO_TRACE}</p>;
	}

	const traceHref = spanId ? inWorkspace(`/telemetry/traces/${encodeURIComponent(spanId)}?traceId=${encodeURIComponent(traceId)}`) : null;
	return (
		// Side by side once the panel is wide enough for both; stacked below that.
		<div className="@container py-2" data-testid="explore-request-view">
		<div className="grid grid-cols-1 gap-3 @xl:grid-cols-2">
			<section aria-label={m.EXPLORE_PANEL_WATERFALL} className="min-w-0">
				<div className="mb-1 flex items-center justify-between gap-2">
					<h3 className="text-xs font-medium text-stone-600 dark:text-stone-300">{m.EXPLORE_PANEL_WATERFALL}</h3>
					{traceHref ? (
						<Link href={traceHref} className="inline-flex items-center gap-1 text-xs text-primary underline-offset-2 hover:underline">
							{m.EXPLORE_PANEL_OPEN_TRACE}
							<ExternalLink className="h-3 w-3" aria-hidden />
						</Link>
					) : null}
				</div>
				{spanId ? <TracePreview spanId={spanId} traceId={traceId} activeSpanId={spanId} limit={REQUEST_WATERFALL_SPANS} /> : <p className="text-xs text-stone-500">{m.DETAIL_PANEL_TRACE_EMPTY}</p>}
			</section>
			<section aria-label={m.EXPLORE_PANEL_TRACE_LOGS} className="min-w-0">
				<h3 className="mb-1 text-xs font-medium text-stone-600 dark:text-stone-300">{m.EXPLORE_PANEL_TRACE_LOGS}</h3>
				<TraceLogsPanel traceId={traceId} spanId={kind === "span" ? spanId : null} around={around} />
			</section>
		</div>
		</div>
	);
}

/** The Request tab, first in the panel of a log line or a span. */
export function requestPanelTab(kind: "log" | "span", record: RequestRecord): DetailPanelTab {
	return { id: "request", label: getMessage().EXPLORE_PANEL_TAB_REQUEST, content: <RequestView kind={kind} record={record} /> };
}
