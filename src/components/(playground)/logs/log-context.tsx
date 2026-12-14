"use client";

// SHIELD: log explorer — surrounding lines, in a log's detail view. The lines
// the same service (or the same pod, container or host of it) wrote just
// before and after this one, oldest first, with this line marked. Each other
// line opens its own detail.
//
// SHIELD: log stream — the lines are a stream anchored on this one: scrolling
// up reads older lines, scrolling down newer ones, a page at a time from the
// line at that edge, within an hour either side; a record printed over
// several lines is one entry.

import { useCallback, useState } from "react";
import getMessage from "@/constants/messages";
import { LOG_CONTEXT_DEFAULT_LINES, logContextScopeOf, logStreamOf, type LogContextLine } from "@/lib/platform/logs/context";
import { logDetailHref } from "@/lib/platform/logs/links";
import LogStream from "./log-stream";
import { useLogStream, type LogPage, type LogPageRequest } from "./use-log-stream";
// SHIELD: unified explore — the lines open in this workspace's own copy of the detail (Security's explorer) or not at all.
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";

/** Lines read per page once the reader scrolls past the first. */
export const LOG_CONTEXT_PAGE_LINES = 50;

type Line = LogContextLine & { [key: string]: unknown };

export function logContextUrl(rowId: string, record: { Timestamp?: unknown; ServiceName?: unknown }, place: { key: string; value: string } | null, lines: number, stream: string | null = null): string {
	const params = new URLSearchParams({ ts: String(record.Timestamp ?? ""), svc: String(record.ServiceName ?? ""), n: String(lines) });
	if (place) {
		params.set("hk", place.key);
		params.set("hv", place.value);
		// SHIELD: the same stream (stdout or stderr) of that place, when the collector recorded it.
		if (stream) params.set("st", stream);
	}
	return `/api/telemetry/logs/${encodeURIComponent(rowId)}/context?${params.toString()}`;
}

/** SHIELD: log stream — the same request, for one page from a line toward older or newer lines. */
export function logContextPageUrl(base: string, cursor: string, direction: "older" | "newer", lines: number): string {
	const url = new URL(base, "http://local");
	url.searchParams.set("n", String(lines));
	url.searchParams.set("cur", cursor);
	url.searchParams.set("dir", direction);
	return `${url.pathname}?${url.searchParams.toString()}`;
}

async function readLines(url: string, signal: AbortSignal): Promise<{ lines: Line[]; unsupported: boolean }> {
	const res = await fetch(url, { signal });
	const json = await res.json().catch(() => ({}));
	if (!res.ok || json?.err) throw new Error(typeof json?.err === "string" ? json.err : getMessage().OBSERVABILITY_NO_SERVER_CONNECTION);
	return { lines: Array.isArray(json.lines) ? json.lines : [], unsupported: json.unsupported === true };
}

export default function LogContext({
	rowId,
	record,
	from,
}: {
	rowId: string;
	record: { Timestamp?: unknown; ServiceName?: unknown; ResourceAttributes?: Record<string, unknown>; LogAttributes?: Record<string, unknown> };
	from?: string | null;
}) {
	const m = getMessage();
	const inWorkspace = useWorkspaceHref();
	const place = logContextScopeOf(record.ResourceAttributes);
	const stream = logStreamOf(record.LogAttributes);
	const [byPlace, setByPlace] = useState(false);
	const url = record.Timestamp && record.ServiceName ? logContextUrl(rowId, record, byPlace ? place : null, LOG_CONTEXT_DEFAULT_LINES, stream) : null;

	const loadPage = useCallback(
		async (request: LogPageRequest<Line>, signal: AbortSignal): Promise<LogPage<Line>> => {
			if (!url) return { rows: [], olderDone: true, newerDone: true };
			if (request.direction === "initial") {
				const { lines, unsupported } = await readLines(url, signal);
				if (unsupported) return { rows: [], olderDone: true, newerDone: true, unsupported: true };
				// The first page is up to n lines before this one and n after it.
				const at = lines.findIndex((l) => l.rowId === rowId);
				const before = at >= 0 ? at : lines.length;
				const after = at >= 0 ? lines.length - at - 1 : 0;
				return { rows: lines, olderDone: before < LOG_CONTEXT_DEFAULT_LINES, newerDone: at >= 0 && after < LOG_CONTEXT_DEFAULT_LINES };
			}
			const cursor = request.from.streamCursor;
			if (!cursor) return { rows: [], olderDone: true, newerDone: true };
			const { lines } = await readLines(logContextPageUrl(url, cursor, request.direction, LOG_CONTEXT_PAGE_LINES), signal);
			const done = lines.length < LOG_CONTEXT_PAGE_LINES;
			return { rows: lines, olderDone: request.direction === "older" ? done : false, newerDone: request.direction === "newer" ? done : false };
		},
		[rowId, url]
	);

	const lines = useLogStream<Line>({ resetKey: url || "", enabled: !!url, loadPage });

	if (!url) return null;
	const others = lines.rows.some((l) => l.rowId !== rowId);
	const service = String(record.ServiceName);

	return (
		<section className="rounded-md border border-stone-200 p-3 dark:border-stone-800" aria-label={m.LOG_CONTEXT_TITLE}>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div>
					<h3 className="text-xs font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.LOG_CONTEXT_TITLE}</h3>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.LOG_CONTEXT_HELP}</p>
				</div>
			</div>
			<div className="mt-2">
				<LogStream
					stream={{ ...lines, rows: lines.status === "ready" && !others ? [] : lines.rows }}
					order="oldest-first"
					anchorId={rowId}
					label={m.LOG_CONTEXT_TITLE}
					emptyText={<p className="p-1 text-sm text-stone-500 dark:text-stone-400">{m.LOG_CONTEXT_EMPTY}</p>}
					unsupportedText={m.LOG_CONTEXT_UNSUPPORTED}
					endOlderText={m.LOG_CONTEXT_END_OLDER}
					endNewerText={m.LOG_CONTEXT_END_NEWER}
					showService={false}
					heightClass="h-96 max-h-[60vh] min-h-48"
					hrefFor={(line) => (line.rowId === rowId ? null : inWorkspace(logDetailHref(line.rowId, { Timestamp: line.Timestamp, ServiceName: service, TraceId: line.TraceId || undefined }, from)))}
					toolbar={
						place ? (
							<div role="group" aria-label={m.LOG_CONTEXT_SCOPE_LABEL} className="inline-flex rounded-md border border-stone-200 dark:border-stone-700">
								{[false, true].map((p) => (
									<button
										key={String(p)}
										type="button"
										aria-pressed={byPlace === p}
										onClick={() => setByPlace(p)}
										title={p ? place.value : service}
										className={`px-2.5 py-1 text-xs font-medium first:rounded-l-md last:rounded-r-md ${byPlace === p ? "bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900" : "text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800"}`}
									>
										{p ? (stream ? m.LOG_CONTEXT_SCOPE_PLACE_STREAM(m.LOG_CONTEXT_SCOPE_PLACE[place.key], stream) : m.LOG_CONTEXT_SCOPE_PLACE[place.key]) : m.LOG_CONTEXT_SCOPE_SERVICE}
									</button>
								))}
							</div>
						) : null
					}
				/>
			</div>
		</section>
	);
}
