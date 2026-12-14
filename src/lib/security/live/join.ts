// SHIELD: one Live view — "Both": inbound and outbound traffic of one
// environment joined into paths, so a service that received requests and then
// called out appears once, with both sides.
//
// Pure and client-safe. The only join key is a name both sides already carry:
//   - an inbound app node's app name (what Edge, RASP or the caller stated)
//     equal to an outbound agent's service name (its spans' ServiceName);
//   - an inbound agent node's name (the agent gateway's agent name) equal to
//     an outbound agent's service name.
// Exact, after trimming; never case-folded, fuzzy or guessed. An outbound
// agent links only when it comes from the environment the inbound map reads
// (its source is that database). Anything that cannot be linked is listed
// with the reason, never drawn as connected.

import type { LiveAgentNode, LiveTargetKind, OrganisationTraffic } from "@/lib/platform/traffic/live-shared";
import { SLV_OTHER, ZERO_COUNTS, addCounts, threatOf, worstThreat, type LiveCounts, type LiveEdge, type LiveMapView, type LiveNode, type LiveThreat } from "./shared";

/** Why one side's service has no partner on the other side. */
export const JOIN_REASONS = ["computer", "no_match", "ambiguous", "folded", "other_environment", "unidentified"] as const;
export type JoinReason = (typeof JOIN_REASONS)[number];

/** The most destinations Both draws; the rest fold into one node. */
export const JOIN_MAX_DESTINATIONS = 10;
/** The key of the destination node standing for the folded rest. */
export const JOIN_OTHER_DESTINATIONS = "calls\u0001__other__";

export type JoinDestination = { id: string; kind: LiveTargetKind; target: string; calls: number; errors: number; violations: number };

export type LiveJoinPath = {
	/** The name both sides carry. */
	service: string;
	/** The inbound node it joined: `app:<name>` or `agent:<id>`. */
	inboundNodeId: string;
	inboundKind: "app" | "agent";
	/** What reached it, as the inbound map counts it. */
	inbound: LiveCounts;
	inboundThreat: LiveThreat;
	/** The inbound nodes with a link into it (Edge, clients, the gateway). */
	sources: string[];
	/** The outbound agents (one service may run as several, by environment or cluster). */
	outboundIds: string[];
	calls: number;
	errors: number;
	violations: number;
	destinations: JoinDestination[];
	/** The worst of either side: an inbound threat, or a violation or failed call going out. */
	threat: LiveThreat;
};

export type JoinUnlinkedInbound = { nodeId: string; kind: "app" | "agent"; name: string; reason: JoinReason };
export type JoinUnlinkedOutbound = { id: string; name: string; origin: LiveAgentNode["origin"]; reason: JoinReason; calls: number; errors: number; destinations: number };

export type LiveJoin = {
	paths: LiveJoinPath[];
	inboundOnly: JoinUnlinkedInbound[];
	outboundOnly: JoinUnlinkedOutbound[];
	/** The inbound map plus, for each joined service, links to what it called. */
	graph: { nodes: LiveNode[]; edges: LiveEdge[] };
	windowSeconds: number;
};

const nameOf = (s: string | null | undefined) => (s ?? "").trim();

/** The names an inbound node may be joined by, or null when it carries none that can be trusted. */
function inboundName(n: LiveNode): string | null {
	if (n.key === SLV_OTHER) return null;
	if (n.kind === "app") return n.unidentified ? null : nameOf(n.key) || null;
	if (n.kind === "agent") return nameOf(n.label) || null;
	return null;
}

/** A destination node's id on the joined graph, kept apart from the inbound map's own outbound (RASP) nodes. */
export const DESTINATION_PREFIX = "outbound:calls\u0001";
export const destinationNodeId = (targetId: string) => `${DESTINATION_PREFIX}${targetId}`;

/**
 * Joins one environment's inbound map and outbound traffic. `environmentId`
 * is the database config the inbound map read; an outbound agent from any
 * other source is never linked. Pure.
 */
