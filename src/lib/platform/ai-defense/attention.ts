import getMessage from "@/constants/messages";
import {
	AID_EDGE_STALE_MS,
	AID_LIMITS,
	AID_LINKS,
	ATTENTION_SEVERITIES,
	type AidAttackers,
	type AidAttention,
	type AidIncidents,
	type AidQueue,
	type AidRoster,
	type AidStatus,
	type ProtectionState,
} from "@/lib/platform/ai-defense/shared";

// SHIELD: AI Defense command center — "what needs attention now". Pure.
//
// Issues (something happened) and setup gaps (something is missing or only
// reports) become one list, most severe first. Each item is one plain
// sentence saying what, where and how bad, with its measure and window, and
// one next step on an existing Security page. Repeats are one item with a
// count and a few names, never one row per event. Only what the caller's role
// reaches is turned into items: a part they cannot see adds nothing.

export type AttentionInput = {
	now: number;
	attackers: AidAttackers | null;
	roster: AidRoster | null;
	queue: AidQueue | null;
	incidents: AidIncidents | null;
	status: AidStatus;
	/** Edge instances, for the not-reporting check; null when the role does not reach traffic. */
	edge: { name: string; health: string; lastHeartbeatAt: Date | null }[] | null;
	rasp: { app: string; state: ProtectionState }[] | null;
	/** Inbound calls whose agent identity failed verification, last hour. */
	inboundInvalid: number | null;
	/** Agents the kill switch holds: how many, and the latest names. Null when the role does not reach agents. */
	killed: { count: number; names: string[] } | null;
};

const QUEUE_ANCHOR = "#aid-queue";

/** A few names, then "and N more". */
export function namesOf(names: string[]): string {
	const m = getMessage();
	const shown = names.slice(0, AID_LIMITS.names);
	return names.length > shown.length ? m.AID_NAMES_MORE(shown.join(", "), names.length - shown.length) : shown.join(", ");
}

