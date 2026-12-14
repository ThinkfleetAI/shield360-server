import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { isValidTenantId, tenantPredicate } from "@/lib/platform/collector/tenant";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { RASP_RETENTION_MAX_DAYS, type RaspRetentionDays, type RaspRetentionKind } from "@/lib/platform/retention/rasp-retention";

// SHIELD: runtime protection retention — when a tenant shortens a period,
// the rows already written follow at once.
//
// Rows carry their own expiry (stamped at ingest), so a longer period needs
// nothing: new rows get it, older ones keep the shorter one they were given.
// A shorter one removes the tenant's rows older than it and brings the expiry
// of the rest forward (for snippets, and the attack evidence that ages with
// them: empties the old ones and brings their
// expiry forward). Bounded: one tenant's rows only (the tenant predicate on a
// table shared by every tenant on the connection), only the periods that
// shrank, at most seven mutations, run asynchronously by ClickHouse. Claimed:
// one purge per tenant at a time; a second change while one is claimed is
// reported as "busy" (and audited so) rather than queued behind it.

export type RaspPurgeStatement = { kind: RaspRetentionKind; table: string; query: string };
export type RaspPurgeOutcome = {
	databaseConfigId: string;
	status: "applied" | "nothing" | "busy" | "failed";
	statements: { kind: RaspRetentionKind; table: string; ok: boolean }[];
	error?: string;
};

/** How long a tenant's purge is claimed for. */
export const RASP_PURGE_CLAIM_MS = 60_000;

const days = (kind: RaspRetentionKind, value: number) => {
	if (!Number.isInteger(value) || value < 1 || value > RASP_RETENTION_MAX_DAYS[kind]) throw new Error(`Invalid ${kind} retention: ${value} days`);
	return value;
};

/** The statements that bring a tenant's rows in line with the shortened periods. Built here, tested on their own. */
export function raspPurgeStatements(tenantId: string, shortened: Partial<RaspRetentionDays>): RaspPurgeStatement[] {
	if (!isValidTenantId(tenantId)) throw new Error("Refusing to purge without a tenant.");
	const t = tenantPredicate(tenantId);
	const events = COLLECTOR_TABLES.raspEvents;
	const components = COLLECTOR_TABLES.raspComponents;
	const out: RaspPurgeStatement[] = [];
	if (shortened.events !== undefined) {
		const n = days("events", shortened.events);
		out.push({ kind: "events", table: events, query: `ALTER TABLE ${events} DELETE WHERE ${t} AND occurred_at < now() - INTERVAL ${n} DAY` });
		out.push({
			kind: "events",
			table: events,
			query: `ALTER TABLE ${events} UPDATE expires_at = toDateTime(occurred_at) + INTERVAL ${n} DAY WHERE ${t} AND expires_at > toDateTime(occurred_at) + INTERVAL ${n} DAY`,
		});
		// SHIELD: passive IAST — vulnerability reports keep the events' period.
		const vulns = COLLECTOR_TABLES.raspVulnerabilities;
		out.push({ kind: "events", table: vulns, query: `ALTER TABLE ${vulns} DELETE WHERE ${t} AND occurred_at < now() - INTERVAL ${n} DAY` });
		out.push({
			kind: "events",
			table: vulns,
			query: `ALTER TABLE ${vulns} UPDATE expires_at = toDateTime(occurred_at) + INTERVAL ${n} DAY WHERE ${t} AND expires_at > toDateTime(occurred_at) + INTERVAL ${n} DAY`,
		});
	}
	if (shortened.snippets !== undefined) {
		const n = days("snippets", shortened.snippets);
		out.push({
			kind: "snippets",
			table: events,
			query: `ALTER TABLE ${events} UPDATE snippet = if(occurred_at < now() - INTERVAL ${n} DAY, '', snippet), payload = if(occurred_at < now() - INTERVAL ${n} DAY, '', payload), operation = if(occurred_at < now() - INTERVAL ${n} DAY, '', operation), snippet_expires_at = toDateTime(occurred_at) + INTERVAL ${n} DAY WHERE ${t} AND snippet_expires_at > toDateTime(occurred_at) + INTERVAL ${n} DAY`,
		});
	}
	if (shortened.components !== undefined) {
		const n = days("components", shortened.components);
		out.push({ kind: "components", table: components, query: `ALTER TABLE ${components} DELETE WHERE ${t} AND seen_at < now() - INTERVAL ${n} DAY` });
		out.push({
			kind: "components",
			table: components,
			query: `ALTER TABLE ${components} UPDATE expires_at = toDateTime(seen_at) + INTERVAL ${n} DAY WHERE ${t} AND expires_at > toDateTime(seen_at) + INTERVAL ${n} DAY`,
		});
	}
	return out;
}

type Exec = (params: { query: string }, type: "exec", databaseConfigId?: string) => Promise<{ err?: unknown }>;

const errorText = (err: unknown) => (err instanceof Error ? err.message : typeof err === "string" ? err : "failed").slice(0, 300);

/**
 * Runs the purge for one tenant. Never throws: a statement that fails is
 * reported, a missing table counts as nothing to remove, and the others are
 * still tried.
 */
export async function purgeShortenedRasp(tenantId: string, shortened: Partial<RaspRetentionDays>, exec?: Exec): Promise<RaspPurgeOutcome> {
	let statements: RaspPurgeStatement[];
	try {
		statements = raspPurgeStatements(tenantId, shortened);
	} catch (err) {
		return { databaseConfigId: tenantId, status: "failed", statements: [], error: errorText(err) };
	}
	if (!statements.length) return { databaseConfigId: tenantId, status: "nothing", statements: [] };
	try {
		const claim = await getLimiter().consume(`rasp-retention-purge:${tenantId}`, 1, RASP_PURGE_CLAIM_MS);
		if (!claim.allowed) return { databaseConfigId: tenantId, status: "busy", statements: [] };
	} catch {
		// No limiter: run unclaimed rather than not at all.
	}
	const run: Exec = exec ?? ((await import("@/lib/platform/common")).dataCollector as unknown as Exec);
	const results: RaspPurgeOutcome["statements"] = [];
	let error: string | undefined;
	for (const statement of statements) {
		try {
			const { err } = await run({ query: statement.query }, "exec", tenantId);
			const missing = !!err && /UNKNOWN_TABLE|doesn't exist|does not exist/i.test(errorText(err));
			results.push({ kind: statement.kind, table: statement.table, ok: !err || missing });
			if (err && !missing) error = errorText(err);
		} catch (err) {
			results.push({ kind: statement.kind, table: statement.table, ok: false });
			error = errorText(err);
		}
	}
	return { databaseConfigId: tenantId, status: results.every((r) => r.ok) ? "applied" : "failed", statements: results, ...(error ? { error } : {}) };
}
