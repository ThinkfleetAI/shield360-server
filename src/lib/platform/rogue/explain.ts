import getMessage from "@/constants/messages";
import type { AttackChainView, ContainmentStatus, NextAction, RogueFactor, RogueScoreView } from "./shared";

// SHIELD: AI Defense — every score and chain in one plain sentence, with
// exactly one next action. Client-safe: the screen, alerts and the response
// record's reasoning all use these, so they always say the same thing.

const MAX_PHRASES = 3;

/** The factors that carry points, strongest first (stable by id on ties). */
export function topFactors(factors: RogueFactor[], n = MAX_PHRASES): RogueFactor[] {
	return factors
		.filter((f) => f.points > 0)
		.sort((a, b) => b.points - a.points || a.id.localeCompare(b.id))
		.slice(0, n);
}

/** "Agent billing-bot: score 82 (high). It called 3 tools it never used before and made 6× its usual calls this hour." */
export function scoreSentence(s: Pick<RogueScoreView, "agentName" | "score" | "level" | "factors">): string {
	const m = getMessage();
	const phrases = topFactors(s.factors).map((f) => m.AIDR_FACTOR_PHRASE(f.id, f.detail));
	return m.AIDR_SCORE_SENTENCE(s.agentName || m.AIDR_UNNAMED_AGENT, s.score, m.AIDR_LEVEL_LABELS[s.level], phrases);
}

/** Factors that only say the agent does something new: a person who knows why can mark it normal. */
const NOVELTY = new Set(["baseline_drift", "new_tools", "unusual_sequence"]);

export function nextActionForScore(s: Pick<RogueScoreView, "score" | "factors">, threshold: number, containment: ContainmentStatus | null): NextAction {
	if (containment === "pending_approval") return "approve";
	if (containment === "contained") return "release";
	const top = topFactors(s.factors, 10);
	if (s.score >= threshold) return "contain";
	if (s.score >= 40 && top.length && top.every((f) => NOVELTY.has(f.id))) return "mark_normal";
	if (s.score >= 40) return "review";
	return "none";
}

type ChainLike = Pick<AttackChainView, "actor" | "stage" | "pace" | "breadth" | "mutation" | "likelihood" | "reasons" | "fastPath">;

/** "203.0.113.7 reached exploitation at machine speed: 140 paths, 12 payload variants. Likely an autonomous attacker (92%)." */
export function chainSentence(c: ChainLike): string {
	const m = getMessage();
	const facts: string[] = [];
	if (c.breadth) facts.push(m.AIDR_CHAIN_PATHS(c.breadth));
	if (c.mutation) facts.push(m.AIDR_CHAIN_VARIANTS(c.mutation));
	const trap = c.reasons.find((r) => r.code === "trap_hit");
	if (trap) facts.push(m.AIDR_CHAIN_TRAPS(trap.value));
	const rasp = c.reasons.find((r) => r.code === "rasp_reached_app");
	if (rasp) facts.push(m.AIDR_CHAIN_RASP(rasp.value));
	return m.AIDR_CHAIN_SENTENCE(c.actor, m.AIDR_STAGE_LABELS[c.stage], m.AIDR_PACE_LABELS[c.pace], facts, Math.round(c.likelihood * 100), c.fastPath ? m.AIDR_FAST_PATH_LABELS[c.fastPath] : null);
}

export function nextActionForChain(c: Pick<AttackChainView, "confirmed" | "likelihood">, responseOutcome: string | null): NextAction {
	if (responseOutcome === "pending_approval") return "approve";
	if (responseOutcome === "blocked" || responseOutcome === "challenged") return "release";
	if (c.confirmed && responseOutcome !== "undone" && responseOutcome !== "rejected") return "contain";
	return c.likelihood >= 0.5 ? "review" : "none";
}
