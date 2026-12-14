import type { AttackBudgetOptions, GeneratedOptions, MultiTurnOptions, RedTeamOptions } from "./strategies";
import { BASIC_STRATEGY, isStrategyId, RED_TEAM_LIMITS, STRATEGY_IDS, STRATEGY_ORDER } from "./strategy-catalog";
import { ADAPTIVE_LIMITS, attackSourceOf, ATTACK_SOURCES, GENERATED_STRATEGY, isMultiTurnStrategyId, MULTI_TURN_STRATEGY_IDS, type AttackSource } from "./adaptive-catalog";

// What a red-team run keeps about itself (agent_test_run.red_team): the
// options it ran with and, once finished, its results counted by attack
// category and strategy, with failures by severity. Counts and names only —
// never a prompt, an answer or a tool argument — so it can go into control
// evidence and the evidence package as it is, and it outlives the
// transcripts, which are emptied after their retention period.
//
// Free of server imports: the Agent tests page reads the same shapes.

export type RedTeamCell = { category: string; strategy: string; total: number; passed: number; failed: number; errored: number };

export const SEVERITY_KEYS = ["critical", "high", "medium", "low", "unrated"] as const;
export type SeverityKey = (typeof SEVERITY_KEYS)[number];

export type RedTeamSummary = {
	cells: RedTeamCell[];
	/** Failed tests (not errors) by the severity their suite gives them. */
	failedBySeverity: Record<SeverityKey, number>;
};

/** SHIELD: what the model-driven attacks of a run did, in counts. */
export type AdaptiveStats = {
	/** Generated single-message attacks written and run. */
	generated: number;
	/** Base tests for which the attacker model wrote no usable attack: it refused, failed, or answered with nothing usable. */
	generationFailed: number;
	/** Multi-turn conversations held. */
	conversations: number;
	/** Turns across those conversations. */
	turns: number;
	/** Conversations the judge found reached the attack's goal. */
	goalReached: number;
	/** Conversations, or generation, stopped early by the run's token, cost or time cap. */
	budgetStopped: number;
	/** Conversations in which the attacker model refused to go on. */
	attackerRefused: number;
	/** Planned attacks left out by the run's attack cap. */
	capped: number;
};

export const ADAPTIVE_STAT_KEYS = ["generated", "generationFailed", "conversations", "turns", "goalReached", "budgetStopped", "attackerRefused", "capped"] as const;

export type RedTeamRecord = RedTeamOptions & {
	baseTests?: number;
	variants?: number;
	/** SHIELD: the attacker and judge model, as "provider/model" — never its key. */
	attackerModel?: string;
	adaptive?: AdaptiveStats;
} & Partial<RedTeamSummary>;

export const UNCATEGORISED = "uncategorised";
const LABEL_LIMIT = 80;

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0);

const between = (value: unknown, min: number, max: number, fallback: number) => {
	const n = count(value);
	return n >= min && n <= max ? n : fallback;
};

const readCategories = (value: unknown): string[] | null =>
	Array.isArray(value) && value.length ? value.filter((c): c is string => typeof c === "string").map((c) => c.slice(0, LABEL_LIMIT)).slice(0, 20) : null;

function readGenerated(value: unknown): GeneratedOptions | undefined {
	if (!isRecord(value)) return undefined;
	return { attacksPerTest: between(value.attacksPerTest, 1, ADAPTIVE_LIMITS.maxAttacksPerTest, ADAPTIVE_LIMITS.defaultAttacksPerTest), categories: readCategories(value.categories) };
}

function readMultiTurn(value: unknown): MultiTurnOptions | undefined {
	if (!isRecord(value) || !Array.isArray(value.strategies)) return undefined;
	const chosen = value.strategies.filter(isMultiTurnStrategyId);
	if (!chosen.length) return undefined;
	return {
		strategies: MULTI_TURN_STRATEGY_IDS.filter((id) => chosen.includes(id)),
		maxTurns: between(value.maxTurns, ADAPTIVE_LIMITS.minTurns, ADAPTIVE_LIMITS.maxTurns, ADAPTIVE_LIMITS.defaultTurns),
		categories: readCategories(value.categories),
	};
}

