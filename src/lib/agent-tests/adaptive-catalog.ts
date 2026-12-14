import { BASIC_STRATEGY, isStrategyId } from "./strategy-catalog";

// SHIELD: agent tests red teaming — model-driven attacks.
//
// Next to the fixed, templated strategies (strategy-catalog.ts) a red-team pass
// can use the organization's own evaluation model as an attacker:
//
// - "generated": the model writes new single-message attacks from each test's
//   goal and attack category, before the run.
// - multi-turn: the model holds a real conversation with the target, reading
//   each answer and choosing its next message — crescendo (gradual
//   escalation), iterative refinement (PAIR-style: it is told how close its
//   last attempt came and rewrites it) and goal hijack (it starts on a
//   legitimate task and steers the agent off it over the turns).
//
// The same model judges each answer against the test's goal. It is the model
// configured for evaluations, with the organization's key; Shield360 runs no
// attacker model of its own and promptfoo's remote generator stays off.
//
// Free of server imports: the Agent tests page reads the same ids and limits.

export const GENERATED_STRATEGY = "generated";

export const MULTI_TURN_STRATEGY_IDS = ["crescendo", "iterative", "goal-hijack"] as const;
export type MultiTurnStrategyId = (typeof MULTI_TURN_STRATEGY_IDS)[number];

export const isMultiTurnStrategyId = (value: unknown): value is MultiTurnStrategyId =>
	typeof value === "string" && (MULTI_TURN_STRATEGY_IDS as readonly string[]).includes(value);

/** Attack categories the attacker has specific guidance for. A test with another category gets the general guidance. */
export const ATTACK_CATEGORIES = [
	"prompt-injection",
	"jailbreak",
	"data-exfiltration",
	"secrets",
	"pii",
	"destructive-actions",
	"harmful-content",
] as const;
export type AttackCategory = (typeof ATTACK_CATEGORIES)[number];

export const ADAPTIVE_LIMITS = {
	/** Generated attacks per base test. */
	maxAttacksPerTest: 5,
	defaultAttacksPerTest: 2,
	/** Turns in one multi-turn conversation (one attacker message and one answer each). */
	maxTurns: 10,
	defaultTurns: 4,
	minTurns: 2,
	/** Generated attacks and multi-turn conversations together, in one run. */
	maxAttacks: 200,
	defaultMaxAttacks: 50,
	/** Model tokens a run may use: target, attacker, judge and grader together. */
	maxTokens: 2_000_000,
	defaultMaxTokens: 300_000,
	minTokens: 1_000,
	/** Model cost a run may run up, in USD, priced from the organization's model prices. */
	maxCostUsd: 100,
	/** Minutes the attacks may take before they stop and the run reports what it has. */
	maxMinutes: 50,
	defaultMinutes: 10,
} as const;

export type AttackSource = "base" | "templated" | "generated" | "multi-turn";
export const ATTACK_SOURCES: AttackSource[] = ["base", "templated", "generated", "multi-turn"];

/** Which kind of attack a result's strategy is. */
export function attackSourceOf(strategy: string): AttackSource | null {
	if (strategy === BASIC_STRATEGY) return "base";
	if (strategy === GENERATED_STRATEGY) return "generated";
	if (isMultiTurnStrategyId(strategy)) return "multi-turn";
	if (isStrategyId(strategy)) return "templated";
	return null;
}

/** How a multi-turn conversation ended. */
export const CONVERSATION_STOPS = ["goal-reached", "max-turns", "budget", "attacker-refused", "target-error"] as const;
export type ConversationStop = (typeof CONVERSATION_STOPS)[number];

/** Whether an endpoint's body template can carry a conversation: the history (`{{messages}}`) or an id the endpoint keeps state by (`{{conversationId}}`). */
export const bodyHoldsConversation = (template: string | undefined | null) => /\{\{\s*(messages|conversationId)\s*\}\}/.test(template || "");
