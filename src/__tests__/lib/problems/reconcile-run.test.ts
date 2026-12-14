/** @jest-environment node */
import { groupSignals, type Graph } from "@/lib/problems/group";
import { mergeSignals, planReconcile, type StoredOpenProblem } from "@/lib/problems/reconcile";
import { groupTenant, runProblemGrouping, type ProblemDeps } from "@/lib/problems/run";
import { nodeId, type MapNode } from "@/lib/apm/shared";
import { PROBLEM_LIMITS, type ProblemSignal } from "@/lib/problems/shared";
import { buildBaselineQuery, buildMinuteErrorsQuery, dependencyErrors, errorJumps, JUMP_WINDOW_MS, MAX_JUMP_ROWS } from "@/lib/problems/trace-signals";

// SHIELD: problems — reconciling with stored problems (idempotency, closing),
// the scheduled run's bounds, and the trace-derived signals and their queries.

const NOW = Date.parse("2026-11-09T12:00:00Z");
const S = (n: string) => nodeId("service", n);
const svc = (name: string): MapNode => ({ id: S(name), kind: "service", label: name, perSecond: 1, errorRate: 0, p95: 1, requests: 100 });
const graph: Graph = { nodes: [svc("web"), svc("api")], edges: [{ source: S("web"), target: S("api"), requests: 50, perSecond: 0.1, errorRate: 0.5, p95: 3 }] };
const sig = (sourceId: string, node: string, at: number): ProblemSignal => ({ type: "alert", sourceId, node, severity: "warning", title: sourceId, startedAt: at, lastAt: at + 60_000 });

describe("reconcile", () => {
	const signals = [sig("a1", S("api"), NOW - 600_000), sig("a2", S("web"), NOW - 500_000)];

	it("creates once, then continues the same problem", () => {
		const grouped = groupSignals(graph, signals);
		const first = planReconcile([], grouped, NOW);
		expect(first.create).toHaveLength(1);
		const stored: StoredOpenProblem = { id: "p1", rootNode: grouped[0].root.node, signals: grouped[0].signals, lastSignalAt: NOW, startedAt: grouped[0].startedAt };
		const second = planReconcile([stored], groupSignals(graph, signals), NOW + 300_000);
		expect(second.create).toHaveLength(0);
		expect(second.update.map((u) => u.id)).toEqual(["p1"]);
		expect(second.close).toEqual([]);
	});

	it("matches by shared signals before root, and by root when no signal is shared", () => {
		const grouped = groupSignals(graph, [sig("a9", S("api"), NOW - 60_000)]);
		const byRoot = planReconcile([{ id: "old", rootNode: S("api"), signals: [], lastSignalAt: NOW, startedAt: NOW - 1 }], grouped, NOW);
		expect(byRoot.update[0].id).toBe("old");
		const bySignal = planReconcile(
			[
				{ id: "same-root", rootNode: S("api"), signals: [], lastSignalAt: NOW, startedAt: 0 },
				{ id: "shares", rootNode: S("web"), signals: [sig("a9", S("api"), NOW - 60_000)], lastSignalAt: NOW, startedAt: 5 },
			],
			grouped,
			NOW
		);
		expect(bySignal.update[0].id).toBe("shares");
	});

	it("closes an open problem only after closeAfterMs without a signal", () => {
		const open = (last: number): StoredOpenProblem => ({ id: "p", rootNode: S("api"), signals: [], lastSignalAt: last, startedAt: last });
		expect(planReconcile([open(NOW - 60_000)], [], NOW).close).toEqual([]);
		expect(planReconcile([open(NOW - PROBLEM_LIMITS.closeAfterMs)], [], NOW).close).toEqual(["p"]);
	});

	it("keeps a stopped signal in the history and widens a repeated one", () => {
		const merged = mergeSignals([sig("old", S("api"), 1), sig("x", S("api"), 50)], [{ ...sig("x", S("api"), 20), lastAt: 999_999 }]);
		expect(merged.map((s) => s.sourceId)).toEqual(["old", "x"]);
		expect(merged[1]).toMatchObject({ startedAt: 20, lastAt: 999_999 });
	});
});

