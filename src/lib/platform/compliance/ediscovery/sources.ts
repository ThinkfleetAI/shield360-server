import { intelligenceDataCollector } from "@/lib/platform/common";
import { LEGAL_HOLD_RECORDS_TABLE } from "@/lib/platform/collector/tables";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { HOLD_SOURCES } from "@/lib/platform/compliance/hold-sources";
import type { ParsedCriteria } from "@/lib/platform/compliance/ediscovery/criteria";
import { compileQuery, queryTerms } from "@/lib/platform/compliance/ediscovery/query";

// SHIELD: eDiscovery — where a case's search looks.
//
// A search provider answers four questions about a case's data: how many
// records match (by source and by custodian), a first page of hits to look
// at, the keys of every hit (to put them in a review set), and the records
// behind a list of keys (to review and export them). The one provider today
// reads the copies legal holds keep (shield360_legal_hold_records): every
// collector table, the AI session spans and agent provenance, preserved
// whole as JSON.
//
// Providers are a list so that a source kept elsewhere can join without the
// search, review or export changing — for example M365 Copilot interactions,
// whose prompt and response text is stored encrypted and only by opt-in. Such
// a provider counts and lists hits from what it may read in the clear, and
// decrypts content only in `fetch`, which is called only by the audited
// review-set view and export routes for a user allowed to see the case.
//
// Every query here binds what the reviewer typed as a ClickHouse parameter.
// The SQL text is built from fixed fragments and parameter names only.

export type SearchContext = { tenantId: string; holdIds: string[] };

/** A hit by reference: enough to find the record again. */
export type HitRef = { holdId: string; source: string; recordKey: string; occurredAt: string };
export type Hit = HitRef & { userName: string; hostName: string; excerpt: string };
export type HeldRecord = HitRef & { userName: string; hostName: string; record: unknown };

export type SearchCounts = { bySource: Record<string, number>; byCustodian: { name: string; hits: number }[] };

export type SearchProvider = {
	id: string;
	/** The sources it searches: id and what a reviewer calls it. */
	sources(): { id: string; label: string }[];
	count(ctx: SearchContext, criteria: ParsedCriteria): Promise<SearchCounts>;
	preview(ctx: SearchContext, criteria: ParsedCriteria, limit: number): Promise<Hit[]>;
	keys(ctx: SearchContext, criteria: ParsedCriteria, limit: number): Promise<HitRef[]>;
	/** The records behind these references. Only audited routes call it. */
	fetch(ctx: SearchContext, refs: HitRef[]): Promise<HeldRecord[]>;
};

export const EXCERPT_RADIUS = 160;
const RECORD_PREVIEW_CHARS = 20_000;

/** A short excerpt of a record around the first query term it contains. */
export function excerptOf(record: string, terms: string[]): string {
	const lower = record.toLowerCase();
	let at = -1;
	for (const t of terms) {
		const i = lower.indexOf(t.toLowerCase());
		if (i >= 0 && (at < 0 || i < at)) at = i;
	}
	if (at < 0) return record.slice(0, EXCERPT_RADIUS * 2) + (record.length > EXCERPT_RADIUS * 2 ? "…" : "");
	const start = Math.max(0, at - EXCERPT_RADIUS);
	const end = Math.min(record.length, at + EXCERPT_RADIUS);
	return `${start > 0 ? "…" : ""}${record.slice(start, end)}${end < record.length ? "…" : ""}`;
}

/**
 * The WHERE clause over the held-records table for a case and criteria, and
 * its parameters. Exported for tests: no criterion reaches the SQL text.
 */
