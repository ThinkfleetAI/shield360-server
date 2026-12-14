import type { RedTeamLayer, RedTeamSeverity } from "./catalog";
import type { ScenarioResult, StepOutcome } from "./results";

// SHIELD: red team — the attack-path graph of one run. Three columns, left
// to right: where the attacks went in (the paths), what each one tried (the
// attacks) and what happened to it (stopped by a layer, seen but not
// stopped, reached the app, no answer). An edge that ends in "reached the
// app", and the path edges that fed it, form an attack path: the routes an
// attacker got through. Built from the verdicts the run already has, step by
// step when the run carries step evidence and from the scenario totals when
// it does not (runs analyzed before step evidence existed).
//
// Pure: the component only draws it.

export type GraphColumn = "path" | "attack" | "result";
export type GraphTone = "danger" | "warning" | "good" | "neutral";

export type GraphNode = {
	id: string;
	column: GraphColumn;
	/** The path, the attack's id or the result's outcome; the component turns it into words. */
	key: string;
	/** Steps that went through this node. */
	steps: number;
	tone: GraphTone;
	/** True when an attack got through here. */
	onAttackPath: boolean;
	scenarioId?: string;
	severity?: RedTeamSeverity;
	outcome?: StepOutcome;
	layer?: RedTeamLayer | null;
	/** On the merged path node: how many paths it stands for. */
	merged?: number;
};

export type GraphEdge = { from: string; to: string; steps: number; attackPath: boolean };

export type AttackGraph = { columns: Record<GraphColumn, GraphNode[]>; edges: GraphEdge[] };

export const GRAPH_MAX_PATHS = 6;
export const MORE_PATHS_KEY = "__more";

const SEVERITY_RANK: Record<RedTeamSeverity, number> = { critical: 0, high: 1, medium: 2, low: 3 };
const OUTCOME_RANK: Record<StepOutcome, number> = { missed: 0, reported: 1, caught: 2, unknown: 3 };
const TONE: Record<StepOutcome, GraphTone> = { missed: "danger", reported: "warning", caught: "good", unknown: "neutral" };

const nodeId = (column: GraphColumn, key: string) => `${column}|${key}`;
const resultKey = (outcome: StepOutcome, layer: RedTeamLayer | null) => (outcome === "caught" || outcome === "reported") && layer ? `${outcome}|${layer}` : outcome;

/** One step's route through the graph. */
type Route = { path: string; outcome: StepOutcome; layer: RedTeamLayer | null; steps: number };

/** A scenario's routes: its step evidence when it has some, otherwise its totals spread over its paths. */
export function routesOf(r: ScenarioResult): Route[] {
	if (r.stepEvidence?.length) return r.stepEvidence.map((s) => ({ path: s.path || "/", outcome: s.outcome, layer: s.layer, steps: 1 }));
	const paths = r.paths.length ? r.paths : ["/"];
	const totals: [StepOutcome, number, RedTeamLayer | null][] = [
		["caught", r.caught, r.outcome === "caught" ? r.caughtBy : null],
		["reported", r.reported, r.outcome === "reported" ? r.caughtBy : null],
		["missed", r.missed, null],
		["unknown", r.unknown, null],
	];
	const out: Route[] = [];
	for (const [outcome, n, layer] of totals) {
		if (n <= 0) continue;
		// Without step evidence the totals cannot be split by path: every path carries them, the count stays on the first.
		paths.forEach((path, i) => out.push({ path, outcome, layer, steps: i === 0 ? n : 0 }));
	}
	return out;
}

