// SHIELD: putting the span rollup views on (and taking them off) a tenant's
// otel_traces — run on every deploy by the migrate step, idempotent, and never
// a reason for the migrations to fail.
//
// A materialized view runs inside every insert into otel_traces, so a view
// that cannot work there costs spans. Hence, in order:
//
// 1. Only databases the platform manages: a tenant it provisioned (its own
//    database and login on a server the platform administers), or the
//    platform's own bundled database. A customer's own ClickHouse is never
//    given a view; its reads stay on otel_traces.
// 2. Only when SHIELD360_TRACE_ROLLUP_VIEWS=on. Off (the default) drops any
//    views this created — the kill switch — and forgets what they covered,
//    so reads fall back to otel_traces at once.
// 3. Only when otel_traces has the column types the views were written for
//    (DESCRIBE TABLE); otherwise skipped, and the reason logged.
// 4. Views are named by a hash of their definition (schema.ts viewName). A
//    view whose name differs is stale — a dimension, a measure or a frozen
//    filter changed — and is replaced; what its target was trusted to hold
//    is reset, so the backfill rebuilds it and reads use otel_traces until
//    then.
//
// The inserts themselves carry materialized_views_ignore_errors=1 (the
// platform's write path, the bundled collector's DSN), so even a view that
// fails does not fail the insert; the backfill's daily reconciliation
// rebuilds what it missed.

import { getDBConfigByIdInternal, getDBConfigByUser } from "@/lib/db-config";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { platformManagedKind, type ManagedConfig } from "./managed";
import { OTEL_TABLES } from "@/lib/platform/otlp/schema";
import { consoleLog } from "@/utils/log";
import { clearCoverageCache } from "./coverage";
// SHIELD: release tracking — the per-release hourly table and its view.
import { createReleaseViewStatement, RELEASE_VIEW_PREFIX, releaseRollupDdl, releaseRollupEnabled, releaseViewName } from "./release-rollup";
import {
	addDimensionColumnsStatement,
	createViewStatement,
	DIMENSION_TABLES,
	liveMarker,
	resetTargetStatements,
	ROLLUP_TARGETS,
	traceRollupTableQueries,
	traceSchemaMismatch,
	VIEW_PREFIX,
	viewName,
	type RollupTarget,
} from "./schema";

type Env = Record<string, string | undefined>;

/** SHIELD360_TRACE_ROLLUP_VIEWS=on creates the views; anything else removes them. */
export function rollupViewsEnabled(env: Env = process.env): boolean {
	return (env.SHIELD360_TRACE_ROLLUP_VIEWS || "").trim().toLowerCase() === "on";
}

export { platformManagedKind, insertsIgnoreViewErrors } from "./managed";
export type { ManagedConfig } from "./managed";

export type InstallOutcome =
	| { status: "installed"; created: string[]; replaced: string[] }
	| { status: "removed"; dropped: string[] }
	| { status: "skipped"; reason: string }
	| { status: "failed"; reason: string };

type Run = (query: string, type: "query" | "exec") => Promise<{ data?: unknown; err?: unknown }>;

async function must(run: Run, query: string, type: "query" | "exec" = "exec") {
	const { data, err } = await run(query, type);
	if (err) throw new Error(String(err).slice(0, 500));
	return data;
}

async function existingViews(run: Run): Promise<string[]> {
	const rows = (await must(
		run,
		`SELECT name FROM system.tables WHERE database = currentDatabase() AND (startsWith(name, '${VIEW_PREFIX.hourly}') OR startsWith(name, '${VIEW_PREFIX.index}') OR startsWith(name, '${RELEASE_VIEW_PREFIX}'))`,
		"query"
	)) as { name?: string }[];
	return (rows || []).map((r) => String(r.name || "")).filter(Boolean);
}

async function stateExists(run: Run): Promise<boolean> {
	const rows = (await must(run, `EXISTS TABLE shield360_trace_rollup_state`, "query")) as { result?: unknown }[];
	return Number(rows?.[0]?.result ?? 0) === 1;
}

type ViewKind = "hourly" | "index" | "release";
const TARGETS_OF: Record<ViewKind, RollupTarget[]> = {
	hourly: [ROLLUP_TARGETS.hourly, ROLLUP_TARGETS.daily],
	index: [ROLLUP_TARGETS.index],
	release: [ROLLUP_TARGETS.release],
};
const kindOfView = (name: string): ViewKind =>
	name.startsWith(VIEW_PREFIX.hourly) ? "hourly" : name.startsWith(RELEASE_VIEW_PREFIX) ? "release" : "index";

/** Drop every rollup view and forget what they covered. */
export async function removeTraceRollupViews(run: Run): Promise<string[]> {
	const views = await existingViews(run);
	for (const view of views) await must(run, `DROP VIEW IF EXISTS ${view} SYNC`);
	if (views.length && (await stateExists(run))) {
		const targets = Array.from(new Set(views.flatMap((v) => TARGETS_OF[kindOfView(v)])));
		for (const statement of resetTargetStatements(targets)) await must(run, statement);
	}
	return views;
}