export function heldWhere(ctx: SearchContext, criteria: ParsedCriteria, ownSources: string[]): { sql: string; params: Record<string, unknown> } {
	if (!isValidTenantId(ctx.tenantId)) throw new Error("An eDiscovery search was built without a valid tenant.");
	const params: Record<string, unknown> = { tenant: ctx.tenantId, holds: ctx.holdIds };
	const parts = ["database_config_id = {tenant:String}", "hold_id IN {holds:Array(String)}"];
	const sources = criteria.sources.length ? criteria.sources.filter((s) => ownSources.includes(s)) : [];
	if (sources.length) {
		params.sources = sources;
		parts.push("source IN {sources:Array(String)}");
	}
	if (criteria.from) {
		params.fromMs = new Date(criteria.from).getTime();
		parts.push("occurred_at >= fromUnixTimestamp64Milli({fromMs:Int64})");
	}
	if (criteria.to) {
		params.toMs = new Date(criteria.to).getTime();
		parts.push("occurred_at <= fromUnixTimestamp64Milli({toMs:Int64})");
	}
	const people = criteria.custodians.filter((c) => c.type === "person").map((c) => c.name.toLowerCase());
	const computers = criteria.custodians.filter((c) => c.type === "computer").map((c) => c.name);
	const who: string[] = [];
	if (people.length) {
		params.people = people;
		who.push("lower(user_name) IN {people:Array(String)}");
	}
	if (computers.length) {
		params.computers = computers;
		who.push("host_name IN {computers:Array(String)}");
	}
	if (who.length) parts.push(`(${who.join(" OR ")})`);
	if (criteria.sensitiveTypes.length) {
		// A masked value is written as [kind:fp_…] or [kind]; a guard decision
		// lists the kinds it found in its `kinds` column.
		const any = criteria.sensitiveTypes.map((kind, i) => {
			params[`s${i}a`] = `[${kind}:`;
			params[`s${i}b`] = `[${kind}]`;
			params[`s${i}r`] = `"kinds":"([^"]*,)?${kind}(,|")`;
			return `positionCaseInsensitive(record, {s${i}a:String}) > 0 OR positionCaseInsensitive(record, {s${i}b:String}) > 0 OR match(record, {s${i}r:String})`;
		});
		parts.push(`(${any.join(" OR ")})`);
	}
	if (criteria.tree) {
		const compiled = compileQuery(criteria.tree, "record", "q");
		Object.assign(params, compiled.params);
		parts.push(compiled.sql);
	}
	return { sql: parts.join(" AND "), params };
}

