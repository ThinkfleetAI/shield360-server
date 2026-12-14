import { EXCLUDE_CODING_AGENT_WHERE } from "@/helpers/server/platform";
import { cached } from "@/lib/platform/command-center/cache";
import type { ComputeCostReport } from "@/lib/platform/compute-cost/shared";
import { appCostExprs } from "@/lib/platform/spend/app-cost-rollup";
import { splitByApp, type AppUsageRow } from "@/lib/platform/spend/app-cost";
import { finiteFloat } from "@/lib/platform/telemetry/trace-rollups/schema";
import { consoleLog } from "@/utils/log";
import { costOf, type CostPart, type CostPartial, type EngineeringCostKind, type EntityCost, type EntityCostReport } from "./entity-cost-shared";

// SHIELD: cost behind everything — the one server read behind every entity
// cost figure in Engineering (and the AI assets in Compliance). It prices
// nothing itself and keeps no ledger of its own; each figure is a share of a
// figure an existing read already gives:
//
//   model usage   spend/app-cost.ts readAppUsage — the rows the total AI cost,
//                 Costs → Apps and the Finance ledger's split by app are made
//                 of, grouped by app and model, coding agents left out.
//   compute       compute-cost/read.ts readComputeCosts — Costs → Compute:
//                 each app's, workload's and host's charge, and each app's
//                 cost split over its routes by server time.
//   one trace     gen_ai.usage.cost summed over the trace's spans (the same
//                 per-call figure the usage rows sum), plus its root app's
//                 compute per request.
//
// One list is one read: model usage is one query for every id on the page
// (the span rollups answer it for windows over three hours), a trace list is
// one bounded query, and the compute report — many reads — is kept ten
// minutes per environment and range and shared by every list that needs it.

type Row = Record<string, unknown>;
type Window = { start: Date; end: Date };

export type EntityCostDeps = {
	appUsage(tenantId: string, window: Window): Promise<AppUsageRow[]>;
	compute(tenantId: string, window: Window): Promise<ComputeCostReport>;
	traces(tenantId: string, q: { sql: string; params: Record<string, unknown> }): Promise<Row[]>;
};

export const liveEntityCostDeps: EntityCostDeps = {
	appUsage: async (tenantId, window) => (await import("@/lib/platform/spend/app-cost")).readAppUsage(tenantId, window),
	compute: async (tenantId, window) => (await import("@/lib/platform/compute-cost/read")).readComputeCosts(tenantId, window),
	traces: async (tenantId, q) => (await import("@/lib/apm/read")).query(tenantId, q),
};

/** How long one environment's compute report is kept for entity figures. */
export const COMPUTE_TTL_MS = 10 * 60_000;
/** The window a trace's compute per request is read over. */
export const TRACE_RATE_WINDOW_MS = 86_400_000;
/** The longest window one trace cost read covers. */
export const MAX_TRACE_WINDOW_MS = 86_400_000;

const num = (v: unknown): number => {
	const n = typeof v === "number" ? v : Number(v);
	return Number.isFinite(n) ? n : 0;
};
const lower = (v: string) => v.trim().toLowerCase();

/**
 * The compute report for an environment and a window length, kept for
 * COMPUTE_TTL_MS: the windows a list asks for move with the clock, so the
 * key is the length (to the minute), and every list of the same range on
 * every screen shares one set of reads.
 */
function computeFor(tenantId: string, window: Window, deps: EntityCostDeps): Promise<ComputeCostReport> {
	const minutes = Math.round((window.end.getTime() - window.start.getTime()) / 60_000);
	return cached(`entity-compute:${tenantId}:${minutes}`, COMPUTE_TTL_MS, () => deps.compute(tenantId, window));
}

async function soft<T>(name: CostPartial, partial: CostPartial[], read: () => Promise<T>): Promise<T | null> {
	try {
		return await read();
	} catch (err) {
		consoleLog(`Entity cost: ${name} unavailable (${err instanceof Error ? err.name : "error"})`);
		partial.push(name);
		return null;
	}
}

/** The cluster basis compute was priced on, for an app's clusters: billed wins only when every one is billed. */
function basisOf(report: ComputeCostReport, clusters: string[]): CostPart["basis"] {
	const own = report.clusters.filter((c) => clusters.includes(c.cluster)).map((c) => c.basis);
	if (!own.length) return "list";
	if (own.every((b) => b === "set")) return "set";
	if (own.every((b) => b === "billed")) return "billed";
	return "list";
}