/** SHIELD: add any dimension column the rollup tables and the index lack (schema.ts addDimensionColumnsStatement). */
export async function ensureDimensionColumns(run: Run): Promise<string[]> {
	const altered: string[] = [];
	for (const { table, sortPrefix } of DIMENSION_TABLES) {
		const columns = (await must(run, `DESCRIBE TABLE ${table}`, "query")) as { name?: unknown }[];
		const statement = addDimensionColumnsStatement(
			table,
			(columns || []).map((c) => String(c.name ?? "")),
			sortPrefix
		);
		if (!statement) continue;
		await must(run, statement);
		altered.push(table);
	}
	return altered;
}

/** The installation for one database, with its statements run by `run`. */
export async function installOnDatabase(run: Run, env: Env = process.env): Promise<InstallOutcome> {
	if (!rollupViewsEnabled(env)) {
		const dropped = await removeTraceRollupViews(run);
		return { status: "removed", dropped };
	}
	const columns = (await must(run, `DESCRIBE TABLE ${OTEL_TABLES.traces}`, "query")) as { name?: unknown; type?: unknown }[];
	const mismatch = traceSchemaMismatch(columns || []);
	if (mismatch) {
		// A view that might fail inside every insert is not worth having.
		await removeTraceRollupViews(run);
		return { status: "skipped", reason: `otel_traces differs from the schema the views read: ${mismatch}` };
	}
	for (const statement of traceRollupTableQueries()) await must(run, statement);
	// SHIELD: tables made before a dimension existed gain it before any view
	// that fills it is created. Done first: if it fails, install fails and the
	// old view keeps filling the table it was made for.
	await ensureDimensionColumns(run);
	const existing = await existingViews(run);
	const created: string[] = [];
	const replaced: string[] = [];
	for (const kind of ["hourly", "index"] as const) {
		const want = viewName(kind);
		const stale = existing.filter((name) => kindOfView(name) === kind && name !== want);
		for (const view of stale) {
			await must(run, `DROP VIEW IF EXISTS ${view} SYNC`);
			replaced.push(view);
		}
		if (existing.includes(want)) continue;
		// Whatever this target held came from another definition, or from
		// nothing: start its coverage again from this view.
		for (const statement of resetTargetStatements(TARGETS_OF[kind])) await must(run, statement);
		await must(run, createViewStatement(kind));
		await must(run, liveMarker(kind === "hourly" ? ROLLUP_TARGETS.hourly : ROLLUP_TARGETS.index));
		created.push(want);
	}
	// SHIELD: release tracking — its own table, view and coverage target, so
	// creating, replacing or dropping it never resets the others.
	const releaseViews = existing.filter((name) => kindOfView(name) === "release");
	if (releaseRollupEnabled(env)) {
		await must(run, releaseRollupDdl());
		const want = releaseViewName();
		for (const view of releaseViews.filter((name) => name !== want)) {
			await must(run, `DROP VIEW IF EXISTS ${view} SYNC`);
			replaced.push(view);
		}
		if (!releaseViews.includes(want)) {
			for (const statement of resetTargetStatements(TARGETS_OF.release)) await must(run, statement);
			await must(run, createReleaseViewStatement());
			await must(run, liveMarker(ROLLUP_TARGETS.release));
			created.push(want);
		}
	} else if (releaseViews.length) {
		for (const view of releaseViews) await must(run, `DROP VIEW IF EXISTS ${view} SYNC`);
		for (const statement of resetTargetStatements(TARGETS_OF.release)) await must(run, statement);
		replaced.push(...releaseViews);
	}
	return { status: "installed", created, replaced };
}

/**
 * For the migrate step: never throws. Customer-owned databases are skipped
 * before anything is sent to them.
 */
export async function installTraceRollups(databaseConfigId?: string): Promise<InstallOutcome> {
	try {
		const found = databaseConfigId ? await getDBConfigByIdInternal({ id: databaseConfigId }) : await getDBConfigByUser(true);
		const config = (Array.isArray(found) ? null : found) as (ManagedConfig & { tracesTable?: string | null }) | null;
		if (!config?.id) return { status: "skipped", reason: "no-config" };
		if (!platformManagedKind(config)) return { status: "skipped", reason: "customer-owned" };
		if (config.tracesTable && config.tracesTable !== OTEL_TABLES.traces) return { status: "skipped", reason: "custom-traces-table" };
		const id = config.id as string;
		const run: Run = (query, type) => intelligenceDataCollector({ query }, type, id);
		const outcome = await installOnDatabase(run);
		if (outcome.status === "skipped") consoleLog(`Trace rollup views not installed for ${id}: ${outcome.reason}`);
		if (outcome.status !== "skipped") clearCoverageCache(id);
		return outcome;
	} catch (err) {
		const reason = (err instanceof Error ? err.message : String(err)).slice(0, 500);
		consoleLog(`Trace rollup views not installed for ${databaseConfigId ?? "default"}: ${reason}`);
		return { status: "failed", reason };
	}
}