async function run<T>(tenantId: string, query: string, params: Record<string, unknown>): Promise<T[]> {
	const { data, err } = await intelligenceDataCollector({ query, query_params: params }, "query", tenantId);
	if (err) {
		const message = typeof err === "string" ? err : String((err as Error)?.message || err);
		// No hold has preserved anything yet in this environment.
		if (/UNKNOWN_TABLE|doesn't exist|does not exist/i.test(message)) return [];
		throw new Error(message);
	}
	return (data || []) as T[];
}

const n = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const iso = (ms: unknown) => new Date(n(ms)).toISOString();

const HELD_SOURCE_IDS = () => HOLD_SOURCES.map((s) => s.table);

export const heldRecordsProvider: SearchProvider = {
	id: "held",
	sources: () => HOLD_SOURCES.map((s) => ({ id: s.table, label: s.label })),

	async count(ctx, criteria) {
		if (!ctx.holdIds.length) return { bySource: {}, byCustodian: [] };
		const { sql, params } = heldWhere(ctx, criteria, HELD_SOURCE_IDS());
		const [bySource, byCustodian] = await Promise.all([
			run<{ source: string; hits: string }>(
				ctx.tenantId,
				`SELECT source, uniqExact(record_hash) AS hits FROM ${LEGAL_HOLD_RECORDS_TABLE} WHERE ${sql} GROUP BY source`,
				params
			),
			run<{ name: string; hits: string }>(
				ctx.tenantId,
				`SELECT if(user_name != '', user_name, host_name) AS name, uniqExact(source, record_hash) AS hits FROM ${LEGAL_HOLD_RECORDS_TABLE} WHERE ${sql} GROUP BY name ORDER BY hits DESC LIMIT 50`,
				params
			),
		]);
		return {
			bySource: Object.fromEntries(bySource.map((r) => [r.source, n(r.hits)])),
			byCustodian: byCustodian.map((r) => ({ name: r.name, hits: n(r.hits) })),
		};
	},

	async preview(ctx, criteria, limit) {
		if (!ctx.holdIds.length) return [];
		const { sql, params } = heldWhere(ctx, criteria, HELD_SOURCE_IDS());
		const rows = await run<{ source: string; record_key: string; hold_id: string; occurred_ms: string; user_name: string; host_name: string; record: string }>(
			ctx.tenantId,
			`SELECT source, toString(record_hash) AS record_key, min(hold_id) AS hold_id, toUnixTimestamp64Milli(min(occurred_at)) AS occurred_ms,
				any(user_name) AS user_name, any(host_name) AS host_name, substring(any(record), 1, ${RECORD_PREVIEW_CHARS}) AS record
			FROM ${LEGAL_HOLD_RECORDS_TABLE} WHERE ${sql}
			GROUP BY source, record_hash ORDER BY occurred_ms DESC LIMIT {limit:UInt32}`,
			{ ...params, limit }
		);
		const terms = queryTerms(criteria.tree);
		return rows.map((r) => ({
			holdId: r.hold_id,
			source: r.source,
			recordKey: r.record_key,
			occurredAt: iso(r.occurred_ms),
			userName: r.user_name,
			hostName: r.host_name,
			excerpt: excerptOf(r.record || "", terms),
		}));
	},

	async keys(ctx, criteria, limit) {
		if (!ctx.holdIds.length) return [];
		const { sql, params } = heldWhere(ctx, criteria, HELD_SOURCE_IDS());
		const rows = await run<{ source: string; record_key: string; hold_id: string; occurred_ms: string }>(
			ctx.tenantId,
			`SELECT source, toString(record_hash) AS record_key, min(hold_id) AS hold_id, toUnixTimestamp64Milli(min(occurred_at)) AS occurred_ms
			FROM ${LEGAL_HOLD_RECORDS_TABLE} WHERE ${sql}
			GROUP BY source, record_hash ORDER BY occurred_ms LIMIT {limit:UInt32}`,
			{ ...params, limit }
		);
		return rows.map((r) => ({ holdId: r.hold_id, source: r.source, recordKey: r.record_key, occurredAt: iso(r.occurred_ms) }));
	},

	async fetch(ctx, refs) {
		const own = refs.filter((r) => HELD_SOURCE_IDS().includes(r.source) && /^\d{1,20}$/.test(r.recordKey));
		if (!own.length || !ctx.holdIds.length) return [];
		if (!isValidTenantId(ctx.tenantId)) throw new Error("An eDiscovery read was built without a valid tenant.");
		const rows = await run<{ source: string; record_key: string; hold_id: string; occurred_ms: string; user_name: string; host_name: string; record: string }>(
			ctx.tenantId,
			`SELECT source, toString(record_hash) AS record_key, min(hold_id) AS hold_id, toUnixTimestamp64Milli(min(occurred_at)) AS occurred_ms,
				any(user_name) AS user_name, any(host_name) AS host_name, any(record) AS record
			FROM ${LEGAL_HOLD_RECORDS_TABLE}
			WHERE database_config_id = {tenant:String} AND hold_id IN {holds:Array(String)}
				AND source IN {sources:Array(String)} AND toString(record_hash) IN {keys:Array(String)}
			GROUP BY source, record_hash`,
			{
				tenant: ctx.tenantId,
				holds: ctx.holdIds,
				sources: Array.from(new Set(own.map((r) => r.source))),
				keys: Array.from(new Set(own.map((r) => r.recordKey))),
			}
		);
		const wanted = new Set(own.map((r) => `${r.source}\u0000${r.recordKey}`));
		return rows
			.filter((r) => wanted.has(`${r.source}\u0000${r.record_key}`))
			.map((r) => {
				let record: unknown = r.record;
				try {
					record = JSON.parse(r.record);
				} catch {
					// Kept as text.
				}
				return {
					holdId: r.hold_id,
					source: r.source,
					recordKey: r.record_key,
					occurredAt: iso(r.occurred_ms),
					userName: r.user_name,
					hostName: r.host_name,
					record,
				};
			});
	},
};

const providers: SearchProvider[] = [heldRecordsProvider];

/** Adds a provider (a source kept outside the legal-hold copies). */
export function registerSearchProvider(provider: SearchProvider) {
	if (!providers.some((p) => p.id === provider.id)) providers.push(provider);
}

export function searchProviders(): readonly SearchProvider[] {
	return providers;
}

/** Every source a case can search, with its label. */
export function searchSources(): { id: string; label: string; provider: string }[] {
	return providers.flatMap((p) => p.sources().map((s) => ({ ...s, provider: p.id })));
}

export function sourceLabel(id: string): string {
	return searchSources().find((s) => s.id === id)?.label ?? id;
}

/** The providers a criteria's source filter reaches. */
export function providersFor(criteria: { sources: string[] }): SearchProvider[] {
	if (!criteria.sources.length) return [...providers];
	return providers.filter((p) => p.sources().some((s) => criteria.sources.includes(s.id)));
}

/** The provider that owns a source. */
export function providerOf(source: string): SearchProvider | undefined {
	return providers.find((p) => p.sources().some((s) => s.id === source));
}