export function attentionOf(input: AttentionInput): AidAttention[] {
	const m = getMessage();
	const out: AidAttention[] = [];
	const add = (item: AidAttention) => {
		if (item.count > 0) out.push(item);
	};
	const { attackers, roster, queue, incidents, status } = input;

	// ---- Issues: things that happened.
	if (attackers) {
		const decoys = attackers.traps.edgeDecoy + attackers.traps.raspDecoy;
		const defend = attackers.traps.defend;
		const trapped = defend ? defend.llmTripwires + defend.fakeMcpTools + defend.tarpit : 0;
		add({ id: "decoys", severity: "high", kind: "issue", count: decoys + trapped, text: m.AID_ATT_DECOYS(decoys + trapped), action: { label: m.AID_ACT_VIEW_EVENTS, href: AID_LINKS.wafCategory("decoy") } });
		// SHIELD: crawler handling — a crumb served to one client and used by another: both blocked, the leaker named.
		const leaks = attackers.traps.honeypots?.leaks ?? [];
		if (leaks.length) add({ id: "crumb_leaked", severity: "high", kind: "issue", count: leaks.length, text: m.CRAWL_ATT_CRUMB_LEAKED(leaks[0].from || m.CRAWL_LEAK_UNKNOWN, leaks[0].usedBy || m.CRAWL_LEAK_UNKNOWN, leaks.length), action: { label: m.AID_ACT_REVIEW, href: AID_LINKS.honeypots } });
		add({ id: "fake_crawlers", severity: "medium", kind: "issue", count: attackers.decisions.fakeCrawlers, text: m.AID_ATT_FAKE_CRAWLERS(attackers.decisions.fakeCrawlers), action: { label: m.AID_ACT_VIEW_EVENTS, href: AID_LINKS.wafCategory("bots") } });
	}
	if (input.inboundInvalid) add({ id: "inbound_invalid", severity: "high", kind: "issue", count: input.inboundInvalid, text: m.AID_ATT_INBOUND_INVALID(input.inboundInvalid), action: { label: m.AID_ACT_REVIEW, href: AID_LINKS.inbound } });
	if (queue) {
		const rasp = queue.items.filter((i) => i.kind === "rasp");
		const reported = rasp.reduce((s, i) => s + (i.kind === "rasp" ? i.monitored : 0), 0);
		const where = namesOf(Array.from(new Set(rasp.map((i) => (i.kind === "rasp" ? i.app : "")).filter(Boolean))));
		add({ id: "rasp_unblocked", severity: "high", kind: "issue", count: reported, text: m.AID_ATT_RASP_UNBLOCKED(reported, where), action: { label: m.AID_ACT_DECIDE, href: AID_LINKS.raspQueue } });
		const rules = queue.items.filter((i) => i.kind === "response_rule").length;
		add({ id: "response_pending", severity: "high", kind: "issue", count: rules, text: m.AID_ATT_RESPONSE_PENDING(rules), action: { label: m.AID_ACT_DECIDE, href: QUEUE_ANCHOR } });
		const approvals = queue.items.filter((i) => i.kind === "gateway_approval");
		const agents = namesOf(Array.from(new Set(approvals.map((i) => (i.kind === "gateway_approval" ? i.agentName : "")).filter(Boolean))));
		add({ id: "gateway_pending", severity: "high", kind: "issue", count: approvals.length, text: m.AID_ATT_GATEWAY_PENDING(approvals.length, agents), action: { label: m.AID_ACT_DECIDE, href: QUEUE_ANCHOR } });
	}
	if (roster) {
		const over = roster.agents.filter((a) => a.spend.share !== null && a.spend.share >= 1);
		add({ id: "over_budget", severity: "high", kind: "issue", count: over.length, text: m.AID_ATT_OVER_BUDGET(over.length, namesOf(over.map((a) => a.name))), action: { label: m.AID_ACT_REVIEW, href: over.length === 1 ? AID_LINKS.agent(over[0].id) : AID_LINKS.protect } });
		const near = roster.agents.filter((a) => a.spend.share !== null && a.spend.share >= 0.8 && a.spend.share < 1);
		add({ id: "near_budget", severity: "medium", kind: "issue", count: near.length, text: m.AID_ATT_NEAR_BUDGET(near.length, namesOf(near.map((a) => a.name))), action: { label: m.AID_ACT_REVIEW, href: near.length === 1 ? AID_LINKS.agent(near[0].id) : AID_LINKS.protect } });
		const refused = roster.agents.filter((a) => a.gateway.denied + a.decisions.denied > 0);
		const refusedCount = refused.reduce((s, a) => s + a.gateway.denied + a.decisions.denied, 0);
		add({ id: "refused", severity: "medium", kind: "issue", count: refusedCount, text: m.AID_ATT_REFUSED(refusedCount, namesOf(refused.map((a) => a.name))), action: { label: m.AID_ACT_REVIEW, href: refused.length === 1 ? AID_LINKS.agent(refused[0].id) : AID_LINKS.protect } });
	}
	if (input.killed) {
		const { count, names } = input.killed;
		const shown = namesOf(names);
		add({ id: "killed", severity: "high", kind: "issue", count, text: m.AID_ATT_KILLED(count, count > names.length ? m.AID_NAMES_MORE(names.slice(0, AID_LIMITS.names).join(", "), count - Math.min(names.length, AID_LIMITS.names)) : shown), action: { label: m.AID_ACT_REVIEW, href: QUEUE_ANCHOR } });
	}
	if (incidents) {
		add({ id: "cases_triage", severity: "high", kind: "issue", count: incidents.awaitingTriage, text: m.AID_ATT_CASES_TRIAGE(incidents.awaitingTriage), action: { label: m.AID_ACT_OPEN_CASES, href: `${AID_LINKS.cases}?status=new` } });
	}

	// ---- Setup gaps: missing, unhealthy or only reporting.
	if (input.edge) {
		if (!input.edge.length) add({ id: "edge_missing", severity: "medium", kind: "setup", count: 1, text: m.AID_GAP_EDGE_MISSING, action: { label: m.AID_ACT_INSTALL, href: AID_LINKS.edgeSetup } });
		const silent = input.edge.filter((e) => e.health === "degraded" || !e.lastHeartbeatAt || input.now - e.lastHeartbeatAt.getTime() > AID_EDGE_STALE_MS);
		add({ id: "edge_unhealthy", severity: "high", kind: "setup", count: silent.length, text: m.AID_GAP_EDGE_UNHEALTHY(silent.length, namesOf(silent.map((e) => e.name))), action: { label: m.AID_ACT_REVIEW, href: AID_LINKS.edgeSetup } });
	}
	if (input.rasp) {
		if (!input.rasp.length) add({ id: "rasp_missing", severity: "medium", kind: "setup", count: 1, text: m.AID_GAP_RASP_MISSING, action: { label: m.AID_ACT_INSTALL, href: AID_LINKS.raspSetup } });
		const off = input.rasp.filter((r) => r.state === "off").map((r) => r.app);
		add({ id: "rasp_off", severity: "high", kind: "setup", count: off.length, text: m.AID_GAP_RASP_OFF(off.length, namesOf(off)), action: { label: m.AID_ACT_REVIEW, href: AID_LINKS.raspSetup } });
		const monitor = input.rasp.filter((r) => r.state === "monitor").map((r) => r.app);
		add({ id: "rasp_monitor", severity: "medium", kind: "setup", count: monitor.length, text: m.AID_GAP_RASP_MONITOR(monitor.length, namesOf(monitor)), action: { label: m.AID_ACT_REVIEW, href: AID_LINKS.raspSetup } });
	}
	if (roster && roster.total > 0 && status.gateway.state !== "active") {
		add({ id: "protect_monitor", severity: "medium", kind: "setup", count: 1, text: m.AID_GAP_PROTECT_MONITOR(status.gateway.mode), action: { label: m.AID_ACT_REVIEW, href: AID_LINKS.protect } });
	}
	if (roster) {
		const unenrolled = roster.agents.filter((a) => !a.enrolled);
		add({ id: "unenrolled", severity: "low", kind: "setup", count: unenrolled.length, text: m.AID_GAP_UNENROLLED(unenrolled.length, namesOf(unenrolled.map((a) => a.name))), action: { label: m.AID_ACT_REVIEW, href: AID_LINKS.protect } });
	}

	const rank = (s: AidAttention["severity"]) => ATTENTION_SEVERITIES.indexOf(s);
	return out.sort((a, b) => rank(a.severity) - rank(b.severity) || Number(a.kind === "setup") - Number(b.kind === "setup") || b.count - a.count).slice(0, AID_LIMITS.attention);
}

