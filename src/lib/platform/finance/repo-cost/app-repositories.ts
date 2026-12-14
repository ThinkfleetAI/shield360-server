import { APP_NAME_SQL } from "@/lib/platform/spend/app-cost";
import { REPOSITORY_EXPR } from "@/lib/platform/cost-of-code/sql";

// SHIELD: cost by repository — which repository each app is built from.
//
// Apps stamp vcs.repository.url.full on their resource (the SDKs, or ingest
// from pod annotations: otlp/enrich/build-info.ts). The rollups do not keep
// it, so it is read from otel_traces — over the last few hours of the window
// only, never the whole window: a repository does not change from one hour
// to the next, and a raw read of more than about a day does not finish on a
// busy tenant. mapContains lets the read skip every granule where no span
// carries the key (lib/clickhouse-attribute.ts). An app that sent nothing in
// those hours has no repository here, and its cost is Unattributed.

/** Hours of spans, ending at the window's end, read for each app's repository. */
export const APP_REPOSITORY_HOURS = 3;
/** At most this many (app, repository) pairs are read. */
export const MAX_APP_REPOSITORY_PAIRS = 2000;
/** How long one read may run, in seconds. */
export const APP_REPOSITORY_QUERY_SECONDS = 10;

const KEY = "vcs.repository.url.full";

export function appRepositoriesQuery(table: string, window: { start: Date; end: Date }): { sql: string; params: Record<string, unknown> } {
	const end = window.end.getTime();
	const start = Math.max(window.start.getTime(), end - APP_REPOSITORY_HOURS * 3_600_000);
	const sql = `SELECT ${APP_NAME_SQL} AS app, ${REPOSITORY_EXPR} AS repository, count() AS spans
FROM ${table}
WHERE Timestamp >= fromUnixTimestamp64Milli({start:Int64}) AND Timestamp < fromUnixTimestamp64Milli({end:Int64})
	AND (mapContains(ResourceAttributes, '${KEY}') OR mapContains(SpanAttributes, '${KEY}'))
GROUP BY app, repository
HAVING app != '' AND repository != ''
ORDER BY spans DESC
LIMIT ${MAX_APP_REPOSITORY_PAIRS}`;
	return { sql, params: { start, end } };
}

/** The repository each app named most often (rows come most spans first). */
export function appRepositoriesFrom(rows: Record<string, unknown>[]): Map<string, string> {
	const out = new Map<string, string>();
	for (const r of rows) {
		const app = String(r.app ?? "");
		const repository = String(r.repository ?? "");
		if (app && repository && !out.has(app)) out.set(app, repository);
	}
	return out;
}
