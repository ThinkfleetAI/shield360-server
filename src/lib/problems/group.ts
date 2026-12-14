import type { MapEdge, MapNode, MapNodeKind } from "@/lib/apm/shared";
import { PROBLEM_LIMITS, SEVERITY_RANK, type BlastNode, type BlastRadius, type ProblemGraph, type ProblemSeverity, type ProblemSignal, type RootCause } from "@/lib/problems/shared";

// SHIELD: problems — grouping, root cause and blast radius. Pure and
// deterministic: the same map and signals give the same problems, in the same
// order, every time. No model takes part.
//
//   1. Place. Each signal sits on a node of the service map (a service, or a
//      database, host, AI provider or MCP server). A node the map does not
//      know joins it on its own, with no edges.
//   2. Join. Two affected nodes belong to one fault when one calls the
//      other, directly or through one node in between, and their
//      degradations started at most joinGapMs apart (a dependency known only
//      by its error rate on the map has no start, so it joins by the graph). Callers of a healthy
//      shared dependency are not joined through it: the path must run from
//      one of them to the other. Joined nodes form a component (union-find).
//   3. Root cause. Within a component, the candidates are the affected nodes
//      that call no other affected node of it (faults travel from what is
//      called to its callers, so these are the most upstream). Of those, the
//      one whose degradation started first; ties go to the worse severity,
//      then more signals, then the node id. A component that is all cycle has
//      no such node, so every node is a candidate (rule cycle_first).
//   4. Blast radius. Everything that calls the root, directly or through
//      others (callers of callers, up to maxBlastDepth), with the requests
//      that went into the root and how many failed.
//
// A component made only of dependency_errors signals (a dependency's error
// rate with no baseline) opens nothing: it supports a fault, it is not one.

export type Graph = { nodes: MapNode[]; edges: MapEdge[] };

export type GroupedProblem = {
	root: RootCause;
	severity: ProblemSeverity;
	signals: ProblemSignal[];
	affected: string[];
	blast: BlastRadius;
	graph: ProblemGraph;
	startedAt: number;
	lastSignalAt: number;
};

const SUPPORTING_ONLY = new Set(["dependency_errors"]);

const supportingOnly = (n: { signals: ProblemSignal[] }) => n.signals.every((s) => SUPPORTING_ONLY.has(s.type));

const kindOfId = (id: string): MapNodeKind => {
	const prefix = id.split(":", 1)[0];
	return prefix === "database" || prefix === "external" || prefix === "ai" || prefix === "mcp" ? prefix : "service";
};
const labelOfId = (id: string) => (id.includes(":") ? id.slice(id.indexOf(":") + 1) : id);

class UnionFind {
	private parent = new Map<string, string>();
	find(x: string): string {
		let p = this.parent.get(x) ?? x;
		if (p === x) return x;
		p = this.find(p);
		this.parent.set(x, p);
		return p;
	}
	union(a: string, b: string) {
		const ra = this.find(a);
		const rb = this.find(b);
		// The smaller id is the representative, so the outcome does not depend on order.
		if (ra !== rb) ra < rb ? this.parent.set(rb, ra) : this.parent.set(ra, rb);
	}
}

/** Callees of each node (who it calls), self-calls dropped. */
function calleesOf(edges: MapEdge[]): Map<string, Set<string>> {
	const out = new Map<string, Set<string>>();
	for (const e of edges) {
		if (e.source === e.target) continue;
		(out.get(e.source) ?? out.set(e.source, new Set()).get(e.source)!).add(e.target);
	}
	return out;
}

/** Whether `from` calls `to` directly, or through exactly one node in between. */
export function callsWithin2(callees: Map<string, Set<string>>, from: string, to: string): boolean {
	const direct = callees.get(from);
	if (!direct) return false;
	if (direct.has(to)) return true;
	for (const mid of direct) if (callees.get(mid)?.has(to)) return true;
	return false;
}

/** Whether `from` reaches `to` by calls (any depth, bounded by the graph). */
function reaches(callees: Map<string, Set<string>>, from: string, to: string, limit = 64): boolean {
	const seen = new Set([from]);
	let frontier = [from];
	for (let depth = 0; depth < limit && frontier.length; depth++) {
		const next: string[] = [];
		for (const n of frontier) {
			for (const c of callees.get(n) ?? []) {
				if (c === to) return true;
				if (!seen.has(c)) {
					seen.add(c);
					next.push(c);
				}
			}
		}
		frontier = next;
	}
	return false;
}