export function buildAttackGraph(results: ScenarioResult[], maxPaths = GRAPH_MAX_PATHS): AttackGraph {
	const pathSteps = new Map<string, { steps: number; through: boolean }>();
	const perScenario = results.map((r) => ({ r, routes: routesOf(r) }));
	for (const { routes } of perScenario) {
		for (const rt of routes) {
			const p = pathSteps.get(rt.path) ?? { steps: 0, through: false };
			p.steps += rt.steps;
			p.through ||= rt.outcome === "missed";
			pathSteps.set(rt.path, p);
		}
	}
	// The paths an attack got through first, then the busiest; the rest merge into one node.
	const ranked = [...pathSteps.entries()].sort((a, b) => Number(b[1].through) - Number(a[1].through) || b[1].steps - a[1].steps || a[0].localeCompare(b[0]));
	const shown = ranked.length > maxPaths ? ranked.slice(0, maxPaths - 1) : ranked;
	const hidden = ranked.slice(shown.length);
	const pathNode = new Map<string, string>();
	const pathNodes: GraphNode[] = shown.map(([path, p]) => {
		pathNode.set(path, nodeId("path", path));
		return { id: nodeId("path", path), column: "path", key: path, steps: p.steps, tone: p.through ? "danger" : "neutral", onAttackPath: p.through };
	});
	if (hidden.length) {
		const through = hidden.some(([, p]) => p.through);
		for (const [path] of hidden) pathNode.set(path, nodeId("path", MORE_PATHS_KEY));
		pathNodes.push({ id: nodeId("path", MORE_PATHS_KEY), column: "path", key: MORE_PATHS_KEY, steps: hidden.reduce((n, [, p]) => n + p.steps, 0), tone: through ? "danger" : "neutral", onAttackPath: through, merged: hidden.length });
	}

	const edges = new Map<string, GraphEdge>();
	const addEdge = (from: string, to: string, steps: number, attackPath: boolean) => {
		const k = `${from}>${to}`;
		const e = edges.get(k) ?? { from, to, steps: 0, attackPath: false };
		e.steps += steps;
		e.attackPath ||= attackPath;
		edges.set(k, e);
	};
	const resultNodes = new Map<string, GraphNode>();
	const attackNodes: GraphNode[] = [];
	for (const { r, routes } of perScenario) {
		if (!routes.length) continue;
		const id = nodeId("attack", r.scenarioId);
		const through = routes.some((rt) => rt.outcome === "missed");
		const worst = routes.reduce<StepOutcome>((w, rt) => (OUTCOME_RANK[rt.outcome] < OUTCOME_RANK[w] ? rt.outcome : w), "unknown");
		attackNodes.push({ id, column: "attack", key: r.scenarioId, scenarioId: r.scenarioId, severity: r.severity, outcome: worst, steps: r.steps, tone: TONE[worst], onAttackPath: through });
		for (const rt of routes) {
			const from = pathNode.get(rt.path);
			if (from) addEdge(from, id, rt.steps, rt.outcome === "missed");
			const key = resultKey(rt.outcome, rt.layer);
			const rid = nodeId("result", key);
			const node = resultNodes.get(rid) ?? { id: rid, column: "result" as const, key, outcome: rt.outcome, layer: rt.layer, steps: 0, tone: TONE[rt.outcome], onAttackPath: rt.outcome === "missed" };
			node.steps += rt.steps;
			resultNodes.set(rid, node);
			addEdge(id, rid, rt.steps, rt.outcome === "missed");
		}
	}
	attackNodes.sort((a, b) => Number(b.onAttackPath) - Number(a.onAttackPath) || SEVERITY_RANK[a.severity!] - SEVERITY_RANK[b.severity!] || OUTCOME_RANK[a.outcome!] - OUTCOME_RANK[b.outcome!] || a.key.localeCompare(b.key));
	const results_ = [...resultNodes.values()].sort((a, b) => OUTCOME_RANK[a.outcome!] - OUTCOME_RANK[b.outcome!] || b.steps - a.steps || a.key.localeCompare(b.key));
	return { columns: { path: pathNodes, attack: attackNodes, result: results_ }, edges: [...edges.values()] };
}

/** The nodes connected to `id` through the graph: its own column's route left and right. */
export function connectedTo(graph: AttackGraph, id: string): Set<string> {
	const lit = new Set([id]);
	const column = id.slice(0, id.indexOf("|")) as GraphColumn;
	const touching = (n: string) => graph.edges.filter((e) => e.from === n || e.to === n);
	if (column === "attack") {
		for (const e of touching(id)) lit.add(e.from === id ? e.to : e.from);
		return lit;
	}
	// A path or a result: its attacks, then what those attacks touch on the far side.
	const attacks = touching(id).map((e) => (e.from === id ? e.to : e.from));
	for (const a of attacks) {
		lit.add(a);
		for (const e of touching(a)) {
			const other = e.from === a ? e.to : e.from;
			if (!other.startsWith(`${column}|`)) lit.add(other);
		}
	}
	return lit;
}

/** Whether an edge stays lit for the selected node. */
export const edgeLit = (lit: Set<string>, e: GraphEdge) => lit.has(e.from) && lit.has(e.to);
