import prisma from "@/lib/prisma";
import {
	getChatModelCostPerM,
	promptTokensIncludeCache,
} from "@/lib/platform/pricing/chat-cost";
import {
	ModelPrice,
	loadModelPrices,
	matchModelPrice,
	providerForTool,
} from "@/lib/platform/collector/pricing";
import { readCollector, Window } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";

// What AI actually costs, and what it would have cost.
//
// Two numbers, because one would be a lie either way. Usage on a subscription
// costs nothing per token — the money is the seat, spent whether anyone types
// or not — while API-key usage is billed by consumption. Reporting only
// consumption invents spend that never happened; reporting only the seat hides
// what the tokens were worth.
//
// So every figure here comes in a pair:
//
//   billed          what leaves the bank: seats held, plus metered usage.
//   apiEquivalent   what those tokens would have cost at list API rates.
//
// The gap between them is the case for (or against) the subscription.

/** Dimensions a spend report can be grouped by. */
export const SPEND_DIMENSIONS = {
	user: "user_name",
	machine: "host_name",
	tool: "tool",
	model: "model",
	project: "project",
	plan: "plan",
} as const;

export type SpendDimension = keyof typeof SPEND_DIMENSIONS;

export type Coverage =
	/** A seat on a tracked subscription pays for this. */
	| "subscription"
	/** Billed by the token. */
	| "metered"
	/** Reported as subscription use, but no tracked seat covers it. */
	| "untracked";

export type SpendGroup = {
	/** The dimension value, when grouped. */
	label: string;
	tool: string;
	model: string;
	userName: string;
	authType: string;
	plan: string;
	responses: number;
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
	apiEquivalentCost: number;
	/** Metered usage only; covered usage bills through its seat. */
	meteredCost: number;
	coverage: Coverage;
	/** How the price was found: exact, a same-family fallback, or not at all. */
	priceBasis: "exact" | "family" | "unpriced";
	pricedAs?: string;
	/** The local tool allows subscription usage to spill into billed overage. */
	overageEnabled: boolean;
	/** Collector identity is reported by the endpoint until directory binding verifies it. */
	identitySource: "reported" | "missing";
	dataGaps: SpendDataGapKey[];
};

export type SeatSummary = {
	subscriptionId: string;
	name: string;
	vendor: string;
	plan: string;
	currency: string;
	seatCostMonthly: number;
	seatsPurchased: number;
	seatsAssigned: number;
	/** Assigned seats whose person reported no usage in the window. */
	idleSeats: string[];
	/** Cost of this subscription over the window, its charges included. */
	windowCost: number;
	/** Extra usage and other one-off charges dated inside the window. */
	chargeCost: number;
};

export type SpendReport = {
	billed: number;
	apiEquivalent: number;
	seatCost: number;
	meteredCost: number;
	groups: SpendGroup[];
	subscriptions: SeatSummary[];
	/** People reporting subscription use that no tracked seat covers. */
	untrackedUsers: { userName: string; tool: string; plan: string; responses: number }[];
	/** Models no price could be found for where that changes the bill. */
	unpricedModels: string[];
	/**
	 * Every model with usage and no price, plan-covered ones included: what
	 * the API-equivalent figure leaves out. Excluded from that total, never
	 * counted as $0.
	 */
	unpricedAtApiModels: string[];
	dataQuality: SpendDataQuality;
	recommendations: SpendRecommendation[];
	/** Subscription-covered usage value where the tool says overage can be billed. */
	overageRiskValue: number;
	currency: string;
};

export type SpendDataGapKey =
	| "missing_user"
	| "missing_model"
	| "missing_tokens"
	| "unpriced_model"
	| "untracked_subscription";

export type SpendDataGap = {
	key: SpendDataGapKey;
	label: string;
	severity: "low" | "medium" | "high";
	responses: number;
};

export type SpendDataQuality = {
	score: number;
	totalResponses: number;
	pricedResponses: number;
	unpricedResponses: number;
	reportedIdentityResponses: number;
	verifiedIdentityResponses: number;
	gaps: SpendDataGap[];
};

export type SpendRecommendation = {
	id: string;
	kind: "pricing" | "identity" | "subscription" | "seat" | "collection";
	severity: "info" | "warning" | "critical";
	title: string;
	detail: string;
	impact?: number;
};

export const MS_PER_MONTH = 30 * 24 * 60 * 60 * 1000;

function csv(value: string): string[] {
	return (value || "")
		.split(",")
		.map((entry) => entry.trim().toLowerCase())
		.filter(Boolean);
}

/** ClickHouse literal for a date we produced ourselves. */
function ch(date: Date) {
	return `parseDateTimeBestEffort('${date.toISOString().slice(0, 19).replace("T", " ")}')`;
}

