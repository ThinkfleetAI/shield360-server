// SHIELD: application logs — links between a trace and its logs. Pure and
// client-safe.

/** The one home of application logs. */
export const LOGS_PATH = "/logs";
/** The trace explorer, beside the log explorer. */
export const LOGS_TRACES_PATH = "/logs/traces";
/** SHIELD: workspace isolation — Security's own copies of the two (lib/workspaces/routes.ts WORKSPACE_MIRRORS). */
export const SECURITY_LOGS_PATH = "/security/logs";
export const SECURITY_TRACES_PATH = "/security/traces";

/** How far either side of a moment a trace's logs are looked for. */
export const TRACE_LOGS_WINDOW_MS = 6 * 60 * 60 * 1000;

/** The window around `around` (a timestamp), or the last day when it cannot be read. */
export function traceLogsWindow(around?: string | number | Date | null, now: Date = new Date()): { start: Date; end: Date } {
	const at = around ? new Date(typeof around === "string" && /^\d+$/.test(around) ? Number(around) : around) : null;
	if (!at || Number.isNaN(at.getTime())) return { start: new Date(now.getTime() - 24 * 60 * 60 * 1000), end: now };
	return { start: new Date(at.getTime() - TRACE_LOGS_WINDOW_MS), end: new Date(at.getTime() + TRACE_LOGS_WINDOW_MS) };
}

/** The log explorer narrowed to one trace (or one of its spans), over the window around it. */
export function traceLogsHref({ traceId, spanId, around }: { traceId: string; spanId?: string | null; around?: string | number | Date | null }): string {
	const { start, end } = traceLogsWindow(around);
	const params = new URLSearchParams({ tr: "CUSTOM", ts: start.toISOString(), te: end.toISOString(), logTrace: traceId });
	if (spanId) params.set("logSpan", spanId);
	return `${LOGS_PATH}?${params.toString()}`;
}

// SHIELD: request correlation — Edge's request id joins an Edge request to the
// app's log lines (the SDKs put it on every record written during the request,
// as shield360.edge.request_id) and back, even when the app does not trace.
export const EDGE_REQUEST_ID_ATTRIBUTE = "shield360.edge.request_id";
const EDGE_REQUEST_ID = /^[A-Za-z0-9._-]{8,128}$/;

/** Whether a value is shaped like Edge's request id. */
export const isEdgeRequestId = (value: unknown): value is string => typeof value === "string" && EDGE_REQUEST_ID.test(value);

function edgeRequestParams(requestId: string, attributeType: "LogAttributes" | "SpanAttributes", around?: string | number | Date | null): URLSearchParams {
	const { start, end } = traceLogsWindow(around);
	const params = new URLSearchParams({ tr: "CUSTOM", ts: start.toISOString(), te: end.toISOString() });
	params.append("cf", [attributeType, EDGE_REQUEST_ID_ATTRIBUTE, requestId].join("|"));
	return params;
}

/** The log explorer narrowed to the app's log lines of one Edge request; null for a value that is not a request id. */
export function edgeRequestLogsHref({ requestId, around }: { requestId: string; around?: string | number | Date | null }): string | null {
	return isEdgeRequestId(requestId) ? `${LOGS_PATH}?${edgeRequestParams(requestId, "LogAttributes", around).toString()}` : null;
}

/** The trace explorer narrowed to the spans of one Edge request (Edge's own and the app's); null for a value that is not a request id. */
export function edgeRequestTraceHref({ requestId, around }: { requestId: string; around?: string | number | Date | null }): string | null {
	return isEdgeRequestId(requestId) ? `${LOGS_TRACES_PATH}?${edgeRequestParams(requestId, "SpanAttributes", around).toString()}` : null;
}

/** The trace view opened on a log's span, when the log names one. */
export function logSpanHref({ spanId, traceId, from }: { spanId: string; traceId?: string | null; from?: string | null }): string {
	const params = new URLSearchParams();
	params.set("from", from || LOGS_PATH);
	if (traceId) params.set("traceId", traceId);
	return `/telemetry/traces/${encodeURIComponent(spanId)}?${params.toString()}`;
}

/** What the list knows about a row; each narrows the single-log lookup. */
export type LogRowHints = { Timestamp?: unknown; ServiceName?: unknown; TraceId?: unknown };

/** The query string that carries a row's hints (ts, svc, trace). */
export function logLookupParams(row: LogRowHints, params: URLSearchParams = new URLSearchParams()): URLSearchParams {
	if (row.Timestamp) params.set("ts", String(row.Timestamp));
	if (row.ServiceName) params.set("svc", String(row.ServiceName));
	if (row.TraceId) params.set("trace", String(row.TraceId));
	return params;
}

/** The full-screen page of one log, with the hints that keep its lookup cheap. */
export function logDetailHref(rowId: string, row: LogRowHints, from?: string | null): string {
	const params = new URLSearchParams();
	if (from) params.set("from", from);
	logLookupParams(row, params);
	return `/telemetry/logs/${encodeURIComponent(rowId)}?${params.toString()}`;
}