/** Each app's priced model usage, the Costs → Apps figure (splitByApp's amount). */
function usageByApp(rows: AppUsageRow[]): Map<string, { amount: number; calls: number }> {
	return new Map(splitByApp(rows, new Set()).map((a) => [a.app, { amount: a.amount, calls: a.calls }]));
}

/** Each model's priced usage (lower-cased name). */
function usageByModel(rows: AppUsageRow[]): Map<string, { amount: number; calls: number }> {
	const out = new Map<string, { amount: number; calls: number }>();
	for (const r of rows) {
		if (!r.model) continue;
		const key = lower(r.model);
		const e = out.get(key) ?? { amount: 0, calls: 0 };
		e.amount += r.amount;
		e.calls += r.calls;
		out.set(key, e);
	}
	return out;
}

/** Each app's compute per request over the report's window: its routes' cost over their requests. */
export function computePerRequest(report: ComputeCostReport | null): Map<string, number> {
	const out = new Map<string, number>();
	if (!report?.requests) return out;
	const acc = new Map<string, { cost: number; requests: number }>();
	for (const r of report.requests.routes) {
		const a = acc.get(r.app) ?? { cost: 0, requests: 0 };
		a.cost += r.cost;
		a.requests += r.requests;
		acc.set(r.app, a);
	}
	acc.forEach((a, app) => {
		if (a.requests > 0 && a.cost > 0) out.set(app, a.cost / a.requests);
	});
	return out;
}

/** One trace query for a page of traces: AI usage summed per trace and the app its root span (or first server span) belongs to. */
export function buildTraceCostQuery(ids: string[], window: Window): { sql: string; params: Record<string, unknown> } {
	const cost = appCostExprs().cost;
	const sql = [
		`SELECT TraceId AS id, sum(${finiteFloat(cost)}) AS ai,`,
		`  anyIf(ServiceName, ParentSpanId = '') AS root, anyIf(ServiceName, SpanKind IN ('Server', 'SPAN_KIND_SERVER')) AS server`,
		`FROM __TRACES__`,
		`WHERE TraceId IN {ids:Array(String)}`,
		`  AND Timestamp >= fromUnixTimestamp64Milli({start:Int64}) AND Timestamp < fromUnixTimestamp64Milli({end:Int64})`,
		`  AND ${EXCLUDE_CODING_AGENT_WHERE}`,
		`GROUP BY id`,
		`LIMIT ${Math.max(1, Math.floor(ids.length))}`,
	].join("\n");
	return { sql, params: { ids, start: window.start.getTime(), end: window.end.getTime() } };
}

export type EngineeringCostRequest = {
	kind: EngineeringCostKind;
	ids: string[];
	window: Window;
	/** endpoint: the service whose routes the ids are. */
	service?: string;
};

/**
 * The figures for one page of one kind of entity, in the caller's own
 * environment (`tenantId`, from the session, never from the request).
 */