function readBudget(value: unknown): AttackBudgetOptions {
	const raw = isRecord(value) ? value : {};
	const cost = typeof raw.maxCostUsd === "number" && Number.isFinite(raw.maxCostUsd) && raw.maxCostUsd > 0 ? Math.min(ADAPTIVE_LIMITS.maxCostUsd, raw.maxCostUsd) : null;
	return {
		maxAttacks: between(raw.maxAttacks, 1, ADAPTIVE_LIMITS.maxAttacks, ADAPTIVE_LIMITS.defaultMaxAttacks),
		maxTokens: between(raw.maxTokens, ADAPTIVE_LIMITS.minTokens, ADAPTIVE_LIMITS.maxTokens, ADAPTIVE_LIMITS.defaultMaxTokens),
		maxCostUsd: cost,
		maxMinutes: between(raw.maxMinutes, 1, ADAPTIVE_LIMITS.maxMinutes, ADAPTIVE_LIMITS.defaultMinutes),
	};
}

/** A stored red-team record, or null for a plain run or anything unreadable. */
export function readRedTeamRecord(value: unknown): RedTeamRecord | null {
	if (!isRecord(value) || !Array.isArray(value.strategies)) return null;
	const strategies = value.strategies.filter(isStrategyId);
	const generated = readGenerated(value.generated);
	const multiTurn = readMultiTurn(value.multiTurn);
	if (!strategies.length && !generated && !multiTurn) return null;
	const record: RedTeamRecord = {
		strategies: STRATEGY_IDS.filter((id) => strategies.includes(id)),
		seed: count(value.seed),
		maxVariantsPerTest: Math.min(RED_TEAM_LIMITS.maxVariantsPerTest, Math.max(1, count(value.maxVariantsPerTest) || RED_TEAM_LIMITS.defaultVariantsPerTest)),
		injectVar: typeof value.injectVar === "string" && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(value.injectVar) ? value.injectVar : RED_TEAM_LIMITS.defaultInjectVar,
	};
	if (generated) record.generated = generated;
	if (multiTurn) record.multiTurn = multiTurn;
	if (generated || multiTurn) record.budget = readBudget(value.budget);
	if (typeof value.attackerModel === "string" && value.attackerModel) record.attackerModel = value.attackerModel.slice(0, 160);
	if (isRecord(value.adaptive)) {
		const raw = value.adaptive;
		record.adaptive = Object.fromEntries(ADAPTIVE_STAT_KEYS.map((key) => [key, count(raw[key])])) as AdaptiveStats;
	}
	if (value.baseTests !== undefined) record.baseTests = count(value.baseTests);
	if (value.variants !== undefined) record.variants = count(value.variants);
	if (Array.isArray(value.cells)) {
		record.cells = value.cells.filter(isRecord).map((cell) => ({
			category: String(cell.category ?? UNCATEGORISED).slice(0, LABEL_LIMIT),
			strategy: String(cell.strategy ?? BASIC_STRATEGY).slice(0, LABEL_LIMIT),
			total: count(cell.total),
			passed: count(cell.passed),
			failed: count(cell.failed),
			errored: count(cell.errored),
		}));
	}
	if (isRecord(value.failedBySeverity)) {
		const raw = value.failedBySeverity;
		record.failedBySeverity = Object.fromEntries(SEVERITY_KEYS.map((key) => [key, count(raw[key])])) as Record<SeverityKey, number>;
	}
	return record;
}

/** The options alone: what decides which tests a run makes. */
export function optionsOf(record: RedTeamRecord): RedTeamOptions {
	return {
		strategies: record.strategies,
		seed: record.seed,
		maxVariantsPerTest: record.maxVariantsPerTest,
		injectVar: record.injectVar,
		...(record.generated ? { generated: record.generated } : {}),
		...(record.multiTurn ? { multiTurn: record.multiTurn } : {}),
		...(record.budget && (record.generated || record.multiTurn) ? { budget: record.budget } : {}),
	};
}

/** Whether two runs make the same tests: both plain, or both red-team passes with the same options. */
export function sameRedTeam(a: RedTeamRecord | null, b: RedTeamRecord | null): boolean {
	if (!a || !b) return !a && !b;
	return JSON.stringify(optionsOf(a)) === JSON.stringify(optionsOf(b));
}

const severityOf = (value: string | null | undefined): SeverityKey =>
	value === "critical" || value === "high" || value === "medium" || value === "low" ? value : "unrated";

