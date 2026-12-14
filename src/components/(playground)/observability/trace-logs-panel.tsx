"use client";

// SHIELD: application logs — the logs written inside a trace, or inside the
// span that is open, as a tab of the trace view. Read through the Logs list
// route (logs.read, the project's own database), narrowed by TraceId/SpanId
// over a window around the span, oldest first so they read as a story.
// SHIELD: log stream — one stream: scrolling down reads the next page from the
// newest line held (by cursor), until the window ends.

import { useCallback, useState } from "react";
import Link from "next/link";
import { ExternalLink } from "lucide-react";
import getMessage from "@/constants/messages";
import { logDetailHref, traceLogsHref, traceLogsWindow } from "@/lib/platform/logs/links";
import LogStream from "@/components/(playground)/logs/log-stream";
import { useLogStream, type LogPage, type LogPageRequest } from "@/components/(playground)/logs/use-log-stream";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";

/** Logs read per page. */
export const TRACE_LOGS_LIMIT = 50;

type LogRow = {
	[key: string]: unknown;
	rowId?: string;
	streamCursor?: string;
	Timestamp?: string;
	SeverityText?: string;
	SeverityNumber?: number;
	ServiceName?: string;
	Body?: string;
	SpanId?: string;
	TraceId?: string;
};

export function traceLogsRequest(traceId: string, spanId: string | null, around?: string | null) {
	const { start, end } = traceLogsWindow(around);
	return {
		timeLimit: { start: start.toISOString(), end: end.toISOString(), type: "CUSTOM" },
		limit: TRACE_LOGS_LIMIT,
		offset: 0,
		sorting: { type: "Timestamp", direction: "asc" },
		selectedConfig: { traceIds: [traceId], ...(spanId ? { spanIds: [spanId] } : {}) },
	};
}

async function readTraceLogs(body: Record<string, unknown>, signal: AbortSignal): Promise<LogRow[]> {
	const res = await fetch("/api/telemetry/logs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
	const json = await res.json().catch(() => ({}));
	if (!res.ok || json?.err) throw new Error(getMessage().TRACE_LOGS_FAILED);
	return Array.isArray(json.records) ? json.records : [];
}

export default function TraceLogsPanel({
	traceId,
	spanId,
	around,
}: {
	traceId?: string | null;
	spanId?: string | null;
	/** A timestamp in the trace; the window is around it. */
	around?: string | null;
}) {
	// SHIELD: workspace isolation — links to another workspace's pages go through the gate.
	const inWorkspace = useWorkspaceHref();
	const m = getMessage();
	const [scope, setScope] = useState<"trace" | "span">("trace");
	const narrowTo = scope === "span" && spanId ? spanId : null;

	const loadPage = useCallback(
		async (request: LogPageRequest<LogRow>, signal: AbortSignal): Promise<LogPage<LogRow>> => {
			if (!traceId) return { rows: [], olderDone: true, newerDone: true };
			const first = traceLogsRequest(traceId, narrowTo, around);
			if (request.direction === "initial") {
				const rows = await readTraceLogs(first, signal);
				return { rows, olderDone: true, newerDone: rows.length < TRACE_LOGS_LIMIT };
			}
			const cursor = request.from.streamCursor;
			if (request.direction === "newer") {
				const rows = await readTraceLogs(cursor ? { ...first, cursor, direction: "newer" } : { ...first, offset: request.held }, signal);
				return { rows, olderDone: false, newerDone: rows.length < TRACE_LOGS_LIMIT };
			}
			// Older lines are only asked for once the far edge was let go of.
			if (!cursor) return { rows: [], olderDone: true, newerDone: false };
			const rows = await readTraceLogs({ ...first, cursor, direction: "older" }, signal);
			return { rows: rows.reverse(), olderDone: rows.length < TRACE_LOGS_LIMIT, newerDone: false };
		},
		[around, narrowTo, traceId]
	);

	const stream = useLogStream<LogRow>({ resetKey: `${traceId}:${narrowTo}:${around}`, enabled: !!traceId, loadPage });

	if (!traceId) {
		return <p className="p-3 text-xs text-stone-500 dark:text-stone-400">{m.TRACE_LOGS_NO_TRACE}</p>;
	}

	const from = typeof window !== "undefined" ? `${window.location.pathname}${window.location.search}` : "";
	const logsHref = inWorkspace(traceLogsHref({ traceId, spanId: narrowTo, around }));

	return (
		<div className="flex flex-col gap-2 p-1" data-testid="trace-logs-panel">
			<LogStream
				stream={stream}
				order="oldest-first"
				label={m.TRACE_LOGS_TAB}
				hrefFor={(row) => (row.rowId ? inWorkspace(logDetailHref(String(row.rowId), { ...row, TraceId: row.TraceId || traceId }, from)) : null)}
				emptyText={
					<p className="rounded-md border border-dashed border-stone-300 p-3 text-xs text-stone-500 dark:border-stone-700 dark:text-stone-400">
						{scope === "span" ? m.TRACE_LOGS_EMPTY_SPAN : m.TRACE_LOGS_EMPTY_TRACE}
					</p>
				}
				endOlderText={m.TRACE_LOGS_END_OLDER}
				endNewerText={m.TRACE_LOGS_END_NEWER}
				heightClass="h-[50vh] min-h-48"
				toolbar={
					<>
						<div className="inline-flex rounded-md border border-stone-200 p-0.5 text-xs dark:border-stone-800" role="group" aria-label={m.TRACE_LOGS_SCOPE_LABEL}>
							{(["trace", "span"] as const).map((value) => (
								<button
									key={value}
									type="button"
									disabled={value === "span" && !spanId}
									aria-pressed={scope === value}
									onClick={() => setScope(value)}
									className={`rounded px-2 py-1 transition disabled:opacity-50 ${
										scope === value
											? "bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900"
											: "text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800"
									}`}
								>
									{value === "trace" ? m.TRACE_LOGS_SCOPE_TRACE : m.TRACE_LOGS_SCOPE_SPAN}
								</button>
							))}
						</div>
						{logsHref ? (
						<Link
							href={logsHref}
							className="mr-auto inline-flex items-center gap-1 text-xs text-primary underline-offset-2 hover:underline"
						>
							{m.TRACE_LOGS_OPEN_IN_LOGS}
							<ExternalLink className="h-3 w-3" aria-hidden />
						</Link>
						) : null}
					</>
				}
			/>
		</div>
	);
}