export type UsageRow = {
	label?: unknown;
	tool?: unknown;
	model?: unknown;
	user_name?: unknown;
	auth_type?: unknown;
	plan?: unknown;
	overage_enabled?: unknown;
	responses?: unknown;
	input_tokens?: unknown;
	output_tokens?: unknown;
	cache_read_tokens?: unknown;
	cache_write_tokens?: unknown;
	/** The one-hour part of cache_write_tokens. */
	cache_write_1h_tokens?: unknown;
	first_seen?: unknown;
	last_seen?: unknown;
	/**
	 * Token sums over the responses whose prompt was longer than each of
	 * LONG_CONTEXT_THRESHOLDS, as `lc<threshold>_<column>` (see
	 * longContextColumns). Long-context prices apply per request, so a group's
	 * total alone cannot say how much of it crossed the line.
	 */
	[longContext: `lc${number}_${string}`]: unknown;
};

/**
 * Prompt lengths above which some models charge more, per request: 100K for
 * Claude Haiku 5.5, 200K for older 1M-context models, 272K for OpenAI's GPT-5
 * family. A price row's threshold is matched to the smallest of these at or
 * above it, so an unlisted threshold can only under-apply the premium.
 */
export const LONG_CONTEXT_THRESHOLDS = [100_000, 200_000, 272_000] as const;

const LONG_CONTEXT_FIELDS = [
	"input_tokens",
	"output_tokens",
	"cache_read_tokens",
	"cache_write_tokens",
	"cache_write_1h_tokens",
] as const;

/**
 * A response's prompt length as SQL, by the same rule priceGroup uses for
 * whether input includes cache: Anthropic reports input without cache reads
 * and writes, OpenAI and Google with them, anything else by its counts.
 */
export const PROMPT_TOKENS_SQL = `multiIf(
				positionCaseInsensitive(tool, 'claude') > 0 OR positionCaseInsensitive(tool, 'anthropic') > 0,
					input_tokens + cache_read_tokens + cache_write_tokens,
				positionCaseInsensitive(tool, 'codex') > 0 OR positionCaseInsensitive(tool, 'openai') > 0
					OR positionCaseInsensitive(tool, 'gemini') > 0 OR positionCaseInsensitive(tool, 'google') > 0,
					input_tokens,
				cache_read_tokens + cache_write_tokens > 0 AND input_tokens >= cache_read_tokens + cache_write_tokens,
					input_tokens,
				input_tokens + cache_read_tokens + cache_write_tokens)`;

/** The per-threshold sums priceGroup reads, as SELECT columns. */
export function longContextColumns(prompt = PROMPT_TOKENS_SQL): string {
	return LONG_CONTEXT_THRESHOLDS.flatMap((threshold) =>
		LONG_CONTEXT_FIELDS.map((field) => `sumIf(${field}, ${prompt} > ${threshold}) AS lc${threshold}_${field}`)
	).join(",\n\t\t\t");
}

/** The column names longContextColumns produces, in the same order. */
export function longContextColumnNames(): string[] {
	return LONG_CONTEXT_THRESHOLDS.flatMap((threshold) =>
		LONG_CONTEXT_FIELDS.map((field) => `lc${threshold}_${field}`)
	);
}

/** A single response's prompt length, as PROMPT_TOKENS_SQL computes it. */
export function promptTokensOf(tool: string, input: number, cacheRead: number, cacheWrite: number): number {
	const inclusive = promptTokensIncludeCache(providerForTool(tool), input, cacheRead, cacheWrite);
	return inclusive ? input : input + cacheRead + cacheWrite;
}

/**
 * The long-context sums for a row that is one response, for callers that
 * price records one at a time rather than reading grouped sums.
 */
export function withLongContextOfRecord<T extends UsageRow>(row: T): T {
	const prompt = promptTokensOf(
		String(row.tool ?? ""),
		num(row.input_tokens),
		num(row.cache_read_tokens),
		num(row.cache_write_tokens)
	);
	const out: UsageRow = { ...row };
	for (const threshold of LONG_CONTEXT_THRESHOLDS) {
		for (const field of LONG_CONTEXT_FIELDS) {
			out[`lc${threshold}_${field}`] = prompt > threshold ? num(row[field]) : 0;
		}
	}
	return out as T;
}

type TokenSet = { input: number; output: number; cacheRead: number; cacheWrite: number; cacheWrite1h: number };

function tokensAbove(row: UsageRow, threshold: number): TokenSet | null {
	const bucket = LONG_CONTEXT_THRESHOLDS.find((t) => t >= threshold);
	if (!bucket || row[`lc${bucket}_input_tokens`] === undefined) return null;
	const at = (field: string) => num(row[`lc${bucket}_${field}`]);
	return {
		input: at("input_tokens"),
		output: at("output_tokens"),
		cacheRead: at("cache_read_tokens"),
		cacheWrite: at("cache_write_tokens"),
		cacheWrite1h: at("cache_write_1h_tokens"),
	};
}

