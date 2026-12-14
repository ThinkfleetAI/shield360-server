import { connectorDataCollector } from "@/lib/platform/common";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { consoleLog } from "@/utils/log";
import type { LinkRow, PageViewRow } from "./extract";
import { IDENTITY_LINKS_TABLE, PAGE_VIEWS_TABLE } from "./schema";

// SHIELD: web analytics — writing page views and identity links into the
// environment's own database, after the browser ingest has written the same
// export's spans. Async inserts (many visitors become few parts), and never
// a reason to fail the browser's request: a failure is logged and dropped.

const SETTINGS = { async_insert: 1, wait_for_async_insert: 1, input_format_skip_unknown_fields: 1 } as const;

/** "YYYY-MM-DD hh:mm:ss.mmm" in UTC, how a DateTime64(3, 'UTC') column reads text. */
export const chTime = (ms: number) => new Date(ms).toISOString().replace("T", " ").replace("Z", "");

export async function writeWebAnalytics(databaseConfigId: string, rows: { views: PageViewRow[]; links: LinkRow[] }): Promise<void> {
	if (!isValidTenantId(databaseConfigId) || (!rows.views.length && !rows.links.length)) return;
	const writes: Promise<unknown>[] = [];
	if (rows.views.length) {
		const values = rows.views.map((r) => ({ ...r, started_at: chTime(r.started_at), reported_at: chTime(r.reported_at) }));
		writes.push(connectorDataCollector({ table: PAGE_VIEWS_TABLE, values, format: "JSONEachRow", clickhouse_settings: SETTINGS }, "insert", databaseConfigId));
	}
	if (rows.links.length) {
		const values = rows.links.map((r) => ({ ...r, first_seen: chTime(r.first_seen), last_seen: chTime(r.last_seen) }));
		writes.push(connectorDataCollector({ table: IDENTITY_LINKS_TABLE, values, format: "JSONEachRow", clickhouse_settings: SETTINGS }, "insert", databaseConfigId));
	}
	const results = await Promise.allSettled(writes);
	for (const r of results) {
		const err = r.status === "rejected" ? r.reason : (r.value as { err?: unknown })?.err;
		if (err) consoleLog(`Web analytics write failed: ${err instanceof Error ? err.name : "error"}`);
	}
}
