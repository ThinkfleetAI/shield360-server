import prisma from "@/lib/prisma";
import { connectorDataCollector, intelligenceDataCollector } from "@/lib/platform/common";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { ch, num } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { OTEL_TABLES } from "@/lib/platform/otlp/schema";
import type { AppExposure, CodeFindingPriority, CodePriority, CodePriorityFactor, CodeSeverityView } from "./types";

// SHIELD: code security — exposure-weighted priority, v1.
//
// A scanner's severity says how bad a flaw is in general; whether it matters
// first here depends on whether the app runs and is reached. Each finding's
// priority starts from its severity and moves with what Shield360 already
// observes of the app (docs/latest/security/code-security.mdx "Priority"):
//
//   base        CRITICAL 70, HIGH 50, MEDIUM 30, UNKNOWN 20, LOW 10
//   live        +15 when the app sent spans in the last 7 days,
//               -10 when it was read and sent none (not running)
//   attacked    +15 when runtime protection reported attacks on the app in
//               the last 7 days
//   rasp        +5 when passive IAST reported a vulnerability in the app in
//               the last 30 days (its input reaches a dangerous sink)
//   edge        -5 for a vulnerability or misconfiguration when an Edge
//               instance that checked in during the last 24 hours routes the
//               app (requests pass Edge's checks first); never for a secret
//   ai          +10 when the vulnerable package is an AI component
//   fix         +5 when the advisory names a fixed version (one upgrade away)
//
// clamped to 0–100, then P1 ≥ 80, P2 ≥ 60, P3 ≥ 35, else P4. A signal that
// could not be read moves nothing, and the list says which were missing.
//
// Reads are cheap and bounded: the app names are a bound parameter, every
// window is short, results are grouped per app with a LIMIT, and each query
// carries an execution and row cap. Spans are read in the tenant's own
// database (each project's environment has its own); the shared runtime
// protection tables are read with the tenant's predicate. Results are kept
// for a few minutes per environment so paging the list does not repeat them.

export const EXPOSURE_WINDOWS = { liveDays: 7, attackDays: 7, raspVulnDays: 30, edgeHeartbeatHours: 24 } as const;
export const EXPOSURE_MAX_APPS = 200;
const CACHE_MS = 5 * 60_000;
const DAY_MS = 86_400_000;

export const PRIORITY_BASE: Record<CodeSeverityView, number> = { CRITICAL: 70, HIGH: 50, MEDIUM: 30, UNKNOWN: 20, LOW: 10 };
export const PRIORITY_WEIGHTS = { live: 15, notLive: -10, attacked: 15, raspVulnerable: 5, behindEdge: -5, aiComponent: 10, fixAvailable: 5 } as const;
export const PRIORITY_THRESHOLDS: { priority: CodePriority; min: number }[] = [
	{ priority: "P1", min: 80 },
	{ priority: "P2", min: 60 },
	{ priority: "P3", min: 35 },
	{ priority: "P4", min: 0 },
];

export const UNKNOWN_EXPOSURE: AppExposure = { live: null, attacks: null, raspVulnerabilities: null, behindEdge: null };

type PriorityInput = { kind: string; severity: CodeSeverityView; aiComponent: boolean; fixedVersion: string | null };

/** A finding's priority from its severity and its app's exposure. Pure. */
export function priorityOf(f: PriorityInput, exposure: AppExposure = UNKNOWN_EXPOSURE): CodeFindingPriority {
	const factors: CodePriorityFactor[] = [];
	let score = PRIORITY_BASE[f.severity] ?? PRIORITY_BASE.UNKNOWN;
	if (exposure.live === true) {
		score += PRIORITY_WEIGHTS.live;
		factors.push("live");
	} else if (exposure.live === false) {
		score += PRIORITY_WEIGHTS.notLive;
	}
	if ((exposure.attacks ?? 0) > 0) {
		score += PRIORITY_WEIGHTS.attacked;
		factors.push("attacked");
	}
	if ((exposure.raspVulnerabilities ?? 0) > 0) {
		score += PRIORITY_WEIGHTS.raspVulnerable;
		factors.push("rasp_vulnerable");
	}
	if (exposure.behindEdge === true && f.kind !== "secret") {
		score += PRIORITY_WEIGHTS.behindEdge;
		factors.push("behind_edge");
	}
	if (f.aiComponent) {
		score += PRIORITY_WEIGHTS.aiComponent;
		factors.push("ai_component");
	}
	if (f.kind === "vulnerability" && f.fixedVersion) {
		score += PRIORITY_WEIGHTS.fixAvailable;
		factors.push("fix_available");
	}
	score = Math.max(0, Math.min(100, score));
	const priority = PRIORITY_THRESHOLDS.find((t) => score >= t.min)?.priority ?? "P4";
	return { priority, score, factors };
}

// ---------------------------------------------------------------- reads

const SETTINGS = { readonly: "1", max_execution_time: 10, max_rows_to_read: "50000000", read_overflow_mode: "throw" } as const;