const num = (value: unknown) => {
	const n = Number(value);
	return Number.isFinite(n) ? n : 0;
};

const GAP_DETAILS: Record<SpendDataGapKey, Omit<SpendDataGap, "responses">> = {
	missing_user: {
		key: "missing_user",
		label: "Usage without a user identity",
		severity: "medium",
	},
	missing_model: {
		key: "missing_model",
		label: "Usage without a model name",
		severity: "high",
	},
	missing_tokens: {
		key: "missing_tokens",
		label: "Usage without token counts",
		severity: "high",
	},
	unpriced_model: {
		key: "unpriced_model",
		label: "Usage on unpriced models",
		severity: "high",
	},
	untracked_subscription: {
		key: "untracked_subscription",
		label: "Plan usage without a tracked seat",
		severity: "medium",
	},
};

function dataGapsFor(row: UsageRow, priceBasis: SpendGroup["priceBasis"], coverage: Coverage): SpendDataGapKey[] {
	const gaps: SpendDataGapKey[] = [];
	const responses = num(row.responses);
	if (responses <= 0) return gaps;
	if (!String(row.user_name ?? "").trim()) gaps.push("missing_user");
	if (!String(row.model ?? "").trim()) gaps.push("missing_model");
	const tokens =
		num(row.input_tokens) +
		num(row.output_tokens) +
		num(row.cache_read_tokens) +
		num(row.cache_write_tokens);
	if (tokens <= 0) gaps.push("missing_tokens");
	if (priceBasis === "unpriced" && String(row.model ?? "").trim() && priceMatters(coverage, num(row.overage_enabled) > 0)) gaps.push("unpriced_model");
	if (coverage === "untracked") gaps.push("untracked_subscription");
	return gaps;
}

function buildDataQuality(groups: SpendGroup[]): SpendDataQuality {
	const totalResponses = groups.reduce((sum, group) => sum + group.responses, 0);
	const gapCounts = new Map<SpendDataGapKey, number>();
	let pricedResponses = 0;
	let unpricedResponses = 0;
	let reportedIdentityResponses = 0;

	for (const group of groups) {
		if (group.priceBasis === "unpriced") unpricedResponses += group.responses;
		else pricedResponses += group.responses;
		if (group.identitySource === "reported") reportedIdentityResponses += group.responses;
		for (const gap of group.dataGaps) {
			gapCounts.set(gap, (gapCounts.get(gap) ?? 0) + group.responses);
		}
	}

	const gaps = Array.from(gapCounts.entries())
		.map(([key, responses]) => ({ ...GAP_DETAILS[key], responses }))
		.sort((a, b) => b.responses - a.responses);
	const penalty = gaps.reduce((sum, gap) => {
		const share = totalResponses > 0 ? gap.responses / totalResponses : 0;
		const weight = gap.severity === "high" ? 30 : gap.severity === "medium" ? 18 : 8;
		return sum + share * weight;
	}, 0);

	return {
		score: Math.max(0, Math.round(100 - penalty)),
		totalResponses,
		pricedResponses,
		unpricedResponses,
		reportedIdentityResponses,
		verifiedIdentityResponses: 0,
		gaps,
	};
}