export async function readEngineeringCosts(tenantId: string, req: EngineeringCostRequest, deps: EntityCostDeps = liveEntityCostDeps, now = new Date()): Promise<EntityCostReport> {
	const partial: CostPartial[] = [];
	const costs: Record<string, EntityCost> = {};
	const put = (id: string, cost: EntityCost | null) => {
		if (cost) costs[id] = cost;
	};
	const wanted = new Set(req.ids);
	const { kind, window } = req;

	if (kind === "service" || kind === "model") {
		const [usage, compute] = await Promise.all([
			soft("ai_usage", partial, () => deps.appUsage(tenantId, window)),
			kind === "service" ? soft("compute", partial, () => computeFor(tenantId, window, deps)) : Promise.resolve(null),
		]);
		if (kind === "model") {
			const byModel = usageByModel(usage ?? []);
			for (const id of wanted) {
				const u = byModel.get(lower(id));
				put(id, u ? costOf([{ source: "ai_usage", amount: u.amount }], { perThousand: u.calls ? (u.amount / u.calls) * 1000 : null }) : null);
			}
		} else {
			const byApp = usageByApp(usage ?? []);
			const apps = new Map((compute?.apps ?? []).map((a) => [a.app, a]));
			for (const id of wanted) {
				const u = byApp.get(id);
				const c = apps.get(id);
				put(id, costOf([{ source: "ai_usage", amount: u?.amount ?? 0 }, ...(c && compute ? [{ source: "compute" as const, amount: c.cost, basis: basisOf(compute, c.clusters) }] : [])]));
			}
		}
	} else if (kind === "endpoint") {
		const compute = await soft("compute", partial, () => computeFor(tenantId, window, deps));
		for (const r of compute?.requests?.routes ?? []) {
			if (r.app !== req.service || !wanted.has(r.route)) continue;
			const app = compute?.apps.find((a) => a.app === r.app);
			put(r.route, costOf([{ source: "compute_share", amount: r.cost, basis: compute && app ? basisOf(compute, app.clusters) : "list" }], { perThousand: r.perThousand }));
		}
	} else if (kind === "host") {
		const compute = await soft("compute", partial, () => computeFor(tenantId, window, deps));
		for (const s of compute?.servers ?? []) {
			if (s.kind !== "host" || !wanted.has(s.name)) continue;
			put(s.name, costOf([{ source: "compute", amount: s.cost, basis: s.basis }]));
		}
	} else if (kind === "workload") {
		// "namespace/workload": a workload's pods over every cluster it runs in.
		const compute = await soft("compute", partial, () => computeFor(tenantId, window, deps));
		const sums = new Map<string, { cost: number; basis: CostPart["basis"] }>();
		for (const w of compute?.workloads ?? []) {
			const id = `${w.namespace}/${w.workload}`;
			if (!wanted.has(id)) continue;
			const s = sums.get(id) ?? { cost: 0, basis: w.basis };
			s.cost += w.cost;
			if (s.basis !== w.basis) s.basis = "list";
			sums.set(id, s);
		}
		sums.forEach((s, id) => put(id, costOf([{ source: "compute", amount: s.cost, basis: s.basis }])));
	} else if (kind === "trace") {
		const span = Math.min(MAX_TRACE_WINDOW_MS, Math.max(0, window.end.getTime() - window.start.getTime()));
		const bounded = { start: new Date(window.end.getTime() - span), end: window.end };
		const rateWindow = { start: new Date(now.getTime() - TRACE_RATE_WINDOW_MS), end: now };
		const [rows, compute] = await Promise.all([
			soft("traces", partial, () => deps.traces(tenantId, buildTraceCostQuery(req.ids, bounded))),
			soft("compute", partial, () => computeFor(tenantId, rateWindow, deps)),
		]);
		const perRequest = computePerRequest(compute);
		for (const r of rows ?? []) {
			const id = String(r.id ?? "").toLowerCase();
			if (!wanted.has(id)) continue;
			const app = String(r.root || r.server || "");
			const share = app ? perRequest.get(app) ?? 0 : 0;
			put(id, costOf([{ source: "ai_usage", amount: num(r.ai) }, { source: "compute_share", amount: share }]));
		}
	}

	return {
		kind,
		window: { start: window.start.toISOString(), end: window.end.toISOString() },
		scope: "project",
		currency: "USD",
		costs,
		partial,
		asOf: now.toISOString(),
	};
}

/**
 * Compliance's AI inventory: each application's or agent's priced model
 * usage by its name ("app:<service>") and each model's ("model:<name>"), from
 * one model usage read.
 */
export async function readAiAssetCosts(tenantId: string, ids: string[], window: Window, deps: Pick<EntityCostDeps, "appUsage"> = liveEntityCostDeps, now = new Date()): Promise<EntityCostReport> {
	const partial: CostPartial[] = [];
	const usage = (await soft("ai_usage", partial, () => deps.appUsage(tenantId, window))) ?? [];
	const byApp = usageByApp(usage);
	const byModel = usageByModel(usage);
	const costs: Record<string, EntityCost> = {};
	for (const id of ids) {
		const colon = id.indexOf(":");
		const kind = id.slice(0, colon);
		const name = id.slice(colon + 1);
		const u = kind === "app" ? byApp.get(name) : kind === "model" ? byModel.get(lower(name)) : undefined;
		const cost = u ? costOf([{ source: "ai_usage", amount: u.amount }], { perThousand: u.calls ? (u.amount / u.calls) * 1000 : null }) : null;
		if (cost) costs[id] = cost;
	}
	return { kind: "ai_asset", window: { start: window.start.toISOString(), end: window.end.toISOString() }, scope: "project", currency: "USD", costs, partial, asOf: now.toISOString() };
}
