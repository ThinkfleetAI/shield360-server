import { FEED_CATEGORIES, FEED_OUTCOMES, FEED_SEVERITIES, SOURCES, sourceWhere, type FeedCategory, type FeedOutcome, type FeedSeverity } from "@/lib/platform/compliance/violations-feed";
import { num, readCollector } from "@/lib/platform/collector/queries";
import { toIso } from "@/lib/platform/governance/inventory/assemble";
import type { ViolationSignal } from "./rules";

// The violations the risk rules and the asset score read: the last 30 days of
// the unified violations feed, counted per category, outcome, severity, tool
// and (for unapproved-model decisions) model. Each source is read with the
// feed's own WHERE clause, so its tenant predicate and the meaning of each
// outcome and severity are exactly the feed's. Only counts, dates and the
// tool and model names leave ClickHouse: no people, prompts or findings.

export const RISK_WINDOW_DAYS = 30;
const DAY_MS = 86_400_000;
/** Groups read per source; the busiest first. */
const MAX_GROUPS = 1000;

const missingTable = (err: unknown) => /UNKNOWN_TABLE|doesn't exist|does not exist/i.test(err instanceof Error ? err.message : String(err));
const oneOf = <T extends string>(list: readonly T[], value: unknown, fallback: T): T => (list as readonly unknown[]).includes(value) ? (value as T) : fallback;

type Raw = Record<string, string | number>;

export async function readViolationSignals(tenantId: string, now = new Date()): Promise<{ signals: ViolationSignal[]; unavailable: string[] }> {
	const window = { start: new Date(now.getTime() - RISK_WINDOW_DAYS * DAY_MS), end: now };
	const unavailable: string[] = [];
	const parts = await Promise.all(
		SOURCES.map(async (source) => {
			// Every category: the scan runs for the organisation, not for one reader.
			const where = sourceWhere(source, tenantId, window, {}, FEED_CATEGORIES);
			if (!where) return [] as ViolationSignal[];
			const model = source.key === "guard" ? "model" : "''";
			try {
				const rows = await readCollector<Raw>(
					`SELECT ${source.categorySql} AS c, ${source.outcomeSql} AS o, ${source.severitySql} AS sev, client AS tool, ${model} AS model,
						count() AS n, uniqExactIf(user_name, user_name != '') AS people,
						toString(min(occurred_at)) AS first, toString(max(occurred_at)) AS last
					FROM ${source.table} FINAL WHERE ${where}
					GROUP BY c, o, sev, tool, model ORDER BY n DESC LIMIT ${MAX_GROUPS}`,
					tenantId
				);
				return rows.map(
					(r): ViolationSignal => ({
						category: oneOf<FeedCategory>(FEED_CATEGORIES, r.c, source.categories[0]),
						outcome: oneOf<FeedOutcome>(FEED_OUTCOMES, r.o, "warned"),
						severity: oneOf<FeedSeverity>(FEED_SEVERITIES, r.sev, "info"),
						tool: String(r.tool ?? "").slice(0, 200),
						model: String(r.model ?? "").slice(0, 200),
						count: num(r.n),
						people: num(r.people),
						first: toIso(String(r.first ?? "")),
						last: toIso(String(r.last ?? "")),
					})
				);
			} catch (err) {
				// A table not created yet has nothing in it; anything else is named.
				if (!missingTable(err)) unavailable.push(source.key);
				return [] as ViolationSignal[];
			}
		})
	);
	return { signals: parts.flat(), unavailable };
}