function buildRecommendations(
	report: Pick<SpendReport, "apiEquivalent" | "billed" | "untrackedUsers" | "unpricedModels" | "unpricedAtApiModels" | "subscriptions" | "overageRiskValue">,
	dataQuality: SpendDataQuality
): SpendRecommendation[] {
	const recommendations: SpendRecommendation[] = [];
	if (report.unpricedModels.length) {
		recommendations.push({
			id: "add-model-prices",
			kind: "pricing",
			severity: "critical",
			title: "Add pricing for unpriced models",
			detail: `${report.unpricedModels.length} model${report.unpricedModels.length === 1 ? "" : "s"} have no price and are left out of the totals, so spend is underreported.`,
		});
	} else if (report.unpricedAtApiModels.length) {
		recommendations.push({
			id: "add-model-prices",
			kind: "pricing",
			severity: "info",
			title: "Add pricing for unpriced models",
			detail: `${report.unpricedAtApiModels.length} plan-covered model${report.unpricedAtApiModels.length === 1 ? "" : "s"} have no price: billed spend is unaffected, but the API-price figure leaves them out.`,
		});
	}
	if (report.untrackedUsers.length) {
		recommendations.push({
			id: "map-subscription-seats",
			kind: "subscription",
			severity: "warning",
			title: "Map subscription seats to reported users",
			detail: `${report.untrackedUsers.length} user/tool/plan combination${report.untrackedUsers.length === 1 ? "" : "s"} reported plan usage without a tracked seat.`,
		});
	}
	if (report.overageRiskValue > 0) {
		recommendations.push({
			id: "review-subscription-overage",
			kind: "subscription",
			severity: "warning",
			title: "Review subscription overage risk",
			detail: "Some subscription-covered usage came from tools that allow overage; the vendor invoice decides whether any of it spilled into billed usage.",
			impact: report.overageRiskValue,
		});
	}
	const idleSeats = report.subscriptions.reduce((sum, subscription) => sum + subscription.idleSeats.length, 0);
	if (idleSeats) {
		recommendations.push({
			id: "review-idle-seats",
			kind: "seat",
			severity: "info",
			title: "Review idle subscription seats",
			detail: `${idleSeats} assigned seat${idleSeats === 1 ? "" : "s"} had no usage in this window.`,
		});
	}
	const missingIdentity = dataQuality.gaps.find((gap) => gap.key === "missing_user");
	if (missingIdentity) {
		recommendations.push({
			id: "improve-user-attribution",
			kind: "identity",
			severity: "warning",
			title: "Improve user attribution",
			detail: `${missingIdentity.responses.toLocaleString()} response${missingIdentity.responses === 1 ? "" : "s"} could not be tied to a user.`,
		});
	}
	if (report.billed > report.apiEquivalent && report.apiEquivalent > 0) {
		recommendations.push({
			id: "compare-subscription-value",
			kind: "subscription",
			severity: "info",
			title: "Review subscription value",
			detail: "Seat spend is higher than API-equivalent usage in this window.",
			impact: report.billed - report.apiEquivalent,
		});
	}
	return recommendations;
}

/**
 * Token totals per priceable unit.
 *
 * Grouped by what decides the price (tool, model) and what decides who pays
 * (user, auth type, plan), plus the requested dimension. Cost is then computed
 * per group rather than per row: the cache-aware arithmetic is awkward in SQL
 * and the group count is small.
 */
export async function loadUsageGroups(
	window: Window,
	tenantId: string,
	/** SQL expression to group by as `label`; built by us, never from a request. */
	labelExpression?: string | null,
	/** Further predicates, each already quoted by the caller. */
	extraWhere = ""
): Promise<UsageRow[]> {
	const label = labelExpression ? `${labelExpression} AS label,` : `'' AS label,`;
	// The sums are named sum_* inside and renamed outside: in one SELECT,
	// `sum(input_tokens) AS input_tokens` makes ClickHouse read the
	// input_tokens inside longContextColumns' sumIf as that alias, which is
	// an aggregate inside an aggregate and fails the whole query.
	const longContext = longContextColumnNames();
	return readCollector<UsageRow>(
		`
		SELECT
			label, tool, model, user_name, auth_type, plan, overage_enabled, responses,
			sum_input_tokens AS input_tokens,
			sum_output_tokens AS output_tokens,
			sum_cache_read_tokens AS cache_read_tokens,
			sum_cache_write_tokens AS cache_write_tokens,
			sum_cache_write_1h_tokens AS cache_write_1h_tokens,
			${longContext.join(", ")},
			first_seen, last_seen
		FROM (
			SELECT
				${label}
				tool,
				model,
				user_name,
				auth_type,
				plan,
				max(overage_enabled) AS overage_enabled,
				count() AS responses,
				sum(input_tokens) AS sum_input_tokens,
				sum(output_tokens) AS sum_output_tokens,
				sum(cache_read_tokens) AS sum_cache_read_tokens,
				sum(cache_write_tokens) AS sum_cache_write_tokens,
				sum(cache_write_1h_tokens) AS sum_cache_write_1h_tokens,
				${longContextColumns()},
				min(timestamp) AS first_seen,
				max(timestamp) AS last_seen
			FROM ${COLLECTOR_TABLES.usage} FINAL
			WHERE ${tenantPredicate(tenantId)}
				AND timestamp >= ${ch(window.start)} AND timestamp <= ${ch(window.end)}
				${extraWhere}
			GROUP BY label, tool, model, user_name, auth_type, plan
		)`,
		tenantId
	);
}

/**
 * SHIELD: the usage table read once for every breakdown of the spend report.
 *
 * The report wants the same token sums grouped eight ways (overall, over
 * time, by person, machine, project, model, tool and repository). Read as
 * eight `FINAL` scans at once, a week took over twenty seconds on our
 * ClickHouse and Home's Cost card gave up at twelve. This reads the table
 * once, grouped by the priceable unit plus every breakdown column, and
 * rollUpUsage folds those rows into each breakdown. Every column folds
 * exactly — counts and sums add, overage_enabled and last_seen take the
 * largest, first_seen the smallest — so each breakdown equals what its own
 * query returned (usage-cube.test.ts holds them equal).
 */
export type UsageCubeRow = UsageRow & { bucket?: unknown; host_name?: unknown; project?: unknown; repository?: unknown };