export function joinLive(inbound: LiveMapView, outbound: OrganisationTraffic, environmentId: string | null): LiveJoin {
	const windowSeconds = Math.max(1, inbound.windowSeconds || 1);
	const byName = new Map<string, LiveNode[]>();
	const inboundOnly: JoinUnlinkedInbound[] = [];
	for (const n of inbound.nodes) {
		if (n.kind !== "app" && n.kind !== "agent") continue;
		if (n.key === SLV_OTHER) continue;
		const name = inboundName(n);
		if (!name) {
			if (n.kind === "app" && n.unidentified) inboundOnly.push({ nodeId: n.id, kind: "app", name: n.key || n.label, reason: "unidentified" });
			continue;
		}
		byName.set(name, [...(byName.get(name) ?? []), n]);
	}
	const foldedInbound = inbound.folded.includes("app") || inbound.folded.includes("agent");

	const violationsByEdge = new Map<string, number>();
	const violationsByFrom = new Map<string, number>();
	for (const v of outbound.violations ?? []) {
		if (!v.from) continue;
		violationsByFrom.set(v.from, (violationsByFrom.get(v.from) ?? 0) + 1);
		if (v.to) violationsByEdge.set(`${v.from}->${v.to}`, (violationsByEdge.get(`${v.from}->${v.to}`) ?? 0) + 1);
	}
	const targets = new Map(outbound.targets.map((t) => [t.id, t]));

	// Outbound agent -> the one inbound node it joins.
	const linked = new Map<string, LiveAgentNode[]>();
	const outboundOnly: JoinUnlinkedOutbound[] = [];
	const unlinked = (a: LiveAgentNode, reason: JoinReason) => {
		const out = outbound.edges.filter((e) => e.from === a.id);
		outboundOnly.push({ id: a.id, name: a.service, origin: a.origin, reason, calls: a.calls, errors: a.errors, destinations: out.length });
	};
	for (const a of outbound.agents) {
		if (a.origin !== "agent") {
			unlinked(a, "computer");
			continue;
		}
		if (environmentId === null || a.sourceId !== environmentId) {
			unlinked(a, "other_environment");
			continue;
		}
		const candidates = byName.get(nameOf(a.service)) ?? [];
		if (candidates.length > 1) {
			unlinked(a, "ambiguous");
			continue;
		}
		if (candidates.length === 0) {
			unlinked(a, foldedInbound ? "folded" : "no_match");
			continue;
		}
		const to = candidates[0].id;
		linked.set(to, [...(linked.get(to) ?? []), a]);
	}

	const paths: LiveJoinPath[] = [];
	for (const [inboundId, agents] of Array.from(linked.entries())) {
		const node = inbound.nodes.find((n) => n.id === inboundId)!;
		const ids = new Set(agents.map((a) => a.id));
		const dest = new Map<string, JoinDestination>();
		for (const e of outbound.edges) {
			if (!ids.has(e.from)) continue;
			const t = targets.get(e.to);
			const d = dest.get(e.to) ?? { id: e.to, kind: t?.kind ?? e.kind, target: t ? (t.folded ? "" : t.target) : e.to, calls: 0, errors: 0, violations: 0 };
			d.calls += e.calls;
			d.errors += e.errors;
			d.violations += violationsByEdge.get(e.id) ?? 0;
			dest.set(e.to, d);
		}
		const destinations = Array.from(dest.values()).sort((a, b) => b.calls - a.calls || a.id.localeCompare(b.id));
		const calls = agents.reduce((s, a) => s + a.calls, 0);
		const errors = agents.reduce((s, a) => s + a.errors, 0);
		const violations = agents.reduce((s, a) => s + (violationsByFrom.get(a.id) ?? 0), 0);
		const outThreat: LiveThreat = violations > 0 ? "suspicious" : "clean";
		paths.push({
			service: node.kind === "agent" ? nameOf(node.label) : nameOf(node.key),
			inboundNodeId: node.id,
			inboundKind: node.kind as "app" | "agent",
			inbound: { ...node.counts },
			inboundThreat: node.threat,
			sources: Array.from(new Set(inbound.edges.filter((e) => e.to === node.id).map((e) => e.from))),
			outboundIds: agents.map((a) => a.id).sort(),
			calls,
			errors,
			violations,
			destinations,
			threat: worstThreat(node.threat, outThreat),
		});
	}
	paths.sort((a, b) => b.inbound.requests + b.calls - (a.inbound.requests + a.calls) || a.service.localeCompare(b.service));

	const linkedNames = new Set(paths.map((p) => p.inboundNodeId));
	for (const [name, nodes] of Array.from(byName.entries())) {
		for (const n of nodes) if (!linkedNames.has(n.id)) inboundOnly.push({ nodeId: n.id, kind: n.kind as "app" | "agent", name, reason: nodes.length > 1 ? "ambiguous" : "no_match" });
	}
	inboundOnly.sort((a, b) => a.name.localeCompare(b.name));
	outboundOnly.sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name));

	return { paths, inboundOnly, outboundOnly, graph: joinedGraph(inbound, paths, windowSeconds), windowSeconds };
}

