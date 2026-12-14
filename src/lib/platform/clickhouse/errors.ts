/**
 * Telling "nothing written yet" apart from "something is wrong".
 *
 * A tenant's ClickHouse database starts empty, and some tables are only created
 * on first write — `otel_traces` by the exporter, the inspection findings table
 * by the first scan. Reading one before then is a normal state that should
 * render an empty page, not a database error.
 *
 * Matching this was getting done by hand in several places, each with the same
 * two mistakes: deriving the message with `typeof err === "string" ? err : ""`,
 * which discards the Error the ClickHouse client actually rejects with, and
 * then testing for `UNKNOWN_TABLE` — which appears in the error's `type` field
 * and never in the message. The message reads:
 *
 *   Unknown table expression identifier 'shield360_inspection_findings' in scope …
 *
 * so the guard matched nothing and every caller fell through to its failure
 * branch.
 */

type ClickHouseErrorish = {
	/** ClickHouse's own name for the error, e.g. UNKNOWN_TABLE. */
	type?: unknown;
	/** ClickHouse's numeric code; 60 is UNKNOWN_TABLE. */
	code?: unknown;
	message?: unknown;
};

export function errorMessage(err: unknown): string {
	if (typeof err === "string") return err;
	if (!(err instanceof Error)) return String(err ?? "");

	// Adapters wrap the database's own error, and the wrapper's message is
	// generic — "ClickHouse query execution failed" says nothing about which
	// table was missing. What the server actually said is carried underneath,
	// possibly more than one wrapper down (runtime → adapter → client), so
	// read the whole chain rather than the top of it.
	const parts: string[] = [];
	let current: unknown = err;
	for (let depth = 0; depth < 6 && current instanceof Error; depth += 1) {
		const nested = current as Error & {
			details?: { body?: unknown };
			cause?: unknown;
		};
		parts.push(nested.message);
		if (typeof nested.details?.body === "string") parts.push(nested.details.body);
		current = nested.cause;
	}
	if (typeof current === "string") parts.push(current);

	return parts.filter(Boolean).join(" ");
}

/** Whether the query failed only because nothing has created the table yet. */
export function isMissingTable(err: unknown): boolean {
	const candidate = (err ?? {}) as ClickHouseErrorish;

	// The structured fields first: they say exactly what happened, where the
	// message is prose that has already changed once.
	if (String(candidate.type ?? "") === "UNKNOWN_TABLE") return true;
	if (String(candidate.code ?? "") === "60") return true;

	return /unknown table|doesn't exist|does not exist|UNKNOWN_TABLE/i.test(
		errorMessage(err)
	);
}

/**
 * Whether the query failed only because the OpenTelemetry tables do not exist
 * yet.
 *
 * Deliberately narrower than `isMissingTable`. The `otel_*` tables are created
 * by the exporter on its first write, so before any telemetry arrives they are
 * genuinely absent and every read of them is empty — not broken.
 *
 * Every other table comes from a migration. One of those missing means the
 * schema is incomplete, which is a real fault and must keep surfacing: a
 * production deploy once came up with 30 of 57 tables, and swallowing that
 * would have hidden it.
 */
export function isMissingTelemetryTable(err: unknown): boolean {
	if (!isMissingTable(err)) return false;
	return /otel_(traces|logs|metrics)/i.test(errorMessage(err));
}

// SHIELD: a read refused by one of the per-query caps (rows, bytes, time or
// memory for the query) failed because of how much it was asked to read, not
// because anything is broken. ClickHouse's names first, then its prose.
const QUERY_LIMIT =
	/\b(TOO_MANY_ROWS|TOO_MANY_BYTES|TOO_MANY_ROWS_OR_BYTES|TIMEOUT_EXCEEDED|TOO_SLOW)\b|Limit for (rows|bytes|result rows)|Timeout exceeded: elapsed|Estimated query execution time|Memory limit \(for query\) exceeded/i;

/** ClickHouse codes: 158 TOO_MANY_ROWS, 159 TIMEOUT_EXCEEDED, 160 TOO_SLOW, 307 TOO_MANY_BYTES, 396 TOO_MANY_ROWS_OR_BYTES. */
const QUERY_LIMIT_CODES = new Set(["158", "159", "160", "307", "396"]);

/** Whether ClickHouse refused the query for one of its per-query caps. */
export function isQueryLimitError(err: unknown): boolean {
	if (!err) return false;
	if (QUERY_LIMIT_CODES.has(String((err as ClickHouseErrorish).code ?? ""))) return true;
	return QUERY_LIMIT.test(errorMessage(err));
}
