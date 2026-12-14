// SHIELD: one Live view — the outbound direction's shared affordances: the
// plain-language summary, "only threats" and one actor (an agent or a
// computer). Pure and client-safe, over the organization traffic map's answer
// (/api/traffic/live); nothing here reads.

import type { OrganisationTraffic } from "@/lib/platform/traffic/live-shared";
import type { LiveThreat } from "./shared";

export type OutboundCallout = {
	id: string;
	tone: LiveThreat;
	/** The agent, computer or connection it is about: what clicking it selects. */
	selectId: string;
	kind: "violations" | "errors" | "busiest";
	count: number;
	subject: string;
	target: string;
};

/** The biggest things happening going out: violations first, then failing calls, then the busiest connection. At most four. */
export function outboundCallouts(t: OrganisationTraffic | null | undefined): OutboundCallout[] {
	if (!t) return [];
	const out: OutboundCallout[] = [];
	const names = new Map(t.agents.map((a) => [a.id, a.service]));
	const targetName = (id: string) => {
		const target = t.targets.find((x) => x.id === id);
		return target && !target.folded ? target.target : "";
	};
	const byFrom = new Map<string, number>();
	for (const v of t.violations ?? []) if (v.from) byFrom.set(v.from, (byFrom.get(v.from) ?? 0) + 1);
	for (const [from, count] of Array.from(byFrom.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 2)) {
		out.push({ id: `violations:${from}`, tone: "attack", selectId: from, kind: "violations", count, subject: names.get(from) ?? from, target: "" });
	}
	const failing = t.edges.filter((e) => e.errors > 0).sort((a, b) => b.errors - a.errors || a.id.localeCompare(b.id));
	for (const e of failing.slice(0, 1)) {
		out.push({ id: `errors:${e.id}`, tone: "suspicious", selectId: e.id, kind: "errors", count: e.errors, subject: names.get(e.from) ?? e.from, target: targetName(e.to) || e.to });
	}
	const busiest = t.edges.filter((e) => e.calls > 0).sort((a, b) => b.calls - a.calls || a.id.localeCompare(b.id))[0];
	if (busiest) out.push({ id: `busiest:${busiest.id}`, tone: "clean", selectId: busiest.id, kind: "busiest", count: busiest.calls, subject: names.get(busiest.from) ?? busiest.from, target: targetName(busiest.to) || busiest.to });
	return out.slice(0, 4);
}

/**
 * "Only threats" keeps connections with a violation or a failed call, and
 * whoever made them; one actor keeps that agent or computer and what it
 * reached. The answer keeps its shape, so the map, the feed and the counters
 * all show the same subset. Pure.
 */
export function filterOutbound(t: OrganisationTraffic, f: { threatsOnly: boolean; actor: string | null }): OrganisationTraffic {
	if (!f.threatsOnly && !f.actor) return t;
	const violatingEdges = new Set<string>();
	const violatingFrom = new Set<string>();
	for (const v of t.violations ?? []) {
		if (!v.from) continue;
		violatingFrom.add(v.from);
		if (v.to) violatingEdges.add(`${v.from}->${v.to}`);
	}
	const edges = t.edges.filter((e) => (!f.actor || e.from === f.actor) && (!f.threatsOnly || e.errors > 0 || violatingEdges.has(e.id)));
	const from = new Set(edges.map((e) => e.from));
	const agents = t.agents.filter((a) => (!f.actor || a.id === f.actor) && (from.has(a.id) || (f.threatsOnly && violatingFrom.has(a.id)) || (!f.threatsOnly && a.id === f.actor)));
	const agentIds = new Set(agents.map((a) => a.id));
	const reached = new Set(edges.filter((e) => agentIds.has(e.from)).map((e) => e.to));
	const targets = t.targets.filter((x) => reached.has(x.id));
	const keptEdges = new Set(edges.filter((e) => agentIds.has(e.from)).map((e) => e.id));
	const branches = new Set(targets.map((x) => x.id));
	// Branches of branches name a branch as parent: parents first.
	const fanout = [...t.fanout].sort((a, b) => a.level - b.level).filter((b) => {
		if (!branches.has(b.parentId)) return false;
		branches.add(b.id);
		return true;
	});
	return {
		...t,
		agents,
		targets,
		edges: t.edges.filter((e) => keptEdges.has(e.id)),
		events: t.events.filter((e) => agentIds.has(e.from) && keptEdges.has(`${e.from}->${e.to}`) && (!f.threatsOnly || e.error || violatingEdges.has(`${e.from}->${e.to}`))),
		violations: (t.violations ?? []).filter((v) => !!v.from && agentIds.has(v.from)),
		fanout,
	};
}
