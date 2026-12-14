// SHIELD: error tracking — the scanner's reads, grouped in ClickHouse so a
// burst of one error is one row. Pure: no imports.
//
//   exceptions  each span's "exception" events (exception.type, .message,
//               .stacktrace), the way every OpenTelemetry SDK records them
//   error logs  log records at error or fatal (SeverityNumber 17+, or the
//               text), with exception.* log attributes when the logger set them
//
// Both read only (since, until] (at most 15 minutes, which the parts' own
// Timestamp ranges prune to the newest parts), group by service, release and
// the raw type/message/stack (cut to bounded lengths), and stop at 2000 groups.

export const MAX_GROUPS = 2000;
export const MAX_SCAN_MS = 15 * 60_000;

const bound = (since: Date, until: Date) => {
	const start = Math.max(since.getTime(), until.getTime() - MAX_SCAN_MS);
	return { p_since: start, p_until: until.getTime() };
};

export function buildExceptionScanQuery(table: string, since: Date, until: Date): { sql: string; params: Record<string, unknown> } {
	const sql = [
		`SELECT ServiceName AS service, ResourceAttributes['service.version'] AS release,`,
		`  ev_attrs['exception.type'] AS type, substring(ev_attrs['exception.message'], 1, 2000) AS message,`,
		`  substring(ev_attrs['exception.stacktrace'], 1, 4000) AS stack, ScopeName AS scope,`,
		`  count() AS n, min(Timestamp) AS firstAt, max(Timestamp) AS lastAt, argMax(TraceId, Timestamp) AS traceId, argMax(SpanId, Timestamp) AS spanId`,
		`FROM ${table}`,
		`ARRAY JOIN Events.Name AS ev_name, Events.Attributes AS ev_attrs`,
		`WHERE Timestamp > fromUnixTimestamp64Milli({p_since:Int64}) AND Timestamp <= fromUnixTimestamp64Milli({p_until:Int64}) AND ev_name = 'exception'`,
		`GROUP BY service, release, type, message, stack, scope`,
		`ORDER BY n DESC`,
		`LIMIT ${MAX_GROUPS}`,
	].join("\n");
	return { sql, params: bound(since, until) };
}

export function buildErrorLogScanQuery(since: Date, until: Date): { sql: string; params: Record<string, unknown> } {
	const sql = [
		`SELECT ServiceName AS service, ResourceAttributes['service.version'] AS release,`,
		`  LogAttributes['exception.type'] AS type,`,
		`  substring(if(LogAttributes['exception.message'] != '', LogAttributes['exception.message'], Body), 1, 2000) AS message,`,
		`  substring(LogAttributes['exception.stacktrace'], 1, 4000) AS stack, ScopeName AS scope,`,
		`  count() AS n, min(Timestamp) AS firstAt, max(Timestamp) AS lastAt, argMax(TraceId, Timestamp) AS traceId, argMax(SpanId, Timestamp) AS spanId`,
		`FROM otel_logs`,
		`WHERE Timestamp > fromUnixTimestamp64Milli({p_since:Int64}) AND Timestamp <= fromUnixTimestamp64Milli({p_until:Int64})`,
		`  AND (SeverityNumber >= 17 OR lower(SeverityText) IN ('error', 'fatal', 'critical', 'crit', 'alert', 'emergency'))`,
		`GROUP BY service, release, type, message, stack, scope`,
		`ORDER BY n DESC`,
		`LIMIT ${MAX_GROUPS}`,
	].join("\n");
	return { sql, params: bound(since, until) };
}
