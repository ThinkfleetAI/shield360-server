import { parseDeleteTtlMs, forgetRawRetention } from "@/lib/platform/otlp/retention";
import { HOUR_MS, LOG_RETENTION_TABLES, logRetentionTtlQuery, type LogRetentionTable } from "@/lib/platform/retention/log-retention";

// SHIELD: log retention — making an environment's trace and log tables keep
// rows for the period that applies to it.
//
// The tables are created once with the default TTL (create-otel-tables, or
// the bundled collector's exporter on first write), and both use CREATE TABLE
// IF NOT EXISTS, so a TTL changed here is never put back. Each table's TTL is
// read first and only a table whose period differs is altered: applying the
// same period again runs nothing. A table that is not there yet is skipped;
// reconcileLogRetention applies the setting once it is (after migrations).

export type LogRetentionTableOutcome = {
	table: string;
	status: "applied" | "unchanged" | "missing" | "failed";
	/** What the table kept before, in hours; null when it had no delete TTL. */
	beforeHours?: number | null;
	afterHours: number;
	error?: string;
};

export type LogRetentionOutcome = { databaseConfigId: string; hours: number; ok: boolean; tables: LogRetentionTableOutcome[] };

type Collector = (params: { query: string }, type: "query" | "exec", databaseConfigId?: string) => Promise<{ err?: unknown; data?: unknown }>;

async function collectors(): Promise<{ read: Collector; exec: Collector }> {
	// Imported here, as in otlp/tables.ts, so this module stays free of the
	// session stack that common.ts pulls in.
	const common = await import("@/lib/platform/common");
	return { read: common.connectorDataCollector as Collector, exec: common.dataCollector as Collector };
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : typeof err === "string" ? err : "failed").slice(0, 300);

/** The delete TTL each log table has now, in hours (null: none); absent tables are left out. */
export async function readLogTableTtls(databaseConfigId: string, read?: Collector): Promise<Map<string, number | null>> {
	const query = read ?? (await collectors()).read;
	const names = LOG_RETENTION_TABLES.map((t) => `'${t.table}'`).join(", ");
	const { err, data } = await query({ query: `SELECT name, engine_full FROM system.tables WHERE database = currentDatabase() AND name IN (${names})` }, "query", databaseConfigId);
	if (err) throw new Error(errorText(err));
	const out = new Map<string, number | null>();
	for (const row of Array.isArray(data) ? (data as Array<{ name: string; engine_full: string }>) : []) {
		const ms = parseDeleteTtlMs(row.engine_full);
		out.set(row.name, ms === undefined ? null : Math.round(ms / HOUR_MS));
	}
	return out;
}

/**
 * Sets the delete TTL of `databaseConfigId`'s trace and log tables to `hours`.
 * Never throws: a table that could not be altered is reported as failed, and
 * the rest are still tried.
 */
export async function applyLogRetention(databaseConfigId: string, requestedHours: number): Promise<LogRetentionOutcome> {
	// SHIELD: plans — never longer than the plan keeps telemetry (SaaS, organizations created since the cutoff).
	const hours = await capToPlan(databaseConfigId, requestedHours);
	const tables: LogRetentionTableOutcome[] = [];
	let current: Map<string, number | null>;
	let exec: Collector;
	try {
		const c = await collectors();
		exec = c.exec;
		current = await readLogTableTtls(databaseConfigId, c.read);
	} catch (err) {
		const error = errorText(err);
		return { databaseConfigId, hours, ok: false, tables: LOG_RETENTION_TABLES.map((t) => ({ table: t.table, status: "failed", afterHours: hours, error })) };
	}
	for (const table of LOG_RETENTION_TABLES as readonly LogRetentionTable[]) {
		if (!current.has(table.table)) {
			tables.push({ table: table.table, status: "missing", afterHours: hours });
			continue;
		}
		const beforeHours = current.get(table.table) ?? null;
		if (beforeHours === hours) {
			tables.push({ table: table.table, status: "unchanged", beforeHours, afterHours: hours });
			continue;
		}
		try {
			const { err } = await exec({ query: logRetentionTtlQuery(table, hours) }, "exec", databaseConfigId);
			tables.push(err ? { table: table.table, status: "failed", beforeHours, afterHours: hours, error: errorText(err) } : { table: table.table, status: "applied", beforeHours, afterHours: hours });
		} catch (err) {
			tables.push({ table: table.table, status: "failed", beforeHours, afterHours: hours, error: errorText(err) });
		}
	}
	// The pages and the check read the TTL again rather than wait for the cache.
	forgetRawRetention(databaseConfigId);
	return { databaseConfigId, hours, ok: tables.every((t) => t.status !== "failed"), tables };
}

/**
 * Applies the period configured for an environment, when the organisation or
 * the environment chose one. An environment on the default is left alone, so
 * an operator's own TTL on a self-hosted database is not overwritten by a
 * setting nobody made. Run after migrations, so tables created since a change
 * follow it. Never throws.
 */
async function capToPlan(databaseConfigId: string, hours: number): Promise<number> {
	try {
		const { planRetentionHoursFor } = await import("@/lib/platform/retention/store");
		const cap = await planRetentionHoursFor(databaseConfigId);
		return cap === null ? hours : Math.min(hours, cap);
	} catch {
		return hours;
	}
}

/** SHIELD: plans — applies every environment's period again after the organization's plan changed. Never throws. */
export async function reconcileOrganisationLogRetention(databaseConfigIds: string[]): Promise<void> {
	for (const id of databaseConfigIds) await reconcileLogRetention(id);
}

export async function reconcileLogRetention(databaseConfigId: string): Promise<LogRetentionOutcome | null> {
	try {
		const { configuredLogRetention } = await import("@/lib/platform/retention/store");
		const configured = await configuredLogRetention(databaseConfigId);
		if (!configured.explicit) return null;
		return await applyLogRetention(databaseConfigId, configured.hours);
	} catch {
		return null;
	}
}