type NodeState = { id: string; startedAt: number; lastAt: number; severity: ProblemSeverity; signals: ProblemSignal[] };

function nodeStates(signals: ProblemSignal[]): Map<string, NodeState> {
	const states = new Map<string, NodeState>();
	for (const s of signals) {
		if (!s.node) continue;
		const st = states.get(s.node);
		if (!st) {
			states.set(s.node, { id: s.node, startedAt: s.startedAt, lastAt: s.lastAt, severity: s.severity, signals: [s] });
			continue;
		}
		st.startedAt = Math.min(st.startedAt, s.startedAt);
		st.lastAt = Math.max(st.lastAt, s.lastAt);
		if (SEVERITY_RANK[s.severity] > SEVERITY_RANK[st.severity]) st.severity = s.severity;
		st.signals.push(s);
	}
	return states;
}

/** The order root candidates are compared in: earliest start, worse severity, more signals, then id. */
export function compareCandidates(a: NodeState, b: NodeState): number {
	return a.startedAt - b.startedAt || SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || b.signals.length - a.signals.length || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** The root of one component, with the rule that chose it and the nodes it was chosen over. */
export function chooseRoot(members: NodeState[], callees: Map<string, Set<string>>): { root: NodeState; rule: RootCause["rule"]; alternatives: { id: string; startedAt: number; reason: "calls_affected" | "started_later" | "tie_break" }[] } {
	const ids = new Set(members.map((m) => m.id));
	const callsAffected = (m: NodeState) => [...ids].some((other) => other !== m.id && reaches(callees, m.id, other));
	const deepest = members.filter((m) => !callsAffected(m));
	const candidates = (deepest.length ? deepest : members).slice().sort(compareCandidates);
	const root = candidates[0];
	const rule: RootCause["rule"] = members.length === 1 ? "only_node" : deepest.length ? "deepest_first" : "cycle_first";
	const alternatives = members
		.filter((m) => m.id !== root.id)
		.sort(compareCandidates)
		.map((m) => ({
			id: m.id,
			startedAt: m.startedAt,
			reason: deepest.length && !deepest.includes(m) ? ("calls_affected" as const) : m.startedAt > root.startedAt ? ("started_later" as const) : ("tie_break" as const),
		}));
	return { root, rule, alternatives };
}

/** Everything that calls the root, nearest first, with the calls into the root. */
export function blastRadiusOf(rootId: string, graph: Graph, affected: Set<string>, nodesById: Map<string, MapNode>): BlastRadius {
	const callers = new Map<string, string[]>();
	for (const e of graph.edges) {
		if (e.source === e.target) continue;
		(callers.get(e.target) ?? callers.set(e.target, []).get(e.target)!).push(e.source);
	}
	const out: BlastNode[] = [];
	const seen = new Set([rootId]);
	let frontier = [rootId];
	for (let depth = 1; depth <= PROBLEM_LIMITS.maxBlastDepth && frontier.length && out.length < PROBLEM_LIMITS.maxGraphNodes; depth++) {
		const next: string[] = [];
		for (const id of frontier) {
			for (const c of (callers.get(id) ?? []).slice().sort()) {
				if (seen.has(c) || out.length >= PROBLEM_LIMITS.maxGraphNodes) continue;
				seen.add(c);
				next.push(c);
				const n = nodesById.get(c);
				out.push({
					node: c,
					label: n?.label ?? labelOfId(c),
					kind: n?.kind ?? kindOfId(c),
					affected: affected.has(c),
					requests: n?.requests ?? null,
					errorRate: n?.errorRate ?? null,
					depth,
					...(n?.agentKey ? { agentKey: n.agentKey } : {}),
				});
			}
		}
		frontier = next;
	}
	const incoming = graph.edges.filter((e) => e.target === rootId && e.source !== rootId);
	let requests = incoming.reduce((n, e) => n + (e.requests ?? 0), 0);
	let failed = incoming.reduce((n, e) => n + (e.requests ?? 0) * e.errorRate, 0);
	// An entry service (nothing calls it): its own requests are the ones affected.
	if (!incoming.length) {
		const root = nodesById.get(rootId);
		requests = root?.requests ?? 0;
		failed = requests * (root?.errorRate ?? 0);
	}
	return { nodes: out, requests: Math.round(requests), failedRequests: Math.round(failed) };
}

/** The nodes and edges a problem's mini map draws: the root, its blast radius and the affected nodes. */
function subgraph(rootId: string, affected: Set<string>, blast: BlastRadius, graph: Graph, nodesById: Map<string, MapNode>): ProblemGraph {
	const keep = new Set<string>([rootId, ...affected, ...blast.nodes.map((n) => n.node)]);
	const ids = [...keep].sort().slice(0, PROBLEM_LIMITS.maxGraphNodes);
	if (!ids.includes(rootId)) ids[ids.length - 1] = rootId;
	const kept = new Set(ids);
	return {
		nodes: ids.map((id) => ({ id, label: nodesById.get(id)?.label ?? labelOfId(id), kind: nodesById.get(id)?.kind ?? kindOfId(id), affected: affected.has(id), root: id === rootId })),
		edges: graph.edges
			.filter((e) => e.source !== e.target && kept.has(e.source) && kept.has(e.target))
			.map((e) => ({ source: e.source, target: e.target, requests: e.requests ?? 0, errorRate: e.errorRate })),
	};
}

/** The problems in a set of signals over a service map, most severe and earliest first. */
export function groupSignals(graph: Graph, signals: ProblemSignal[]): GroupedProblem[] {
	const nodesById = new Map(graph.nodes.map((n) => [n.id, n]));
	const callees = calleesOf(graph.edges);
	const states = nodeStates(signals);
	const ids = [...states.keys()].sort();

	const uf = new UnionFind();
	for (let i = 0; i < ids.length; i++) {
		for (let j = i + 1; j < ids.length; j++) {
			const a = states.get(ids[i])!;
			const b = states.get(ids[j])!;
			// A dependency's error rate has no start of its own (only the map's window), so time does not keep it apart.
			const timeless = supportingOnly(a) || supportingOnly(b);
			if (!timeless && Math.abs(a.startedAt - b.startedAt) > PROBLEM_LIMITS.joinGapMs) continue;
			if (callsWithin2(callees, a.id, b.id) || callsWithin2(callees, b.id, a.id)) uf.union(a.id, b.id);
		}
	}
	const components = new Map<string, NodeState[]>();
	for (const id of ids) {
		const rep = uf.find(id);
		(components.get(rep) ?? components.set(rep, []).get(rep)!).push(states.get(id)!);
	}

	const problems: GroupedProblem[] = [];
	for (const members of components.values()) {
		const all = members.flatMap((m) => m.signals);
		if (all.every((s) => SUPPORTING_ONLY.has(s.type))) continue;
		const { root, rule, alternatives } = chooseRoot(members, callees);
		const affected = new Set(members.map((m) => m.id));
		const blast = blastRadiusOf(root.id, graph, affected, nodesById);
		const rootNode = nodesById.get(root.id);
		const severity = members.reduce<ProblemSeverity>((worst, m) => (SEVERITY_RANK[m.severity] > SEVERITY_RANK[worst] ? m.severity : worst), "info");
		const sorted = all.slice().sort((a, b) => a.startedAt - b.startedAt || (a.sourceId < b.sourceId ? -1 : 1));
		problems.push({
			root: {
				node: root.id,
				label: rootNode?.label ?? labelOfId(root.id),
				kind: rootNode?.kind ?? kindOfId(root.id),
				rule,
				startedAt: root.startedAt,
				metrics: { requests: rootNode?.requests ?? null, errorRate: rootNode?.errorRate ?? null, p95: rootNode?.p95 ?? null },
				signalTypes: [...new Set(root.signals.map((s) => s.type))].sort(),
				alternatives: alternatives.map((a) => ({ node: a.id, label: nodesById.get(a.id)?.label ?? labelOfId(a.id), startedAt: a.startedAt, reason: a.reason })),
				topErrors: [],
				change: null,
				...(rootNode?.agentKey ? { agentKey: rootNode.agentKey } : {}),
			},
			severity,
			signals: sorted.slice(0, PROBLEM_LIMITS.maxSignals),
			affected: [...affected].sort(),
			blast,
			graph: subgraph(root.id, affected, blast, graph, nodesById),
			startedAt: Math.min(...members.map((m) => m.startedAt)),
			lastSignalAt: Math.max(...members.map((m) => m.lastAt)),
		});
	}
	return problems.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || a.startedAt - b.startedAt || (a.root.node < b.root.node ? -1 : 1));
}
