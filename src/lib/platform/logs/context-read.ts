import { dataCollector, OTEL_LOGS_TABLE_NAME } from "@/lib/platform/common";
import { buildLogContextPageQuery, buildLogContextQueries, toLogContext, type LogContextAnchor, type LogContextLine } from "@/lib/platform/logs/context";

// SHIELD: log explorer — surrounding lines, read from built-in ClickHouse.

/** Built-in ClickHouse: the project's own otel_logs. */
export async function readLogContext(databaseConfigId: string | undefined, anchor: LogContextAnchor): Promise<LogContextLine[]> {
	// SHIELD: log stream — one side from a line, when the reader scrolled past the first page.
	if (anchor.cursor) {
		const direction = anchor.direction === "newer" ? "newer" : "older";
		const page = buildLogContextPageQuery(OTEL_LOGS_TABLE_NAME, anchor, anchor.cursor, direction);
		const result = await dataCollector({ query: page.sql, query_params: page.params }, "query", databaseConfigId);
		if (result.err) throw new Error(typeof result.err === "string" ? result.err : "surrounding lines could not be read");
		const rows = (result.data as Record<string, unknown>[]) || [];
		return direction === "older" ? toLogContext(rows, []) : toLogContext([], rows);
	}
	const q = buildLogContextQueries(OTEL_LOGS_TABLE_NAME, anchor);
	const [before, after] = await Promise.all(
		[q.before, q.after].map((b) => dataCollector({ query: b.sql, query_params: b.params }, "query", databaseConfigId))
	);
	const err = before.err || after.err;
	if (err) throw new Error(typeof err === "string" ? err : "surrounding lines could not be read");
	return toLogContext((before.data as Record<string, unknown>[]) || [], (after.data as Record<string, unknown>[]) || []);
}