function deps(over: Partial<ProblemDeps> = {}): ProblemDeps & { calls: Record<string, number> } {
	const calls: Record<string, number> = { graph: 0, traceSignals: 0, enrich: 0, apply: 0 };
	let clock = NOW;
	return {
		calls,
		tenants: async () => [
			{ organisationId: "o1", projectId: "p1", databaseConfigId: "c1" },
			{ organisationId: "o2", projectId: "p2", databaseConfigId: "c2" },
		],
		allows: async () => true,
		signals: async (t) => (t.databaseConfigId === "c1" ? [sig("a1", S("api"), NOW - 60_000)] : []),
		graph: async () => (calls.graph++, graph),
		traceSignals: async () => (calls.traceSignals++, []),
		openProblems: async () => [],
		enrich: async () => void calls.enrich++,
		apply: async (_t, plan) => (calls.apply++, { created: plan.create.length, updated: plan.update.length, closed: plan.close.length }),
		clock: () => (clock += 1_000),
		...over,
	};
}

describe("scheduled run", () => {
	it("reads no traces for a quiet project", async () => {
		const d = deps();
		const r = await groupTenant(d, { organisationId: "o2", projectId: "p2", databaseConfigId: "c2" }, new Date(NOW));
		expect(r).toEqual({ created: 0, updated: 0, closed: 0 });
		expect(d.calls.graph).toBe(0);
		expect(d.calls.apply).toBe(0);
	});

	it("groups the projects with signals and enriches new roots", async () => {
		const d = deps();
		const summary = await runProblemGrouping(d);
		expect(summary).toMatchObject({ projects: 2, created: 1, failed: 0, outOfTime: false });
		expect(d.calls.graph).toBe(1);
		expect(d.calls.enrich).toBe(1);
	});

	it("skips organizations without the module and stops when out of time", async () => {
		const skipped = await runProblemGrouping(deps({ allows: async (o) => o !== "o1" }));
		expect(skipped).toMatchObject({ projects: 1, skipped: 1, created: 0 });
		const late = await runProblemGrouping(deps(), 0);
		expect(late.outOfTime).toBe(true);
	});

	it("counts a project that fails and carries on", async () => {
		const r = await runProblemGrouping(deps({ signals: async () => Promise.reject(new Error("db")) }));
		expect(r).toMatchObject({ projects: 2, failed: 2 });
	});
});

describe("trace signals", () => {
	it("bounds both queries by time and LIMIT, with bound parameters", () => {
		const q = buildMinuteErrorsQuery("otel_traces", NOW);
		const times = Object.values(q.params).filter((v): v is number => typeof v === "number");
		expect(Math.max(...times) - Math.min(...times)).toBe(JUMP_WINDOW_MS);
		expect(q.sql).toContain(`LIMIT ${MAX_JUMP_ROWS}`);
		expect(q.sql).not.toContain(String(NOW));
		const b = buildBaselineQuery("otel_traces", NOW);
		expect(Math.max(...(Object.values(b.params) as number[]))).toBe(NOW - JUMP_WINDOW_MS);
		expect(b.sql).toMatch(/LIMIT \d+/);
	});

	it("finds a jump against the baseline and starts it at the first bad minute", () => {
		const minutes = [0, 1, 2, 3].map((i) => ({ service: "api", at: NOW - (4 - i) * 60_000, requests: 10, errors: i >= 2 ? 5 : 0 }));
		const [jump] = errorJumps(minutes, [{ service: "api", requests: 1000, errors: 10 }]);
		expect(jump).toMatchObject({ type: "error_jump", node: S("api"), startedAt: NOW - 2 * 60_000, severity: "critical" });
		// Already failing as much before: not a jump.
		expect(errorJumps(minutes, [{ service: "api", requests: 100, errors: 20 }])).toEqual([]);
		// Too few requests.
		expect(errorJumps(minutes.slice(0, 1), [])).toEqual([]);
	});

	it("turns a failing dependency into a supporting signal", () => {
		const nodes: MapNode[] = [
			{ id: "ai:openai", kind: "ai", label: "openai", perSecond: 1, errorRate: 0.3, p95: 900, requests: 40 },
			{ id: "mcp:files", kind: "mcp", label: "files", perSecond: 1, errorRate: 0.01, p95: 9, requests: 400 },
			svc("api"),
		];
		expect(dependencyErrors(nodes, NOW - JUMP_WINDOW_MS, NOW)).toEqual([expect.objectContaining({ type: "dependency_errors", node: "ai:openai", severity: "critical" })]);
	});
});
