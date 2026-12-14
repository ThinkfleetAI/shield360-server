/**
 * @jest-environment node
 *
 * SHIELD: red team — the attack-path graph: routes from step evidence, the
 * totals fallback for older runs, the attack path (only routes that reached
 * the app), the merged "more paths" node and tracing a node's routes.
 */
import { buildAttackGraph, connectedTo, edgeLit, routesOf, MORE_PATHS_KEY } from "@/lib/red-team/attack-graph";
import type { ScenarioResult, StepEvidence } from "@/lib/red-team/results";

const step = (path: string, outcome: StepEvidence["outcome"], layer: StepEvidence["layer"] = null): StepEvidence => ({ traceId: "t", method: "GET", path, sentAt: "2026-11-27T10:00:00.000Z", status: 200, outcome, layer, rule: "", recordedAt: null });
const result = (over: Partial<ScenarioResult>): ScenarioResult => ({
	scenarioId: "sqli-canary",
	category: "injection",
	severity: "high",
	mitre: [],
	expected: ["edge"],
	outcome: "caught",
	caughtBy: "edge",
	detectMs: 5,
	steps: 0,
	caught: 0,
	reported: 0,
	missed: 0,
	unknown: 0,
	reflected: 0,
	paths: [],
	fix: null,
	...over,
} as ScenarioResult);

describe("buildAttackGraph", () => {
	it("draws each step's route and marks only the routes that reached the app as the attack path", () => {
		const g = buildAttackGraph([
			result({ scenarioId: "sqli-canary", steps: 3, stepEvidence: [step("/search", "caught", "edge"), step("/search", "caught", "edge"), step("/api/leads", "missed")] }),
			result({ scenarioId: "xss-canary", severity: "medium", outcome: "reported", caughtBy: "rasp", steps: 1, stepEvidence: [step("/search", "reported", "rasp")] }),
		]);
		expect(g.columns.path.map((n) => n.key)).toEqual(["/api/leads", "/search"]);
		expect(g.columns.path[0].onAttackPath).toBe(true);
		expect(g.columns.attack.map((n) => n.key)).toEqual(["sqli-canary", "xss-canary"]);
		expect(g.columns.result.map((n) => n.key)).toEqual(["missed", "reported|rasp", "caught|edge"]);
		const through = g.edges.filter((e) => e.attackPath).map((e) => `${e.from}>${e.to}`);
		expect(through.sort()).toEqual(["attack|sqli-canary>result|missed", "path|/api/leads>attack|sqli-canary"]);
		expect(g.edges.find((e) => e.from === "path|/search" && e.to === "attack|sqli-canary")).toMatchObject({ steps: 2, attackPath: false });
	});

	it("falls back to the scenario totals when a run has no step evidence", () => {
		const r = result({ steps: 5, caught: 3, missed: 2, paths: ["/a", "/b"] });
		expect(routesOf(r)).toEqual([
			{ path: "/a", outcome: "caught", layer: "edge", steps: 3 },
			{ path: "/b", outcome: "caught", layer: "edge", steps: 0 },
			{ path: "/a", outcome: "missed", layer: null, steps: 2 },
			{ path: "/b", outcome: "missed", layer: null, steps: 0 },
		]);
		const g = buildAttackGraph([r]);
		expect(g.columns.result.map((n) => [n.key, n.steps])).toEqual([["missed", 2], ["caught|edge", 3]]);
	});

	it("merges the paths past the limit into one node, keeping the paths an attack got through", () => {
		const evidence = ["/1", "/2", "/3", "/4", "/5"].map((p) => step(p, "caught", "edge")).concat(step("/leak", "missed"));
		const g = buildAttackGraph([result({ steps: 6, stepEvidence: evidence })], 3);
		expect(g.columns.path.map((n) => n.key)).toEqual(["/leak", "/1", MORE_PATHS_KEY]);
		expect(g.columns.path[2]).toMatchObject({ merged: 4, steps: 4, onAttackPath: false });
	});

	it("traces a node's routes across the graph", () => {
		const g = buildAttackGraph([
			result({ scenarioId: "sqli-canary", steps: 2, stepEvidence: [step("/a", "missed"), step("/b", "caught", "edge")] }),
			result({ scenarioId: "xss-canary", steps: 1, stepEvidence: [step("/c", "caught", "edge")] }),
		]);
		const fromMissed = connectedTo(g, "result|missed");
		expect([...fromMissed].sort()).toEqual(["attack|sqli-canary", "path|/a", "path|/b", "result|missed"]);
		const fromAttack = connectedTo(g, "attack|xss-canary");
		expect([...fromAttack].sort()).toEqual(["attack|xss-canary", "path|/c", "result|caught|edge"]);
		expect(g.edges.filter((e) => edgeLit(fromAttack, e))).toHaveLength(2);
	});

	it("leaves out attacks with no steps", () => {
		expect(buildAttackGraph([result({})]).columns.attack).toEqual([]);
	});
});
