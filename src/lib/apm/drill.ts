import { encodeClauses } from "@/lib/platform/filter-query/state";
import { LOGS_PATH, LOGS_TRACES_PATH } from "@/lib/platform/logs/links";

// SHIELD: drill-down (drill3) — Engineering's charts and rows open the records
// behind them: a service's traces over one bucket, the failed ones, the traces
// of one release. Links are in Engineering's form; pass them through
// useWorkspaceHref. Pure and client-safe.

/** SHIELD: drill-down (E2) — a service's traces over one bucket, optionally only the failed ones. Pure. */
export function bucketTracesHref(service: string, at: number, widthMs: number, errorsOnly = false): string {
	const q = new URLSearchParams({ services: service, tr: "CUSTOM", ts: new Date(at).toISOString(), te: new Date(at + widthMs).toISOString() });
	if (errorsOnly) q.set("fq", encodeClauses([{ scope: "field", key: "status", op: "is", values: ["Error", "STATUS_CODE_ERROR"] }]));
	return `${LOGS_TRACES_PATH}?${q.toString()}`;
}

/** One release's traces of an app over its comparison window (`service.version`; a `commit:` release has no such value: null). Pure. */
export function releaseTracesHref(app: string, release: string, window: { start: string; end: string }): string | null {
	if (!app || !release || release.startsWith("commit:")) return null;
	const q = new URLSearchParams({ services: app, tr: "CUSTOM", ts: window.start, te: window.end });
	q.append("cf", ["ResourceAttributes", "service.version", release].join("|"));
	return `${LOGS_TRACES_PATH}?${q.toString()}`;
}

/** The log lines like one pattern, for a service when it is known. Pure. */
export function patternLogsHref(search: string, service?: string | null): string {
	const q = new URLSearchParams({ q: search });
	if (service) q.set("services", service);
	return `${LOGS_PATH}?${q.toString()}`;
}

/** A service's traces, optionally one operation, over a window. Pure. */
export function serviceTracesWindowHref(service: string, window?: { start: number; end: number } | null, operation?: string | null): string {
	const q = new URLSearchParams({ services: service });
	if (operation) q.set("spanNames", operation);
	if (window && Number.isFinite(window.start) && Number.isFinite(window.end) && window.start < window.end) {
		q.set("tr", "CUSTOM");
		q.set("ts", new Date(window.start).toISOString());
		q.set("te", new Date(window.end).toISOString());
	}
	return `${LOGS_TRACES_PATH}?${q.toString()}`;
}

/**
 * SHIELD: drill-down (E13) — every occurrence of an error group over its first
 * to last sighting: failed spans of the service whose text matches the error,
 * or its error log lines. Pure.
 */
export function issueOccurrencesHref(issue: { source: "span" | "log"; service: string; exceptionType: string; message: string; firstSeen: string; lastSeen: string }): string {
	const text = (issue.exceptionType || issue.message || "").slice(0, 200);
	const start = Date.parse(issue.firstSeen);
	const end = Date.parse(issue.lastSeen);
	const q = new URLSearchParams();
	if (issue.service) q.set("services", issue.service);
	if (text) q.set("q", text);
	if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
		q.set("tr", "CUSTOM");
		q.set("ts", new Date(start - 1000).toISOString());
		q.set("te", new Date(end + 1000).toISOString());
	}
	if (issue.source === "log") {
		q.set("severities", "ERROR,FATAL");
		return `${LOGS_PATH}?${q.toString()}`;
	}
	q.set("fq", encodeClauses([{ scope: "field", key: "status", op: "is", values: ["Error", "STATUS_CODE_ERROR"] }]));
	return `${LOGS_TRACES_PATH}?${q.toString()}`;
}