export async function loadUsageCube(
	window: Window,
	tenantId: string,
	/** The over-time bucket expression; built by us, never from a request. */
	bucketExpression: string,
	/** Further predicates, each already quoted by the caller. */
	extraWhere = ""
): Promise<UsageCubeRow[]> {
	const longContext = longContextColumnNames();
	return readCollector<UsageCubeRow>(
		`
		SELECT
			bucket, host_name, project, repository,
			tool, model, user_name, auth_type, plan, overage_enabled, responses,
			sum_input_tokens AS input_tokens,
			sum_output_tokens AS output_tokens,
			sum_cache_read_tokens AS cache_read_tokens,
			sum_cache_write_tokens AS cache_write_tokens,
			sum_cache_write_1h_tokens AS cache_write_1h_tokens,
			${longContext.join(", ")},
			first_seen, last_seen
		FROM (
			SELECT
				${bucketExpression} AS bucket,
				host_name,
				project,
				repository,
				tool,
				model,
				user_name,
				auth_type,
				plan,
				max(overage_enabled) AS overage_enabled,
				count() AS responses,
				sum(input_tokens) AS sum_input_tokens,
				sum(output_tokens) AS sum_output_tokens,
				sum(cache_read_tokens) AS sum_cache_read_tokens,
				sum(cache_write_tokens) AS sum_cache_write_tokens,
				sum(cache_write_1h_tokens) AS sum_cache_write_1h_tokens,
				${longContextColumns()},
				min(timestamp) AS first_seen,
				max(timestamp) AS last_seen
			FROM ${COLLECTOR_TABLES.usage} FINAL
			WHERE ${tenantPredicate(tenantId)}
				AND timestamp >= ${ch(window.start)} AND timestamp <= ${ch(window.end)}
				${extraWhere}
			GROUP BY bucket, host_name, project, repository, tool, model, user_name, auth_type, plan
		)`,
		tenantId
	);
}

const SUMMED_USAGE_COLUMNS = ["responses", "input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "cache_write_1h_tokens"] as const;

/** A timestamp ClickHouse returned, comparable: its epoch milliseconds, or null when it is not one. */
function timeOf(value: unknown): number | null {
	if (value === null || value === undefined || value === "") return null;
	const text = String(value);
	const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(text) ? text : `${text.replace(" ", "T")}Z`);
	return Number.isNaN(t) ? null : t;
}

/**
 * The cube's rows folded into one breakdown: grouped by `label` (the
 * breakdown's column, or "" for the overall rows) and the priceable unit,
 * exactly as loadUsageGroups groups them.
 */
export function rollUpUsage(rows: UsageCubeRow[], labelOf: (row: UsageCubeRow) => unknown): UsageRow[] {
	const longContext = longContextColumnNames();
	const groups = new Map<string, UsageRow>();
	for (const row of rows) {
		const label = labelOf(row);
		const key = JSON.stringify([label ?? "", row.tool ?? "", row.model ?? "", row.user_name ?? "", row.auth_type ?? "", row.plan ?? ""]);
		const current = groups.get(key);
		if (!current) {
			const fresh: UsageRow = {
				label: label ?? "",
				tool: row.tool,
				model: row.model,
				user_name: row.user_name,
				auth_type: row.auth_type,
				plan: row.plan,
				overage_enabled: num(row.overage_enabled),
				first_seen: row.first_seen,
				last_seen: row.last_seen,
			};
			for (const column of SUMMED_USAGE_COLUMNS) fresh[column] = num(row[column]);
			for (const column of longContext) fresh[column as `lc${number}_${string}`] = num(row[column as `lc${number}_${string}`]);
			groups.set(key, fresh);
			continue;
		}
		current.overage_enabled = Math.max(num(current.overage_enabled), num(row.overage_enabled));
		for (const column of SUMMED_USAGE_COLUMNS) current[column] = num(current[column]) + num(row[column]);
		for (const column of longContext) {
			const name = column as `lc${number}_${string}`;
			current[name] = num(current[name]) + num(row[name]);
		}
		const first = timeOf(row.first_seen);
		const firstNow = timeOf(current.first_seen);
		if (first !== null && (firstNow === null || first < firstNow)) current.first_seen = row.first_seen;
		const last = timeOf(row.last_seen);
		const lastNow = timeOf(current.last_seen);
		if (last !== null && (lastNow === null || last > lastNow)) current.last_seen = row.last_seen;
	}
	return Array.from(groups.values());
}

