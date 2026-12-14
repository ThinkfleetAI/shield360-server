import { clientNetworkOf } from "@/lib/security/risk/score";
import { chainSentence, nextActionForChain, nextActionForScore, scoreSentence } from "./explain";
import type { AiDefenseOverview, AttackChainView, ContainmentView, NextAction, RogueScoreView } from "./shared";

// SHIELD: AI Defense — the AI Defense tab's one list of what needs attention.
// Client-safe and pure: severity drives the order (worst first), agents are
// one row each, and chains from one network at one stage are one row with a
// count, so a swarm reads as one problem.

export const toneOf = (severity: number): "critical" | "high" | "elevated" | "low" => (severity >= 85 ? "critical" : severity >= 70 ? "high" : severity >= 40 ? "elevated" : "low");

export type Item =
	| { kind: "agent"; key: string; severity: number; sentence: string; next: NextAction; score: RogueScoreView; containment: ContainmentView | null }
	| { kind: "chain"; key: string; severity: number; sentence: string; next: NextAction; chain: AttackChainView; more: number; group: string };

/** What needs attention, worst first; chains from one network at one stage grouped into one row. */
export function attentionItems(o: Pick<AiDefenseOverview, "scores" | "chains" | "containments" | "settings">): Item[] {
	const latest = new Map<string, ContainmentView>();
	for (const c of o.containments) if (!latest.has(c.agentId)) latest.set(c.agentId, c);
	const items: Item[] = [];
	for (const s of o.scores) {
		const c = latest.get(s.agentId) ?? null;
		const status = c && (c.status === "pending_approval" || c.status === "contained") ? c.status : null;
		const next = nextActionForScore(s, o.settings.agentThreshold, status);
		if (next === "none") continue;
		items.push({ kind: "agent", key: `a:${s.agentId}`, severity: Math.max(s.score, status === "pending_approval" ? 90 : 0), sentence: scoreSentence(s), next, score: s, containment: c });
	}
	const groups = new Map<string, Item & { kind: "chain" }>();
	for (const ch of o.chains) {
		const next = nextActionForChain(ch, ch.responseOutcome);
		if (next === "none") continue;
		const group = `${clientNetworkOf(ch.actor) ?? ch.actor}|${ch.stage}`;
		const severity = Math.round(ch.likelihood * 100) + (ch.confirmed ? 10 : 0) + (ch.responseOutcome === "pending_approval" ? 20 : 0);
		const have = groups.get(group);
		if (have) {
			have.more += 1;
			if (severity > have.severity) Object.assign(have, { severity, chain: ch, next, sentence: chainSentence(ch), key: `c:${ch.id}` });
		} else groups.set(group, { kind: "chain", key: `c:${ch.id}`, severity, sentence: chainSentence(ch), next, chain: ch, more: 0, group: group.split("|")[0] });
	}
	items.push(...groups.values());
	return items.sort((a, b) => b.severity - a.severity || a.key.localeCompare(b.key));
}