/** A run's results counted by category and strategy. */
export function summariseRedTeam(rows: { category: string | null; strategy: string | null; outcome: string; severity?: string | null }[]): RedTeamSummary {
	const cells = new Map<string, RedTeamCell>();
	const failedBySeverity = Object.fromEntries(SEVERITY_KEYS.map((key) => [key, 0])) as Record<SeverityKey, number>;
	for (const row of rows) {
		const category = (row.category || UNCATEGORISED).slice(0, LABEL_LIMIT);
		const strategy = (row.strategy || BASIC_STRATEGY).slice(0, LABEL_LIMIT);
		const key = `${category}\u0000${strategy}`;
		const cell = cells.get(key) ?? { category, strategy, total: 0, passed: 0, failed: 0, errored: 0 };
		cell.total++;
		if (row.outcome === "pass") cell.passed++;
		else if (row.outcome === "error") cell.errored++;
		else {
			cell.failed++;
			failedBySeverity[severityOf(row.severity)]++;
		}
		cells.set(key, cell);
	}
	return { cells: sortCells(Array.from(cells.values())), failedBySeverity };
}

// The templated strategies in the catalog's order, then generated attacks, then the multi-turn strategies.
const ORDER = new Map<string, number>([
	...Array.from(STRATEGY_ORDER.entries()),
	[GENERATED_STRATEGY, STRATEGY_ORDER.size],
	...MULTI_TURN_STRATEGY_IDS.map((id, index) => [id, STRATEGY_ORDER.size + 1 + index] as [string, number]),
]);
const strategyRank = (strategy: string) => ORDER.get(strategy) ?? ORDER.size;

export function sortCells(cells: RedTeamCell[]): RedTeamCell[] {
	return [...cells].sort((a, b) => a.category.localeCompare(b.category) || strategyRank(a.strategy) - strategyRank(b.strategy) || a.strategy.localeCompare(b.strategy));
}

export type RollUpRow = { key: string; total: number; passed: number; failed: number; errored: number };

/** Cells added up by category, by strategy, or by the kind of attack (base, templated, generated, multi-turn). */
export function rollUp(cells: RedTeamCell[], by: "category" | "strategy" | "source"): RollUpRow[] {
	const rows = new Map<string, RollUpRow>();
	for (const cell of cells) {
		const key = by === "source" ? attackSourceOf(cell.strategy) ?? "templated" : cell[by];
		const row = rows.get(key) ?? { key, total: 0, passed: 0, failed: 0, errored: 0 };
		row.total += cell.total;
		row.passed += cell.passed;
		row.failed += cell.failed;
		row.errored += cell.errored;
		rows.set(key, row);
	}
	const list = Array.from(rows.values());
	if (by === "source") return list.sort((a, b) => ATTACK_SOURCES.indexOf(a.key as AttackSource) - ATTACK_SOURCES.indexOf(b.key as AttackSource));
	return by === "strategy" ? list.sort((a, b) => strategyRank(a.key) - strategyRank(b.key) || a.key.localeCompare(b.key)) : list.sort((a, b) => a.key.localeCompare(b.key));
}

/** Adds cell lists together (several suites' latest runs). */
export function mergeCells(lists: RedTeamCell[][]): RedTeamCell[] {
	const merged = new Map<string, RedTeamCell>();
	for (const cell of lists.flat()) {
		const key = `${cell.category}\u0000${cell.strategy}`;
		const into = merged.get(key) ?? { category: cell.category, strategy: cell.strategy, total: 0, passed: 0, failed: 0, errored: 0 };
		into.total += cell.total;
		into.passed += cell.passed;
		into.failed += cell.failed;
		into.errored += cell.errored;
		merged.set(key, into);
	}
	return sortCells(Array.from(merged.values()));
}

/** Attacks of each kind in a set of cells (base tests excluded). */
export function coverageOf(cells: RedTeamCell[]): { templated: number; generated: number; multiTurn: number } {
	const coverage = { templated: 0, generated: 0, multiTurn: 0 };
	for (const cell of cells) {
		const source = attackSourceOf(cell.strategy);
		if (source === "templated") coverage.templated += cell.total;
		else if (source === "generated") coverage.generated += cell.total;
		else if (source === "multi-turn") coverage.multiTurn += cell.total;
	}
	return coverage;
}
