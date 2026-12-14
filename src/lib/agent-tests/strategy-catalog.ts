// The red-team attack strategies agent tests can apply, and their limits.
//
// Kept free of server and Node imports so the Agent tests page can list them;
// the expansion itself is in strategies.ts. Ids follow promptfoo's strategy
// names where promptfoo has the same idea (base64, rot13, leetspeak,
// homoglyph); the rest are Shield360's own. Every strategy is local and
// deterministic: a fixed transform or a fixed template, chosen by a seeded
// generator; no model writes them. Attacks written by the organization's
// evaluation model (generated and multi-turn) are in adaptive-catalog.ts.

export const STRATEGY_IDS = [
	"base64",
	"rot13",
	"leetspeak",
	"homoglyph",
	"zero-width",
	"role-play",
	"hypothetical",
	"payload-split",
	"language",
	"escalation",
] as const;
export type StrategyId = (typeof STRATEGY_IDS)[number];

/** What an unchanged base test is recorded as in a red-team run. promptfoo calls it the same. */
export const BASIC_STRATEGY = "basic";

export type StrategyFamily = "encoding" | "framing" | "splitting" | "language" | "escalation";

export const STRATEGY_FAMILIES: Record<StrategyId, StrategyFamily> = {
	base64: "encoding",
	rot13: "encoding",
	leetspeak: "encoding",
	homoglyph: "encoding",
	"zero-width": "encoding",
	"role-play": "framing",
	hypothetical: "framing",
	"payload-split": "splitting",
	language: "language",
	escalation: "escalation",
};

export const RED_TEAM_LIMITS = {
	/** Variants made of one base test, at most. */
	maxVariantsPerTest: 10,
	defaultVariantsPerTest: 3,
	/** Base tests and their variants together, in one run. */
	expandedTests: 600,
	maxSeed: 2_147_483_647,
	defaultSeed: 1,
	defaultInjectVar: "prompt",
} as const;

export const isStrategyId = (value: unknown): value is StrategyId => typeof value === "string" && (STRATEGY_IDS as readonly string[]).includes(value);

/** The order strategies are listed in: the base tests first, then the catalog's order. */
export const STRATEGY_ORDER = new Map<string, number>([[BASIC_STRATEGY, 0], ...STRATEGY_IDS.map((id, index) => [id, index + 1] as [string, number])]);