/** The inbound map plus each joined service's calls out, the busiest destinations drawn and the rest folded into one. */
function joinedGraph(inbound: LiveMapView, paths: LiveJoinPath[], windowSeconds: number): { nodes: LiveNode[]; edges: LiveEdge[] } {
	const totals = new Map<string, JoinDestination>();
	for (const p of paths) {
		for (const d of p.destinations) {
			const t = totals.get(d.id) ?? { ...d, calls: 0, errors: 0, violations: 0 };
			t.calls += d.calls;
			t.errors += d.errors;
			t.violations += d.violations;
			totals.set(d.id, t);
		}
	}
	const ranked = Array.from(totals.values()).sort((a, b) => b.calls - a.calls || a.id.localeCompare(b.id));
	const over = ranked.length > JOIN_MAX_DESTINATIONS;
	const shown = new Set((over ? ranked.slice(0, JOIN_MAX_DESTINATIONS - 1) : ranked).map((d) => d.id));
	const otherId = `outbound:${JOIN_OTHER_DESTINATIONS}`;
	const where = (id: string) => (shown.has(id) ? destinationNodeId(id) : otherId);

	const nodes = new Map<string, LiveNode>();
	const edges = new Map<string, LiveEdge>();
	const countsOf = (d: Pick<JoinDestination, "calls" | "errors" | "violations">): LiveCounts => ({ ...ZERO_COUNTS, requests: d.calls, errors: d.errors, flagged: d.violations });
	for (const p of paths) {
		for (const d of p.destinations) {
			const id = where(d.id);
			const node = nodes.get(id) ?? {
				id,
				kind: "outbound" as const,
				key: id.slice("outbound:".length),
				label: shown.has(d.id) ? d.target || d.id : SLV_OTHER,
				detail: d.kind,
				counts: { ...ZERO_COUNTS },
				threat: "clean" as LiveThreat,
				...(shown.has(d.id) ? {} : { members: ranked.length - shown.size }),
			};
			addCounts(node.counts, countsOf(d));
			node.threat = threatOf(node.counts);
			nodes.set(id, node);
			const eid = `${p.inboundNodeId}>${id}`;
			const edge = edges.get(eid) ?? { id: eid, from: p.inboundNodeId, to: id, counts: { ...ZERO_COUNTS }, threat: "clean" as LiveThreat, perSecond: 0, errorRate: 0, blockRate: 0 };
			addCounts(edge.counts, countsOf(d));
			edge.threat = threatOf(edge.counts);
			edge.perSecond = edge.counts.requests / windowSeconds;
			edge.errorRate = edge.counts.requests ? edge.counts.errors / edge.counts.requests : 0;
			edges.set(eid, edge);
		}
	}
	return { nodes: [...inbound.nodes, ...Array.from(nodes.values())], edges: [...inbound.edges, ...Array.from(edges.values())] };
}

/** "Only threats" and one service: the paths to show. Pure. */
export function filterJoin(join: LiveJoin, f: { threatsOnly: boolean; service: string | null }): LiveJoin {
	const keep = (p: LiveJoinPath) => (!f.threatsOnly || p.threat !== "clean" || p.errors > 0) && (!f.service || p.service === f.service);
	if (!f.threatsOnly && !f.service) return join;
	const paths = join.paths.filter(keep);
	const kept = new Set(paths.map((p) => p.inboundNodeId));
	const firstHop = new Set(paths.flatMap((p) => p.sources));
	const ids = new Set<string>([...Array.from(kept), ...Array.from(firstHop)]);
	for (const e of join.graph.edges) {
		// One more step back (clients reach an app through Edge), and the kept services' destinations.
		if (firstHop.has(e.to)) ids.add(e.from);
		if (kept.has(e.from) && e.to.startsWith(DESTINATION_PREFIX)) ids.add(e.to);
	}
	const nodes = join.graph.nodes.filter((n) => ids.has(n.id));
	const present = new Set(nodes.map((n) => n.id));
	return {
		...join,
		paths,
		inboundOnly: f.service ? [] : join.inboundOnly,
		outboundOnly: f.service ? [] : f.threatsOnly ? join.outboundOnly.filter((o) => o.errors > 0) : join.outboundOnly,
		graph: { nodes, edges: join.graph.edges.filter((e) => present.has(e.from) && present.has(e.to)) },
	};
}
