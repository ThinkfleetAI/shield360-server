// SHIELD: application logs — the keys log filters travel under in a
// Shield360Query, and the longest body search. Pure and client-safe: the
// log search box, the query map and the log alert rules all read it.

export const LOG_FILTER_KEYS = {
	severity: "severity",
	traceId: "trace.id",
	spanId: "span.id",
	body: "body",
	// SHIELD: system logs — the source filter (app, container, system, ...).
	source: "log.source",
} as const;

/** Longest body search the log explorer sends, and the server keeps. */
export const MAX_LOG_SEARCH_LENGTH = 256;

// SHIELD: system logs — where a record came from. The agents
// (src/otel-collector/agent) set the `log.source` resource attribute; a record
// without one came from an SDK and is an application log.
export const LOG_SOURCE_ATTRIBUTE = "log.source";
export const LOG_SOURCES = ["app", "container", "k8s_event", "system", "file", "syslog", "windows_event", "tetragon"] as const;
export type LogSource = (typeof LOG_SOURCES)[number];
export const isLogSource = (value: unknown): value is LogSource =>
	typeof value === "string" && (LOG_SOURCES as readonly string[]).includes(value);

/** The source of a stored record: its `log.source`, or "app" when it has none. */
export function logSourceOf(resourceAttributes: Record<string, unknown> | null | undefined): string {
	const value = resourceAttributes?.[LOG_SOURCE_ATTRIBUTE];
	return typeof value === "string" && value ? value : "app";
}

/** The same in ClickHouse, over otel_logs. */
export const LOG_SOURCE_SQL = "if(ResourceAttributes['log.source'] = '', 'app', ResourceAttributes['log.source'])";
