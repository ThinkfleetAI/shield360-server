import prisma from "@/lib/prisma";
import { AID_ACTOR_WINDOW_MS, AID_LIMITS, AID_LINKS, type ActorKind, type AidActorTimeline, type AidTimelineEvent } from "@/lib/platform/ai-defense/shared";

// SHIELD: AI Defense command center — one actor's last day, newest first, for
// the drill-down. Postgres only, every read bounded by the environment, the
// day and a row limit; each event links to the existing Security page that
// shows the record. Labels only: never tool arguments, a token or a person's
// address (inbound decisions carry a pairwise id, which is not shown).
//
//   agent             kill switch records, gateway tool calls, authorization
//                     decisions and approval requests of one agent identity
//   inbound_operator  the inbound agent decisions for one operator

const PER_SOURCE = 30;

/** Null when the actor is not in this environment. */
export async function actorTimeline(databaseConfigId: string, kind: ActorKind, id: string, now = new Date()): Promise<AidActorTimeline | null> {
	const since = new Date(now.getTime() - AID_ACTOR_WINDOW_MS);
	const window = { start: since.toISOString(), end: now.toISOString() };
	if (kind === "agent") {
		const agent = await prisma.agentIdentity.findFirst({ where: { id, databaseConfigId }, select: { id: true, name: true } });
		if (!agent) return null;
		const href = AID_LINKS.agent(agent.id);
		const scope = { databaseConfigId, agentId: agent.id };
		const [kills, actions, decisions, approvals] = await Promise.all([
			prisma.agentKillRecord.findMany({ where: { ...scope, createdAt: { gte: since } }, orderBy: { createdAt: "desc" }, take: PER_SOURCE, select: { id: true, action: true, trigger: true, createdAt: true } }),
			prisma.gatewayAction.findMany({ where: { ...scope, createdAt: { gte: since } }, orderBy: { createdAt: "desc" }, take: PER_SOURCE, select: { id: true, tool: true, action: true, status: true, createdAt: true } }),
			prisma.agentAuthorizationDecision.findMany({
				where: { ...scope, createdAt: { gte: since }, outcome: { in: ["deny", "needs_approval"] } },
				orderBy: { createdAt: "desc" },
				take: PER_SOURCE,
				select: { id: true, dimension: true, target: true, outcome: true, createdAt: true },
			}),
			prisma.gatewayApproval.findMany({ where: { ...scope, createdAt: { gte: since } }, orderBy: { createdAt: "desc" }, take: PER_SOURCE, select: { id: true, tool: true, status: true, createdAt: true } }),
		]);
		const events: AidTimelineEvent[] = [
			// SHIELD: security drill-down — each event carries its stored record; gateway calls open this agent, not the whole gateway.
			...kills.map((k) => ({ at: k.createdAt.toISOString(), kind: (k.action === "reinstate" ? "reinstate" : "kill") as AidTimelineEvent["kind"], label: k.trigger, outcome: k.action, href, record: { record: "kill_record", id: k.id, action: k.action, trigger: k.trigger, at: k.createdAt.toISOString() } })),
			...actions.map((a) => ({ at: a.createdAt.toISOString(), kind: "gateway" as const, label: a.action ? `${a.tool} (${a.action})` : a.tool, outcome: a.status, href, record: { record: "gateway_action", id: a.id, tool: a.tool, action: a.action ?? null, status: a.status, at: a.createdAt.toISOString() } })),
			...decisions.map((d) => ({ at: d.createdAt.toISOString(), kind: "decision" as const, label: d.target ? `${d.dimension}: ${d.target}` : d.dimension, outcome: d.outcome, href, record: { record: "authorization_decision", id: d.id, dimension: d.dimension, target: d.target ?? null, outcome: d.outcome, at: d.createdAt.toISOString() } })),
			...approvals.map((a) => ({ at: a.createdAt.toISOString(), kind: "approval" as const, label: a.tool, outcome: a.status, href: AID_LINKS.approvals, record: { record: "gateway_approval", id: a.id, tool: a.tool, status: a.status, at: a.createdAt.toISOString() } })),
		];
		return { kind, id: agent.id, name: agent.name, href, events: newestFirst(events), window };
	}
	const rows = await prisma.inboundAgentDecision.findMany({
		where: { databaseConfigId, operatorId: id, checkedAt: { gte: since } },
		orderBy: { checkedAt: "desc" },
		take: AID_LIMITS.timeline,
		select: { id: true, operatorName: true, agentName: true, status: true, decision: true, method: true, route: true, checkedAt: true },
	});
	if (!rows.length) return null;
	const events: AidTimelineEvent[] = rows.map((r) => ({
		at: r.checkedAt.toISOString(),
		kind: "inbound",
		label: [r.agentName, [r.method, r.route].filter(Boolean).join(" ")].filter(Boolean).join(" · "),
		outcome: `${r.status}/${r.decision}`,
		href: AID_LINKS.inbound,
		record: { record: "inbound_decision", id: r.id, agent: r.agentName ?? null, status: r.status, decision: r.decision, method: r.method ?? null, route: r.route ?? null, at: r.checkedAt.toISOString() },
	}));
	return { kind, id, name: rows[0].operatorName || id, href: AID_LINKS.inbound, events: newestFirst(events), window };
}

function newestFirst(events: AidTimelineEvent[]): AidTimelineEvent[] {
	return events.sort((a, b) => b.at.localeCompare(a.at)).slice(0, AID_LIMITS.timeline);
}