/** The queries, built without running them, so their shape is tested on its own. */
export function exposureQueries(tenantId: string, now: Date) {
	const t = tenantPredicate(tenantId);
	const since = (days: number) => ch(new Date(now.getTime() - days * DAY_MS));
	return {
		// otel_traces is ordered by ServiceName first: the IN list reads only those apps' granules.
		live: `SELECT ServiceName AS app FROM ${OTEL_TABLES.traces}
			WHERE ServiceName IN {apps:Array(String)} AND Timestamp >= ${since(EXPOSURE_WINDOWS.liveDays)}
			GROUP BY ServiceName LIMIT ${EXPOSURE_MAX_APPS}`,
		attacks: `SELECT app, sum(count) AS n FROM ${COLLECTOR_TABLES.raspEvents} FINAL
			WHERE ${t} AND occurred_at >= ${since(EXPOSURE_WINDOWS.attackDays)} AND app IN {apps:Array(String)}
			GROUP BY app LIMIT ${EXPOSURE_MAX_APPS}`,
		raspVulnerabilities: `SELECT app, uniqExact(fingerprint) AS n FROM ${COLLECTOR_TABLES.raspVulnerabilities}
			WHERE ${t} AND occurred_at >= ${since(EXPOSURE_WINDOWS.raspVulnDays)} AND app IN {apps:Array(String)}
			GROUP BY app LIMIT ${EXPOSURE_MAX_APPS}`,
	};
}

type Row = Record<string, unknown>;

async function readOwn(query: string, tenantId: string, apps: string[]): Promise<Row[]> {
	const { data, err } = await connectorDataCollector({ query, query_params: { apps }, clickhouse_settings: SETTINGS }, "query", tenantId);
	if (err) throw err instanceof Error ? err : new Error(String(err).slice(0, 300));
	return (data || []) as Row[];
}

async function readShared(query: string, tenantId: string, apps: string[]): Promise<Row[]> {
	if (!query.includes(tenantPredicate(tenantId))) throw new Error("A collector query was about to run without its tenant filter.");
	const { data, err } = await intelligenceDataCollector({ query, query_params: { apps }, clickhouse_settings: SETTINGS }, "query", tenantId);
	if (err) throw err instanceof Error ? err : new Error(String(err).slice(0, 300));
	return (data || []) as Row[];
}

export type ExposureSignal = "live" | "attacks" | "rasp_vulnerabilities" | "edge";
export type ExposureRead = { byApp: Record<string, AppExposure>; unavailable: ExposureSignal[] };

/** The Edge route names in this environment, from instances that checked in recently. Edge names a route's app after the route by default. */
export async function edgeRoutedApps(tenantId: string, now: Date): Promise<Set<string>> {
	const rows = await prisma.edgeInstance.findMany({
		where: { databaseConfigId: tenantId, lastHeartbeatAt: { gte: new Date(now.getTime() - EXPOSURE_WINDOWS.edgeHeartbeatHours * 3_600_000) } },
		select: { routes: true },
		take: 500,
	});
	const names = new Set<string>();
	for (const row of rows) {
		for (const r of Array.isArray(row.routes) ? row.routes : []) {
			if (r && typeof r === "object" && !Array.isArray(r) && (r as Row).ai !== true && typeof (r as Row).name === "string") names.add((r as Row).name as string);
		}
	}
	return names;
}

const cache = new Map<string, { at: number; read: ExposureRead }>();

/** Test seam: forget the cached reads. */
export function clearExposureCache() {
	cache.clear();
}

/** What Shield360 saw of each app at run time. A signal that cannot be read is null for every app and named in `unavailable`. */
export async function readExposure(tenantId: string, apps: string[], now = new Date()): Promise<ExposureRead> {
	const names = Array.from(new Set(apps.filter(Boolean))).sort().slice(0, EXPOSURE_MAX_APPS);
	if (!names.length) return { byApp: {}, unavailable: [] };
	const key = `${tenantId}\u0000${names.join("\u0000")}`;
	const hit = cache.get(key);
	if (hit && now.getTime() - hit.at < CACHE_MS) return hit.read;

	const q = exposureQueries(tenantId, now);
	const unavailable: ExposureSignal[] = [];
	const guarded = async <T>(signal: ExposureSignal, read: () => Promise<T>, empty: T): Promise<T | null> => {
		try {
			return await read();
		} catch (err) {
			if (isMissingTable(err)) return empty;
			unavailable.push(signal);
			return null;
		}
	};
	const counts = (rows: Row[]) => new Map(rows.map((r) => [String(r.app ?? ""), num(r.n)]));
	const [live, attacks, raspVulns, edge] = await Promise.all([
		guarded("live", async () => new Set((await readOwn(q.live, tenantId, names)).map((r) => String(r.app ?? ""))), new Set<string>()),
		guarded("attacks", async () => counts(await readShared(q.attacks, tenantId, names)), new Map<string, number>()),
		guarded("rasp_vulnerabilities", async () => counts(await readShared(q.raspVulnerabilities, tenantId, names)), new Map<string, number>()),
		guarded("edge", () => edgeRoutedApps(tenantId, now), new Set<string>()),
	]);
	const byApp: Record<string, AppExposure> = {};
	for (const app of names) {
		byApp[app] = {
			live: live ? live.has(app) : null,
			attacks: attacks ? attacks.get(app) ?? 0 : null,
			raspVulnerabilities: raspVulns ? raspVulns.get(app) ?? 0 : null,
			behindEdge: edge ? edge.has(app) : null,
		};
	}
	const read = { byApp, unavailable };
	// A read with a failed signal is not kept: the next load tries it again.
	if (!unavailable.length) {
		if (cache.size > 500) cache.clear();
		cache.set(key, { at: now.getTime(), read });
	}
	return read;
}
