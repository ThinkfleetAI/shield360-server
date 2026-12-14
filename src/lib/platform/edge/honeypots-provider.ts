import { registerHoneypotProvider, type HoneypotReading } from "@/lib/platform/ai-defense/providers";
import { buildHoneypotHitsQuery, honeypotView, parseHoneypotHits } from "./honeypots";
import { traceReadScope, queryScopedTracesSql } from "@/lib/platform/traces/clickhouse-read";

// SHIELD: dynamic honeypots — Edge's trap hits for the AI Defense command
// center (lib/platform/ai-defense/providers.ts). Registered on import. One
// bounded read of the window's honeypot.hit events (at most 500 rows).

export async function readHoneypotReading(databaseConfigId: string, window: { start: Date; end: Date }): Promise<HoneypotReading> {
	const scope = await traceReadScope(databaseConfigId);
	const { sql, params } = buildHoneypotHitsQuery(scope.table, window);
	const { data, err } = await queryScopedTracesSql(sql, scope, databaseConfigId, { query_params: params, clickhouse_settings: { max_execution_time: 15 } });
	if (err) throw new Error("Honeypot hits could not be read.");
	const { readHostCrumbs } = await import("./honeypots-store");
	const host = await readHostCrumbs(databaseConfigId, window).catch(() => ({ hits: [], owners: new Map<string, string>() }));
	const all = [...parseHoneypotHits((Array.isArray(data) ? data : []) as Record<string, unknown>[]), ...host.hits];
	// SHIELD: honeypot controls — test runs are shown apart, never counted as attacks.
	const hits = all.filter((h) => !h.test);
	const v = honeypotView(hits, host.owners);
	return { hits: v.total, actors: v.actors.length, linkedActors: v.linkedActors, blocked: v.blocked, tripwires: hits.filter((h) => h.kind === "tripwire").length, leaks: v.leaks.slice(0, 5).map((l) => ({ from: l.from, usedBy: l.usedBy })), tests: all.length - hits.length };
}

registerHoneypotProvider({ available: true, read: (scope, window) => readHoneypotReading(scope.databaseConfigId, window) });