/** Cost of these tokens at list API rates, and how the price was found. */
export function priceGroup(
	row: UsageRow,
	prices: ModelPrice[]
): Pick<SpendGroup, "apiEquivalentCost" | "priceBasis" | "pricedAs"> {
	const tool = String(row.tool ?? "");
	const model = String(row.model ?? "");
	const match = matchModelPrice(model, prices, providerForTool(tool));
	if (!match.price) {
		return { apiEquivalentCost: 0, priceBasis: "unpriced" };
	}
	const price = match.price;

	const all: TokenSet = {
		input: num(row.input_tokens),
		output: num(row.output_tokens),
		cacheRead: num(row.cache_read_tokens),
		cacheWrite: num(row.cache_write_tokens),
		cacheWrite1h: num(row.cache_write_1h_tokens),
	};
	// Anthropic reports input exclusive of cache, OpenAI inclusive; for
	// anything else the token counts themselves decide.
	const inclusive = promptTokensIncludeCache(providerForTool(tool), all.input, all.cacheRead, all.cacheWrite);

	const costOf = (tokens: TokenSet, rates: { input: number; output: number; cacheRead: number; cacheWrite: number; cacheWrite1h: number }) =>
		getChatModelCostPerM(
			{
				inputPricePerMToken: rates.input,
				outputPricePerMToken: rates.output,
				cacheReadPricePerMToken: rates.cacheRead,
				cacheCreationPricePerMToken: rates.cacheWrite,
				cacheCreation1hPricePerMToken: rates.cacheWrite1h,
			},
			{
				promptTokens: tokens.input,
				completionTokens: tokens.output,
				cacheReadTokens: tokens.cacheRead,
				cacheCreationTokens: tokens.cacheWrite,
				cacheCreation1hTokens: tokens.cacheWrite1h,
			},
			{ promptTokensIncludeCache: inclusive }
		);

	const base = {
		input: price.input,
		output: price.output,
		cacheRead: price.cacheRead,
		cacheWrite: price.cacheWrite,
		cacheWrite1h: price.cacheWrite1h || 0,
	};
	// Requests over the model's long-context threshold pay its long-context
	// rates on every token of the request; the rest pay the base rates.
	const lc = price.longContext;
	const above = lc ? tokensAbove(row, lc.threshold) : null;
	let cost: number;
	if (lc && above && (above.input || above.output)) {
		const scale = price.input > 0 ? lc.input / price.input : 1;
		const below: TokenSet = {
			input: Math.max(all.input - above.input, 0),
			output: Math.max(all.output - above.output, 0),
			cacheRead: Math.max(all.cacheRead - above.cacheRead, 0),
			cacheWrite: Math.max(all.cacheWrite - above.cacheWrite, 0),
			cacheWrite1h: Math.max(all.cacheWrite1h - above.cacheWrite1h, 0),
		};
		cost =
			costOf(below, base) +
			costOf(above, {
				input: lc.input,
				output: lc.output,
				cacheRead: lc.cacheRead || base.cacheRead * scale,
				cacheWrite: lc.cacheWrite || base.cacheWrite * scale,
				cacheWrite1h: base.cacheWrite1h * scale,
			});
	} else {
		cost = costOf(all, base);
	}

	return {
		apiEquivalentCost: cost,
		priceBasis: match.basis === "family" ? "family" : "exact",
		pricedAs: match.matchedModel,
	};
}

export type TenantSubscription = {
	id: string;
	name: string;
	vendor: string;
	plan: string;
	currency: string;
	seatCostMonthly: number;
	seatsPurchased: number;
	matchTools: string[];
	matchPlans: string[];
	/** Seats held now: what usage is matched against. */
	seatUsers: Set<string>;
	/**
	 * SHIELD: every seat with when it was held, released ones included, so a
	 * past period is priced with the seats held then. Absent on a record
	 * built without it: every current seat then counts for the whole window.
	 */
	seatHistory?: { user: string; from: Date; to: Date | null }[];
};

export type SeatWindowCost = {
	/** Each holder's seat cost for the time they held it inside the window. */
	byUser: Map<string, number>;
	/** Purchased seat time nobody held. */
	unassigned: number;
	/** byUser plus unassigned: what the subscription costs for the window. */
	total: number;
	/** Seats held, as seat-months inside the window. */
	heldMonths: number;
	unassignedMonths: number;
};

/**
 * SHIELD: what a subscription's seats cost over a window. A seat counts for
 * the part of the window its holder held it; purchased seats nobody held
 * count too, as unassigned. With every seat held throughout, this is
 * max(purchased, held) × monthly price × months, as before.
 */
