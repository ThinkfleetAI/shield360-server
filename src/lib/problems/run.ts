import { groupSignals, type GroupedProblem, type Graph } from "@/lib/problems/group";
import { planReconcile, type ReconcilePlan, type StoredOpenProblem } from "@/lib/problems/reconcile";
import type { ProblemTenant } from "@/lib/problems/signals";
import { PROBLEM_LIMITS, type ProblemSignal } from "@/lib/problems/shared";

// SHIELD: problems — the scheduled run, on the alerts evaluate tick (every
// five minutes, one worker), after notifications have gone out so it never
// holds them up.
//
// Bounded: at most maxProjectsPerTick projects (those with a signal in the
// lookback, or an open problem), a time budget for the whole run, and at
// most MAX_ENRICH root causes enriched with trace reads per project. A
// project with no signal and no open problem reads nothing from traces.
// Idempotent: reconcile.ts continues open problems rather than opening new
// ones, and each write is conditional on the problem still being open.

export const RUN_BUDGET_MS = 60_000;
export const MAX_ENRICH = 3;

export type ProblemDeps = {
	tenants(now: Date): Promise<ProblemTenant[]>;
	/** Whether the organisation holds the Observability module. */
	allows(organisationId: string): Promise<boolean>;
	signals(tenant: ProblemTenant, now: Date): Promise<ProblemSignal[]>;
	graph(tenant: ProblemTenant, now: Date): Promise<Graph>;
	traceSignals(tenant: ProblemTenant, now: Date, graph: Graph): Promise<ProblemSignal[]>;
	openProblems(tenant: ProblemTenant): Promise<StoredOpenProblem[]>;
	/** Adds top errors and a correlated change to a root cause, in place. */
	enrich(tenant: ProblemTenant, problem: GroupedProblem, now: Date): Promise<void>;
	apply(tenant: ProblemTenant, plan: ReconcilePlan, now: Date): Promise<{ created: number; updated: number; closed: number }>;
	clock(): number;
};

export type ProblemRunSummary = { projects: number; skipped: number; created: number; updated: number; closed: number; failed: number; outOfTime: boolean };

const EMPTY: Graph = { nodes: [], edges: [] };

/** One project's grouping. Exposed for tests. */
export async function groupTenant(deps: ProblemDeps, tenant: ProblemTenant, now: Date) {
	const [signals, open] = await Promise.all([deps.signals(tenant, now), deps.openProblems(tenant)]);
	if (!signals.length && !open.length) return { created: 0, updated: 0, closed: 0 };
	const graph = signals.length ? await deps.graph(tenant, now).catch(() => EMPTY) : EMPTY;
	const traced = graph.nodes.some((n) => n.kind === "service") ? await deps.traceSignals(tenant, now, graph).catch(() => [] as ProblemSignal[]) : [];
	const grouped = groupSignals(graph, [...signals, ...traced]);
	const plan = planReconcile(open, grouped, now.getTime());
	const rootBefore = new Map(open.map((p) => [p.id, p.rootNode]));
	const toEnrich = [...plan.create, ...plan.update.filter((u) => rootBefore.get(u.id) !== u.problem.root.node).map((u) => u.problem)].slice(0, MAX_ENRICH);
	for (const g of toEnrich) await deps.enrich(tenant, g, now).catch(() => undefined);
	return deps.apply(tenant, plan, now);
}

export async function runProblemGrouping(deps: ProblemDeps, budgetMs = RUN_BUDGET_MS): Promise<ProblemRunSummary> {
	const started = deps.clock();
	const summary: ProblemRunSummary = { projects: 0, skipped: 0, created: 0, updated: 0, closed: 0, failed: 0, outOfTime: false };
	const tenants = (await deps.tenants(new Date(started))).slice(0, PROBLEM_LIMITS.maxProjectsPerTick);
	for (const tenant of tenants) {
		if (deps.clock() - started > budgetMs) {
			summary.outOfTime = true;
			break;
		}
		if (!(await deps.allows(tenant.organisationId).catch(() => true))) {
			summary.skipped++;
			continue;
		}
		summary.projects++;
		try {
			const r = await groupTenant(deps, tenant, new Date(deps.clock()));
			summary.created += r.created;
			summary.updated += r.updated;
			summary.closed += r.closed;
		} catch {
			summary.failed++;
		}
	}
	return summary;
}