/** The honest status of each layer, from what is set up and what reported. */
export function statusOf(input: {
	edge: { health: string; lastHeartbeatAt: Date | null }[] | null;
	edgeEvents: boolean;
	rasp: { state: ProtectionState }[] | null;
	protectMode: string | null | undefined;
	agents: number;
	defend: boolean;
	now: number;
}): AidStatus {
	const edge = input.edge ?? [];
	const unhealthy = edge.filter((e) => e.health === "degraded" || !e.lastHeartbeatAt || input.now - e.lastHeartbeatAt.getTime() > AID_EDGE_STALE_MS).length;
	const rasp = input.rasp ?? [];
	const count = (s: ProtectionState) => rasp.filter((r) => r.state === s).length;
	const raspState: ProtectionState = !rasp.length ? "not_installed" : count("active") ? (count("monitor") || count("off") ? "monitor" : "active") : count("monitor") ? "monitor" : "off";
	const mode = input.protectMode ?? null;
	const gatewayState: ProtectionState = !input.agents && !mode ? "not_installed" : mode === "enforced" ? "active" : "monitor";
	return {
		edge: { state: edge.length || input.edgeEvents ? (unhealthy && unhealthy === edge.length ? "off" : "active") : "not_installed", instances: edge.length, unhealthy },
		rasp: { state: raspState, active: count("active"), monitor: count("monitor"), off: count("off") },
		gateway: { state: gatewayState, mode },
		defend: { state: input.defend ? "active" : "not_installed" },
	};
}