export function seatWindowCost(subscription: TenantSubscription, window: { start: Date; end: Date }): SeatWindowCost {
	const start = window.start.getTime();
	const end = window.end.getTime();
	const months = Math.max(end - start, 0) / MS_PER_MONTH;
	const price = subscription.seatCostMonthly;
	const byUser = new Map<string, number>();
	let heldMonths = 0;
	const spans = subscription.seatHistory ?? Array.from(subscription.seatUsers).map((user) => ({ user, from: new Date(0), to: null }));
	for (const span of spans) {
		const overlap = Math.min(end, span.to ? span.to.getTime() : Infinity) - Math.max(start, span.from.getTime());
		if (overlap <= 0) continue;
		const held = overlap / MS_PER_MONTH;
		heldMonths += held;
		const user = span.user.toLowerCase();
		byUser.set(user, (byUser.get(user) ?? 0) + held * price);
	}
	const unassignedMonths = Math.max(subscription.seatsPurchased * months - heldMonths, 0);
	const unassigned = unassignedMonths * price;
	return { byUser, unassigned, total: (heldMonths + unassignedMonths) * price, heldMonths, unassignedMonths };
}

export async function loadSubscriptions(tenantId: string): Promise<TenantSubscription[]> {
	const rows = await prisma.subscription.findMany({
		where: { databaseConfigId: tenantId },
		// Released seats too: a past period is priced with the seats held then.
		include: { seats: true },
	});
	return rows.map((row) => ({
		id: row.id,
		name: row.name,
		vendor: row.vendor,
		plan: row.plan,
		currency: row.currency,
		seatCostMonthly: row.seatCostMonthly,
		seatsPurchased: row.seatsPurchased,
		matchTools: csv(row.matchTools),
		matchPlans: csv(row.matchPlans),
		seatUsers: new Set(row.seats.filter((seat) => !seat.releasedAt).map((seat) => seat.userName.toLowerCase())),
		seatHistory: row.seats.map((seat) => ({ user: seat.userName.toLowerCase(), from: seat.assignedAt ?? new Date(0), to: seat.releasedAt ?? null })),
	}));
}

/**
 * SHIELD: one-off charges per subscription in the window: extra usage entered
 * from a receipt, and Claude extra usage Anthropic reported to Claude Code
 * (lib/platform/ai-plan). Money spent, unlike the overage risk, which is only
 * what the usage would have cost at API rates. Reported charges on no
 * subscription on file are under "". Read lazily: ai-plan matches accounts to
 * subscriptions with this module.
 */
export async function loadSubscriptionCharges(
	tenantId: string,
	window: Window,
	subscriptions: TenantSubscription[]
): Promise<Map<string, number>> {
	const { chargesBySubscription } = await import("@/lib/platform/ai-plan/extra-usage");
	return chargesBySubscription(await loadChargeItems(tenantId, window, subscriptions));
}

/** SHIELD: the same charges item by item, with whose they are and the working behind each. */
export async function loadChargeItems(
	tenantId: string,
	window: Window,
	subscriptions: TenantSubscription[]
): Promise<import("@/lib/platform/ai-plan/extra-usage").PlanCharges> {
	const { loadPlanCharges } = await import("@/lib/platform/ai-plan/charges");
	return loadPlanCharges(tenantId, window, subscriptions);
}

/** Total of a charge map. */
export function totalCharges(charges: Map<string, number>): number {
	return Array.from(charges.values()).reduce((a, b) => a + b, 0);
}

// SHIELD: the matching lives in subscription-match.ts, which loads nothing
// heavy, so lib/platform/ai-plan can match accounts without this module.
import { subscriptionFor, subscriptionsMatching } from "@/lib/platform/collector/subscription-match";
export { subscriptionFor, subscriptionsMatching };

/**
 * Whether a missing price understates what this usage *bills*. Metered usage
 * is billed per token, and so is a plan's usage past its allowance when
 * overage is on; anything else a plan covers costs the seat whatever the
 * model's price. Codex signed in with ChatGPT, for example, runs models such
 * as codex-auto-review that no price list carries: that does not change the
 * bill, but it does leave the "at API prices" figure short, so such usage is
 * still listed as unpriced there (see SpendReport.unpricedModels and
 * unpricedAtApiModels), never shown as costing $0.
 */
export function priceMatters(coverage: Coverage, overageEnabled: boolean): boolean {
	return coverage === "metered" || (coverage === "subscription" && overageEnabled);
}

/** Whether the tool said it was authenticating with a paid plan. */
export function reportsSubscription(authType: string): boolean {
	const normalized = authType.toLowerCase();
	return (
		normalized.includes("subscription") ||
		normalized.includes("oauth") ||
		normalized.includes("plan")
	);
}

/**
 * Spend over a window, with coverage worked out per group.
 *
 * `dimension` groups the rows for a breakdown — by person, machine, model,
 * tool, project or plan.
 */
export async function getCollectorSpend(
	window: Window,
	tenantId: string,
	dimension?: SpendDimension
): Promise<SpendReport> {
	const [rows, prices, subscriptions] = await Promise.all([
		loadUsageGroups(window, tenantId, dimension ? SPEND_DIMENSIONS[dimension] : null),
		loadModelPrices(tenantId),
		loadSubscriptions(tenantId),
	]);
	const planCharges = await loadChargeItems(tenantId, window, subscriptions);
	const { chargesBySubscription } = await import("@/lib/platform/ai-plan/extra-usage");
	const charges = chargesBySubscription(planCharges);
	// SHIELD: people whose Claude plan usage Anthropic reports: their extra usage is a charge, not a risk.
	const reporting = new Set(planCharges.reportingUsers ?? []);

	const groups: SpendGroup[] = [];
	const unpriced = new Set<string>();
	const unpricedAtApi = new Set<string>();
	const untracked = new Map<string, { userName: string; tool: string; plan: string; responses: number }>();
	const activeUsers = new Set<string>();
	let apiEquivalent = 0;
	let meteredCost = 0;
	let overageRiskValue = 0;

	for (const row of rows) {
		const priced = priceGroup(row, prices);
		const tool = String(row.tool ?? "");
		const model = String(row.model ?? "");
		const userName = String(row.user_name ?? "");
		const authType = String(row.auth_type ?? "");
		const plan = String(row.plan ?? "");
		const responses = num(row.responses);
		const overageEnabled = num(row.overage_enabled) > 0;

		if (userName) activeUsers.add(userName.toLowerCase());
		let coverage: Coverage;
		if (reportsSubscription(authType)) {
			coverage = subscriptionFor(row, subscriptions) ? "subscription" : "untracked";
		} else {
			// No plan claimed, so assume it is billed. Overstating cost is the
			// safer error when the alternative is hiding real spend.
			coverage = "metered";
		}

		if (coverage === "untracked") {
			const key = `${userName}|${tool}|${plan}`;
			const seen = untracked.get(key);
			untracked.set(key, {
				userName,
				tool,
				plan,
				responses: (seen?.responses || 0) + responses,
			});
		}

		// SHIELD: a model with no price is a gap only where its price changes the bill.
		if (priced.priceBasis === "unpriced" && model && priceMatters(coverage, overageEnabled)) unpriced.add(model);
		if (priced.priceBasis === "unpriced" && model) unpricedAtApi.add(model);

		const metered = coverage === "metered" ? priced.apiEquivalentCost : 0;
		apiEquivalent += priced.apiEquivalentCost;
		meteredCost += metered;
		if (coverage === "subscription" && overageEnabled && !(tool === "claude-code" && reporting.has(userName.toLowerCase()))) {
			overageRiskValue += priced.apiEquivalentCost;
		}
		const gaps = dataGapsFor(row, priced.priceBasis, coverage);

		groups.push({
			label: String(row.label ?? ""),
			tool,
			model,
			userName,
			authType,
			plan,
			responses,
			inputTokens: num(row.input_tokens),
			outputTokens: num(row.output_tokens),
			cacheReadTokens: num(row.cache_read_tokens),
			cacheWriteTokens: num(row.cache_write_tokens),
			meteredCost: metered,
			coverage,
			overageEnabled,
			identitySource: userName ? "reported" : "missing",
			dataGaps: gaps,
			...priced,
		});
	}

	// A seat costs its money whether it was used or not, and an organisation
	// pays for the seats it bought, not the seats it assigned.
	// SHIELD: reported extra usage on an account with no subscription on file is still money billed.
	let seatCost = charges.get("") ?? 0;
	const summaries: SeatSummary[] = subscriptions.map((subscription) => {
		const assigned = subscription.seatUsers.size;
		const chargeCost = charges.get(subscription.id) ?? 0;
		// SHIELD: seats priced for the time each was held inside the window.
		const windowCost = seatWindowCost(subscription, window).total + chargeCost;
		seatCost += windowCost;
		return {
			subscriptionId: subscription.id,
			name: subscription.name,
			vendor: subscription.vendor,
			plan: subscription.plan,
			currency: subscription.currency,
			seatCostMonthly: subscription.seatCostMonthly,
			seatsPurchased: subscription.seatsPurchased,
			seatsAssigned: assigned,
			idleSeats: Array.from(subscription.seatUsers).filter(
				(user) => !activeUsers.has(user)
			),
			windowCost,
			chargeCost,
		};
	});

	const report = {
		billed: seatCost + meteredCost,
		apiEquivalent,
		seatCost,
		meteredCost,
		groups,
		subscriptions: summaries,
		untrackedUsers: Array.from(untracked.values()).sort(
			(a, b) => b.responses - a.responses
		),
		unpricedModels: Array.from(unpriced).sort(),
		unpricedAtApiModels: Array.from(unpricedAtApi).sort(),
		dataQuality: buildDataQuality(groups),
		recommendations: [],
		overageRiskValue,
		currency: summaries[0]?.currency || "USD",
	};
	return {
		...report,
		recommendations: buildRecommendations(report, report.dataQuality),
	};
}
