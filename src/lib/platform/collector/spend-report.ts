import {
	Coverage,
	MS_PER_MONTH,
	SpendDataGap,
	SpendDataGapKey,
	SpendDataQuality,
	SpendRecommendation,
	TenantSubscription,
	UsageRow,
	loadChargeItems,
	loadSubscriptions,
	seatWindowCost,
	loadUsageCube,
	loadUsageGroups,
	priceGroup,
	rollUpUsage,
	priceMatters,
	reportsSubscription,
	subscriptionFor,
} from "@/lib/platform/collector/cost";
import { quote } from "@/lib/platform/collector/drilldown";
import { vendorForTool } from "@/lib/platform/collector/ai-catalog";
import { billingVendorOf } from "@/lib/platform/spend/types";
import { ModelPrice, loadModelPrices } from "@/lib/platform/collector/pricing";
import { bucketExpression as bucketOver, readCollector, Window } from "@/lib/platform/collector/queries";
import { ShadowReport, getShadowAI } from "@/lib/platform/collector/shadow-ai";
import { catalogOverridesOrEmpty } from "@/lib/platform/analyst/classify/overrides";
import { calculateSubscriptionSavings } from "@/lib/platform/collector/spend-math";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { departmentsByUser } from "@/lib/platform/identity/read";
import { extraUsageBilled, type PlanCharges } from "@/lib/platform/ai-plan/extra-usage";
import { loadSeatSuggestions } from "@/lib/platform/collector/seat-suggestions";

// What AI cost over a window, and where it went — the whole report in one
// read, so every section of the screen is answering for the same window and
// the same scope.
//
// Money comes in three kinds and they are never added together:
//
//   charged     metered usage, billed by the token
//   covered     what usage a tracked seat pays for would have cost at list
//               rates — the seat is the payment, so this is not spend
//   untracked   usage the tool says is on a plan that no tracked seat covers;
//               its real cost is unknown, which is the finding
//
// Seats are the other half of the bill, prorated to the window.
//
// Every figure is then answered twice: with subscriptions (seats plus what is
// charged per token — what the organisation actually pays) and without them
// (every token at list API rates — what the same work would cost on keys).
// Rows carry both. A person's seats are their own; any other row gets each
// person's seat cost split by that person's share of usage in it, so the seat
// column of a breakdown adds up to the seats in use.

/** The department row for people the directory does not know. */
export const NOT_IN_DIRECTORY = "Not in the directory";

/** SHIELD: drill-down (F4) — each department's people, from the person keys and the directory's map. Pure. */
export function membersByDepartment(people: string[], departments: Map<string, string>, cap = 200): Record<string, string[]> {
	const out: Record<string, string[]> = {};
	for (const person of people) {
		const dept = departments.get(person) || NOT_IN_DIRECTORY;
		const list = (out[dept] ??= []);
		if (list.length < cap && !list.includes(person)) list.push(person);
	}
	return out;
}

export type SpendScope = { userName?: string; hostName?: string };

export type SpendRow = {
	key: string;
	responses: number;
	tokens: number;
	chargedCost: number;
	coveredValue: number;
	untrackedValue: number;
	/** Seat cost attributed to this row, prorated to the window. */
	seatCost: number;
	/** Seats plus charged usage: what this row costs as things are. */
	withSubscriptions: number;
	/** All of this row's usage at list API rates, as if there were no plans. */
	withoutSubscriptions: number;
	/** Responses on a model no price was found for, where that changes the bill. */
	unpricedResponses: number;
	/**
	 * Responses on a model with no price at all, plan-covered ones included:
	 * left out of `withoutSubscriptions`, which is therefore a floor.
	 */
	unpricedApiResponses?: number;
};

export type SpendDay = {
	bucket: string;
	chargedCost: number;
	coveredValue: number;
	untrackedValue: number;
	tokens: number;
};

export type UnpricedModel = {
	model: string;
	tool: string;
	responses: number;
	tokens: number;
	people: string[];
	firstSeen: string;
	lastSeen: string;
	/**
	 * Whether the missing price changes what is billed (metered usage, or plan
	 * usage that can spill into overage). When false the usage is covered by a
	 * plan: billed spend is right, but the "at API prices" figure leaves it out.
	 */
	affectsBill: boolean;
};

export type ProjectOutput = {
	repository: string;
	linesAdded: number;
	linesRemoved: number;
	sessions: number;
	chargedCost: number;
	coveredValue: number;
	untrackedValue: number;
	withSubscriptions: number;
	withoutSubscriptions: number;
};

export type SpendReportBreakdown = {
	rows: SpendRow[];
	/** Distinct values in the window, which can be more than the rows sent. */
	distinct: number;
	/** SHIELD: of those, seat holders with no usage in scope, added as rows of their own (person breakdown only). */
	idle?: number;
};

export type SpendReport = {
	window: { start: string; end: string };
	scope: SpendScope;
	totals: {
		/** Seats plus charged usage: what leaves the bank. */
		billed: number;
		/** Same as `billed`, named for the comparison it is part of. */
		withSubscriptions: number;
		/** Every token at list API rates, as if no plan existed. */
		withoutSubscriptions: number;
		/** Without minus with; negative when the seats cost more than the usage. */
		savings: number;
		/** Tracked seat-covered usage at API rates minus tracked seat cost. */
		subscriptionSavings: number;
		seatCost: number;
		/** Purchased seats nobody holds: paid for, attributable to no one. */
		unassignedSeatCost: number;
		/**
		 * Extra usage and other one-off subscription charges in the window.
		 * Part of `seatCost`; left out when narrowed to a person or machine,
		 * because a charge is billed to the plan, not to whoever used it.
		 */
		chargeCost: number;
		/**
		 * SHIELD: metered usage by the vendor that bills it (spend/types.ts
		 * billingVendorOf), so a connected bill replaces only its own vendor's
		 * estimate. Sums to `chargedCost`.
		 */
		chargedByVendor: Record<string, number>;
		chargedCost: number;
		coveredValue: number;
		untrackedValue: number;
		apiEquivalent: number;
		responses: number;
		tokens: number;
		unpricedResponses: number;
		/** Responses left out of the API-price figure for want of a price. */
		unpricedApiResponses?: number;
	};
	coverage: Record<Coverage, { responses: number; tokens: number; value: number }>;
	/** Hourly for a window of two days or less, daily otherwise. */
	granularity: "hour" | "day";
	overTime: SpendDay[];
	byPerson: SpendReportBreakdown;
	byMachine: SpendReportBreakdown;
	byProject: SpendReportBreakdown;
	byModel: SpendReportBreakdown;
	byTool: SpendReportBreakdown;
	/**
	 * By the department the directory (Entra ID) gives each person. Empty when
	 * no directory is connected; people it does not know are "Not in the directory".
	 */
	byDepartment: SpendReportBreakdown;
	/** SHIELD: drill-down (F4) — the people each department's row is made of (person keys as byPerson has them, at most 200 each). */
	departmentMembers?: Record<string, string[]>;
	unpriced: UnpricedModel[];
	output: ProjectOutput[];
	/** AI in use that no tracked subscription covers. */
	shadow: ShadowReport;
	dataQuality: SpendDataQuality;
	recommendations: SpendRecommendation[];
	/** Everyone and every machine in the window, ignoring the scope. */
	options: { people: string[]; machines: string[] };
	currency: string;
	/**
	 * SHIELD: the window's plan charges item by item — receipts and Claude
	 * extra usage Anthropic reported — with their reconciliation. Their sum is
	 * `totals.chargeCost` unscoped.
	 */
	planCharges?: PlanCharges;
};

/** Rows sent per breakdown; the rest are counted in `distinct`. */
const BREAKDOWN_LIMIT = 100;

const num = (value: unknown) => {
	const n = Number(value);
	return Number.isFinite(n) ? n : 0;
};

function ch(date: Date) {
	return `parseDateTimeBestEffort('${date.toISOString().slice(0, 19).replace("T", " ")}')`;
}

function scopeWhere(scope: SpendScope): string {
	const parts: string[] = [];
	if (scope.userName) parts.push(`AND user_name = ${quote(scope.userName)}`);
	if (scope.hostName) parts.push(`AND host_name = ${quote(scope.hostName)}`);
	return parts.join(" ");
}

function tokensOf(row: UsageRow) {
	return (
		num(row.input_tokens) +
		num(row.output_tokens) +
		num(row.cache_read_tokens) +
		num(row.cache_write_tokens)
	);
}

type Priced = {
	row: UsageRow;
	label: string;
	responses: number;
	tokens: number;
	coverage: Coverage;
	apiEquivalent: number;
	unpriced: boolean;
	/** No price at all, whatever pays for it: missing from the API-price figure. */
	unpricedAtApi?: boolean;
	priceBasis: "exact" | "family" | "unpriced";
	overageEnabled: boolean;
	dataGaps: SpendDataGapKey[];
	identitySource: "reported" | "missing";
};

const GAP_DETAILS: Record<SpendDataGapKey, Omit<SpendDataGap, "responses">> = {
	missing_user: { key: "missing_user", label: "Usage without a user identity", severity: "medium" },
	missing_model: { key: "missing_model", label: "Usage without a model name", severity: "high" },
	missing_tokens: { key: "missing_tokens", label: "Usage without token counts", severity: "high" },
	unpriced_model: { key: "unpriced_model", label: "Usage on unpriced models", severity: "high" },
	untracked_subscription: { key: "untracked_subscription", label: "Plan usage without a tracked seat", severity: "medium" },
};

function dataGapsFor(row: UsageRow, priceBasis: Priced["priceBasis"], coverage: Coverage): SpendDataGapKey[] {
	const gaps: SpendDataGapKey[] = [];
	const responses = num(row.responses);
	if (responses <= 0) return gaps;
	if (!String(row.user_name ?? "").trim()) gaps.push("missing_user");
	if (!String(row.model ?? "").trim()) gaps.push("missing_model");
	if (tokensOf(row) <= 0) gaps.push("missing_tokens");
	if (priceBasis === "unpriced" && String(row.model ?? "").trim() && priceMatters(coverage, num(row.overage_enabled) > 0)) gaps.push("unpriced_model");
	if (coverage === "untracked") gaps.push("untracked_subscription");
	return gaps;
}

/** Price every group and decide who pays for it. */
function classify(
	rows: UsageRow[],
	prices: ModelPrice[],
	subscriptions: TenantSubscription[]
): Priced[] {
	return rows.map((row) => {
		const priced = priceGroup(row, prices);
		let coverage: Coverage;
		if (reportsSubscription(String(row.auth_type ?? ""))) {
			coverage = subscriptionFor(row, subscriptions) ? "subscription" : "untracked";
		} else {
			// No plan claimed: assume billed, the safer error (see cost.ts).
			coverage = "metered";
		}
		return {
			row,
			label: String(row.label ?? ""),
			responses: num(row.responses),
			tokens: tokensOf(row),
			coverage,
			apiEquivalent: priced.apiEquivalentCost,
			// SHIELD: only where the missing price changes the bill (priceMatters).
			unpriced: priced.priceBasis === "unpriced" && Boolean(row.model) && priceMatters(coverage, num(row.overage_enabled) > 0),
			unpricedAtApi: priced.priceBasis === "unpriced" && Boolean(row.model),
			priceBasis: priced.priceBasis,
			overageEnabled: num(row.overage_enabled) > 0,
			dataGaps: dataGapsFor(row, priced.priceBasis, coverage),
			identitySource: String(row.user_name ?? "").trim() ? "reported" : "missing",
		};
	});
}

function buildDataQuality(groups: Priced[]): SpendDataQuality {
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

function buildRecommendations({
	dataQuality,
	unpriced,
	untrackedValue,
	overageRiskValue,
	idleSeatHolders,
	subscriptionSavings,
	planCharges,
	seatSuggestions = 0,
}: {
	dataQuality: SpendDataQuality;
	unpriced: UnpricedModel[];
	untrackedValue: number;
	overageRiskValue: number;
	idleSeatHolders: string[];
	subscriptionSavings: number;
	planCharges?: PlanCharges;
	seatSuggestions?: number;
}): SpendRecommendation[] {
	const recommendations: SpendRecommendation[] = [];
	const billed = unpriced.filter((u) => u.affectsBill);
	if (billed.length) {
		recommendations.push({
			id: "add-model-prices",
			kind: "pricing",
			severity: "critical",
			title: "Add pricing for unpriced models",
			detail: `${billed.length} model${billed.length === 1 ? "" : "s"} have no price and are left out of the totals, so spend is underreported.`,
		});
	} else if (unpriced.length) {
		recommendations.push({
			id: "add-model-prices",
			kind: "pricing",
			severity: "info",
			title: "Add pricing for unpriced models",
			detail: `${unpriced.length} plan-covered model${unpriced.length === 1 ? "" : "s"} have no price: billed spend is unaffected, but the API-price figure leaves them out.`,
		});
	}
	// SHIELD: where the collector names the plan, it can be added in one click.
	if (seatSuggestions > 0) {
		recommendations.push({
			id: "add-detected-subscriptions",
			kind: "subscription",
			severity: "warning",
			title: "Add the plans people are using",
			detail: `${seatSuggestions} paid plan${seatSuggestions === 1 ? " is" : "s are"} in use with no seat on file. Under Subscriptions each can be added at its list price with one click.`,
			...(untrackedValue > 0 ? { impact: untrackedValue } : {}),
		});
	} else if (untrackedValue > 0) {
		recommendations.push({
			id: "map-subscription-seats",
			kind: "subscription",
			severity: "warning",
			title: "Map subscription seats to reported users",
			detail: "Some usage reported a subscription or OAuth plan but no tracked seat covers it.",
			impact: untrackedValue,
		});
	}
	// SHIELD: real extra usage where it is known, in place of the API-rate estimate.
	const extra = extraUsageBilled(planCharges);
	if (extra.amount > 0) {
		recommendations.push({
			id: "claude-extra-usage-billed",
			kind: "subscription",
			severity: "warning",
			title: "Extra usage was billed on plans",
			detail: `${extra.accounts} account${extra.accounts === 1 ? "" : "s"} paid for extra usage after reaching a plan limit in this period: ${extra.reported ? `$${extra.reported.toFixed(2)} as Anthropic reported it` : ""}${extra.reported && extra.receipts ? " and " : ""}${extra.receipts ? `$${extra.receipts.toFixed(2)} from receipts` : ""}. It is counted as spend. See the plan limits under Subscriptions.`,
			impact: extra.amount,
		});
	}
	if (overageRiskValue > 0) {
		recommendations.push({
			id: "review-subscription-overage",
			kind: "subscription",
			severity: "warning",
			title: "Review subscription overage risk",
			detail: "Some subscription-covered usage came from tools that allow overage; the vendor invoice decides whether any of it spilled into billed usage.",
			impact: overageRiskValue,
		});
	}
	if (idleSeatHolders.length) {
		recommendations.push({
			id: "review-idle-seats",
			kind: "seat",
			severity: "info",
			title: "Review idle subscription seats",
			detail: `${idleSeatHolders.length} assigned seat${idleSeatHolders.length === 1 ? "" : "s"} had no usage in this window.`,
		});
	}
	const missingUser = dataQuality.gaps.find((gap) => gap.key === "missing_user");
	if (missingUser) {
		recommendations.push({
			id: "improve-user-attribution",
			kind: "identity",
			severity: "warning",
			title: "Improve user attribution",
			detail: `${missingUser.responses.toLocaleString()} response${missingUser.responses === 1 ? "" : "s"} could not be tied to a user.`,
		});
	}
	if (subscriptionSavings < 0) {
		recommendations.push({
			id: "compare-subscription-value",
			kind: "subscription",
			severity: "info",
			title: "Review subscription value",
			detail: "Seat spend is higher than API-equivalent usage in this window.",
			impact: -subscriptionSavings,
		});
	}
	return recommendations;
}

function emptyRow(key: string): SpendRow {
	return {
		key,
		responses: 0,
		tokens: 0,
		chargedCost: 0,
		coveredValue: 0,
		untrackedValue: 0,
		seatCost: 0,
		withSubscriptions: 0,
		withoutSubscriptions: 0,
		unpricedResponses: 0,
		unpricedApiResponses: 0,
	};
}

function add(target: SpendRow, group: Priced) {
	target.responses += group.responses;
	target.tokens += group.tokens;
	if (group.coverage === "metered") target.chargedCost += group.apiEquivalent;
	else if (group.coverage === "subscription") target.coveredValue += group.apiEquivalent;
	else target.untrackedValue += group.apiEquivalent;
	if (group.unpriced) target.unpricedResponses += group.responses;
	if (group.unpricedAtApi) target.unpricedApiResponses = (target.unpricedApiResponses ?? 0) + group.responses;
}

function rollUp(groups: Priced[]): SpendRow[] {
	const byKey = new Map<string, SpendRow>();
	for (const group of groups) {
		const row = byKey.get(group.label) ?? emptyRow(group.label);
		add(row, group);
		byKey.set(group.label, row);
	}
	return Array.from(byKey.values());
}

/** What each person's seats cost over the window, keyed by lower-cased name. */
type SeatCosts = Map<string, number>;

/**
 * Spread each person's seat cost over the rows they used, in proportion to
 * the value of their usage in each (by requests when none of it is priced).
 */
function allocateSeats(groups: Priced[], rows: Map<string, SpendRow>, seats: SeatCosts) {
	const shares = new Map<string, Map<string, number>>();
	for (const group of groups) {
		const user = String(group.row.user_name ?? "").toLowerCase();
		if (!seats.has(user)) continue;
		const perLabel = shares.get(user) ?? new Map<string, number>();
		perLabel.set(group.label, (perLabel.get(group.label) ?? 0) + group.apiEquivalent);
		shares.set(user, perLabel);
	}
	const responsesOf = (user: string) => {
		const perLabel = new Map<string, number>();
		for (const group of groups) {
			if (String(group.row.user_name ?? "").toLowerCase() !== user) continue;
			perLabel.set(group.label, (perLabel.get(group.label) ?? 0) + group.responses);
		}
		return perLabel;
	};
	for (const [user, byValue] of Array.from(shares.entries())) {
		const seat = seats.get(user) ?? 0;
		let weights = byValue;
		let total = Array.from(weights.values()).reduce((a, b) => a + b, 0);
		if (total <= 0) {
			weights = responsesOf(user);
			total = Array.from(weights.values()).reduce((a, b) => a + b, 0);
		}
		if (total <= 0) continue;
		for (const [label, weight] of Array.from(weights.entries())) {
			const row = rows.get(label);
			if (row) row.seatCost += (seat * weight) / total;
		}
	}
}

function finish(row: SpendRow): SpendRow {
	row.withSubscriptions = row.seatCost + row.chargedCost;
	row.withoutSubscriptions = row.chargedCost + row.coveredValue + row.untrackedValue;
	return row;
}

/** What it costs as things are, then what the usage was worth, then volume. */
function bySpend(a: SpendRow, b: SpendRow) {
	return (
		b.withSubscriptions - a.withSubscriptions ||
		b.withoutSubscriptions - a.withoutSubscriptions ||
		b.tokens - a.tokens
	);
}

/** Exported for tests. */
export function breakdown(
	groups: Priced[],
	seats: SeatCosts,
	/** Seat holders with no usage, added as rows of their own. */
	idle: string[] = []
): SpendReportBreakdown {
	const byKey = new Map(rollUp(groups).map((row) => [row.key, row]));
	allocateSeats(groups, byKey, seats);
	let idleRows = 0;
	for (const user of idle) {
		if (byKey.has(user)) continue;
		byKey.set(user, { ...emptyRow(user), seatCost: seats.get(user.toLowerCase()) ?? 0 });
		idleRows += 1;
	}
	const rows = Array.from(byKey.values()).map(finish).sort(bySpend);
	return { rows: rows.slice(0, BREAKDOWN_LIMIT), distinct: rows.length, ...(idle.length ? { idle: idleRows } : {}) };
}

async function loadOutput(
	window: Window,
	tenantId: string,
	where: string
): Promise<{ repository: string; lines_added: unknown; lines_removed: unknown; sessions: unknown }[]> {
	return readCollector(
		`
		SELECT
			repository,
			sum(lines_added) AS lines_added,
			sum(lines_removed) AS lines_removed,
			count() AS sessions
		FROM ${COLLECTOR_TABLES.outputSessions} FINAL
		WHERE ${tenantPredicate(tenantId)}
			AND updated_at >= ${ch(window.start)} AND started_at <= ${ch(window.end)}
			AND repository != ''
			${where}
		GROUP BY repository`,
		tenantId
	);
}

async function loadOptions(window: Window, tenantId: string) {
	const rows = await readCollector<{ user_name: string; host_name: string }>(
		`
		SELECT DISTINCT user_name, host_name
		FROM ${COLLECTOR_TABLES.usage} FINAL
		WHERE ${tenantPredicate(tenantId)}
			AND timestamp >= ${ch(window.start)} AND timestamp <= ${ch(window.end)}`,
		tenantId
	);
	const people = new Set<string>();
	const machines = new Set<string>();
	for (const row of rows) {
		if (row.user_name) people.add(row.user_name);
		if (row.host_name) machines.add(row.host_name);
	}
	return {
		people: Array.from(people).sort((a, b) => a.localeCompare(b)),
		machines: Array.from(machines).sort((a, b) => a.localeCompare(b)),
	};
}

/** Hours for a window of two days or less, days otherwise — as the reader counts them, not as UTC does. */
function overTimeBucket(window: Window, zone: string) {
	const hourly = window.end.getTime() - window.start.getTime() <= 49 * 3600000;
	const expression = hourly
		? bucketOver("timestamp", "1 hour", "%Y-%m-%d %H:00", zone)
		: bucketOver("timestamp", "1 day", "%Y-%m-%d", zone);
	return { hourly, expression };
}

/**
 * Seats cost their money whether used or not. Scoped to a person, only
 * their seats; scoped to a machine, the seats of whoever used it.
 *
 * SHIELD: extra usage and other charges belong to the person whose seat or
 * Claude account incurred them (PlanCharge.userName), so they follow the
 * same rule: on that person's view, on the views of machines they used, and
 * in their row of every breakdown. A charge nobody can be named for (a
 * receipt on a shared subscription) stays unattributed and is counted only
 * unscoped. Unscoped, every charge is counted exactly once either way.
 */
function seatCostsFor(
	subscriptions: TenantSubscription[],
	window: Window,
	scope: SpendScope,
	activeUsers: Set<string>,
	charges: PlanCharges
) {
	const scopedUsers = scope.userName
		? new Set([scope.userName.toLowerCase()])
		: scope.hostName
			? activeUsers
			: null;
	const seatsByUser: SeatCosts = new Map();
	let unassignedSeatCost = 0;
	for (const subscription of subscriptions) {
		// SHIELD: each seat for the time its holder held it inside the window.
		const cost = seatWindowCost(subscription, window);
		for (const [user, amount] of Array.from(cost.byUser.entries())) {
			if (scopedUsers && !scopedUsers.has(user)) continue;
			seatsByUser.set(user, (seatsByUser.get(user) ?? 0) + amount);
		}
		if (!scopedUsers) unassignedSeatCost += cost.unassigned;
	}
	const seatsOnly = Array.from(seatsByUser.values()).reduce((a, b) => a + b, 0);
	// What each person carries: their seats and their charges.
	const planByUser: SeatCosts = new Map(seatsByUser);
	const counted: PlanCharges["items"] = [];
	let chargeCost = 0;
	for (const item of charges.items) {
		const user = item.userName.toLowerCase();
		if (scopedUsers && !(user && scopedUsers.has(user))) continue;
		counted.push(item);
		chargeCost += item.amount;
		if (user) planByUser.set(user, (planByUser.get(user) ?? 0) + item.amount);
	}
	const seatCost = seatsOnly + unassignedSeatCost + chargeCost;
	return { seatsByUser: planByUser, unassignedSeatCost, chargeCost, seatCost, countedCharges: counted };
}

/** Metered usage by the vendor that bills it: the model's maker, else the tool's. */
export function chargedByVendorOf(groups: Priced[]): Record<string, number> {
	const out: Record<string, number> = {};
	for (const group of groups) {
		if (group.coverage !== "metered" || !group.apiEquivalent) continue;
		const vendor = billingVendorOf(String(group.row.model || "") || vendorForTool(String(group.row.tool ?? "")));
		out[vendor] = (out[vendor] ?? 0) + group.apiEquivalent;
	}
	return out;
}

function totalsOf(total: SpendRow, seatCost: number, unassignedSeatCost: number, chargeCost: number, groups: Priced[]): SpendReport["totals"] {
	const withSubscriptions = seatCost + total.chargedCost;
	const withoutSubscriptions = total.chargedCost + total.coveredValue + total.untrackedValue;
	return {
		billed: withSubscriptions,
		withSubscriptions,
		withoutSubscriptions,
		savings: withoutSubscriptions - withSubscriptions,
		subscriptionSavings: calculateSubscriptionSavings({ coveredValue: total.coveredValue, seatCost }),
		seatCost,
		unassignedSeatCost,
		chargeCost,
		chargedByVendor: chargedByVendorOf(groups),
		chargedCost: total.chargedCost,
		coveredValue: total.coveredValue,
		untrackedValue: total.untrackedValue,
		apiEquivalent: total.chargedCost + total.coveredValue + total.untrackedValue,
		responses: total.responses,
		tokens: total.tokens,
		unpricedResponses: total.unpricedResponses,
		unpricedApiResponses: total.unpricedApiResponses,
	};
}

function overTimeRows(groups: Priced[]): SpendDay[] {
	return rollUp(groups)
		.sort((a, b) => a.key.localeCompare(b.key))
		.map((row) => ({
			bucket: row.key,
			chargedCost: row.chargedCost,
			coveredValue: row.coveredValue,
			untrackedValue: row.untrackedValue,
			tokens: row.tokens,
		}));
}

/** The report's totals and its series over time, and nothing else. */
export type SpendSummary = Pick<SpendReport, "totals" | "granularity" | "overTime">;

/**
 * The same totals and series over time as getSpendReport, from the reads they
 * need (prices, subscriptions and their charges, usage overall and per bucket)
 * rather than the whole report's. For readers such as the budget forecast
 * that use nothing else; the figures come from the same code.
 */
export async function getSpendSummary(
	window: Window,
	tenantId: string,
	scope: SpendScope = {},
	zone = "UTC"
): Promise<SpendSummary> {
	const where = scopeWhere(scope);
	const { hourly, expression } = overTimeBucket(window, zone);
	const subscriptionsRead = loadSubscriptions(tenantId);
	const [prices, subscriptions, overall, overTime, charges] = await Promise.all([
		loadModelPrices(tenantId),
		subscriptionsRead,
		loadUsageGroups(window, tenantId, null, where),
		loadUsageGroups(window, tenantId, expression, where),
		subscriptionsRead.then((subs) => loadChargeItems(tenantId, window, subs)),
	]);
	const priced = (rows: UsageRow[]) => classify(rows, prices, subscriptions);
	const total = emptyRow("");
	const activeUsers = new Set<string>();
	const overallGroups = priced(overall);
	for (const group of overallGroups) {
		add(total, group);
		const user = String(group.row.user_name ?? "").toLowerCase();
		if (user) activeUsers.add(user);
	}
	const { unassignedSeatCost, chargeCost, seatCost } = seatCostsFor(subscriptions, window, scope, activeUsers, charges);
	return {
		totals: totalsOf(total, seatCost, unassignedSeatCost, chargeCost, overallGroups),
		granularity: hourly ? "hour" : "day",
		overTime: overTimeRows(priced(overTime)),
	};
}

export async function getSpendReport(
	window: Window,
	tenantId: string,
	scope: SpendScope = {},
	zone = "UTC"
): Promise<SpendReport> {
	const where = scopeWhere(scope);
	const { hourly, expression: bucketExpression } = overTimeBucket(window, zone);

	// SHIELD: one read of the usage table for every breakdown (see loadUsageCube);
	// eight FINAL scans at once outran Home's deadline on a week of data.
	const cubeRead = loadUsageCube(window, tenantId, bucketExpression, where);
	const groupsBy = (column: "bucket" | "user_name" | "host_name" | "project" | "model" | "tool" | "repository" | null) =>
		cubeRead.then((rows) => rollUpUsage(rows, column ? (row) => row[column] : () => ""));
	// SHIELD: read with the rest, not after them; only the shadow-AI step needs it.
	const catalogOverridesRead = catalogOverridesOrEmpty(tenantId);
	const subscriptionsRead = loadSubscriptions(tenantId);

	const [
		prices,
		subscriptions,
		overall,
		overTime,
		person,
		machine,
		project,
		model,
		tool,
		repository,
		output,
		options,
		departments,
		charges,
	] = await Promise.all([
		loadModelPrices(tenantId),
		subscriptionsRead,
		groupsBy(null),
		groupsBy("bucket"),
		groupsBy("user_name"),
		groupsBy("host_name"),
		groupsBy("project"),
		groupsBy("model"),
		groupsBy("tool"),
		groupsBy("repository"),
		loadOutput(window, tenantId, where),
		loadOptions(window, tenantId),
		departmentsByUser(tenantId).catch(() => new Map<string, string>()),
		subscriptionsRead.then((subs) => loadChargeItems(tenantId, window, subs)),
	]);
	// SHIELD: plans the collector reports with no seat on file (best effort).
	const suggestions = scope.userName || scope.hostName ? [] : await loadSeatSuggestions(tenantId, subscriptions).catch(() => []);

	const priced = (rows: UsageRow[]) => classify(rows, prices, subscriptions);
	const all = priced(overall);

	// Totals, and the split by who pays.
	const total = emptyRow("");
	let overageRiskValue = 0;
	const coverage: SpendReport["coverage"] = {
		subscription: { responses: 0, tokens: 0, value: 0 },
		metered: { responses: 0, tokens: 0, value: 0 },
		untracked: { responses: 0, tokens: 0, value: 0 },
	};
	const activeUsers = new Set<string>();
	// SHIELD: Claude Code usage of people whose plan usage Anthropic reports:
	// their extra usage is known (a charge), so it is not estimated here.
	const reporting = new Set(charges.reportingUsers ?? []);
	const overageKnown = (group: Priced) => String(group.row.tool ?? "") === "claude-code" && reporting.has(String(group.row.user_name ?? "").toLowerCase());
	for (const group of all) {
		add(total, group);
		coverage[group.coverage].responses += group.responses;
		coverage[group.coverage].tokens += group.tokens;
		coverage[group.coverage].value += group.apiEquivalent;
		if (group.coverage === "subscription" && group.overageEnabled && !overageKnown(group)) {
			overageRiskValue += group.apiEquivalent;
		}
		const user = String(group.row.user_name ?? "").toLowerCase();
		if (user) activeUsers.add(user);
	}

	const { seatsByUser, unassignedSeatCost, chargeCost, seatCost, countedCharges } = seatCostsFor(subscriptions, window, scope, activeUsers, charges);

	// Seat holders who used nothing in scope. On the person breakdown they are
	// rows of their own — an idle seat is still paid for. Not when narrowed to
	// a machine, where "used nothing here" says nothing about the seat.
	const idleSeatHolders = scope.hostName
		? []
		: Array.from(seatsByUser.keys()).filter((user) => !activeUsers.has(user));

	// Unpriced models, with who used them so the gap has an owner.
	const unpriced = new Map<string, UnpricedModel>();
	for (const group of all) {
		if (!group.unpricedAtApi) continue;
		const modelName = String(group.row.model ?? "");
		const key = `${group.row.tool}|${modelName}`;
		const entry = unpriced.get(key) ?? {
			model: modelName,
			tool: String(group.row.tool ?? ""),
			responses: 0,
			tokens: 0,
			people: [],
			firstSeen: String(group.row.first_seen ?? ""),
			lastSeen: String(group.row.last_seen ?? ""),
			affectsBill: false,
		};
		if (group.unpriced) entry.affectsBill = true;
		entry.responses += group.responses;
		entry.tokens += group.tokens;
		const who = String(group.row.user_name ?? "");
		if (who && !entry.people.includes(who)) entry.people.push(who);
		const first = String(group.row.first_seen ?? "");
		const last = String(group.row.last_seen ?? "");
		if (first && first < entry.firstSeen) entry.firstSeen = first;
		if (last > entry.lastSeen) entry.lastSeen = last;
		unpriced.set(key, entry);
	}

	const machineGroups = priced(machine);
	// SHIELD: with the environment's approved additions to the AI catalogue.
	const shadow = await getShadowAI(window, tenantId, scope, subscriptions, machineGroups, await catalogOverridesRead);

	// Cost against output, joined on the repository both sides record.
	const repoGroups = priced(repository);
	const costByRepo = new Map(rollUp(repoGroups).map((row) => [row.key, row]));
	allocateSeats(repoGroups, costByRepo, seatsByUser);
	costByRepo.forEach(finish);
	const outputRows: ProjectOutput[] = output.map((row) => {
		const cost = costByRepo.get(row.repository);
		return {
			repository: row.repository,
			linesAdded: num(row.lines_added),
			linesRemoved: num(row.lines_removed),
			sessions: num(row.sessions),
			chargedCost: cost?.chargedCost ?? 0,
			coveredValue: cost?.coveredValue ?? 0,
			untrackedValue: cost?.untrackedValue ?? 0,
			withSubscriptions: cost?.withSubscriptions ?? 0,
			withoutSubscriptions: cost?.withoutSubscriptions ?? 0,
		};
	});
	// A repository with spend and nothing written still belongs on the list.
	for (const [repo, cost] of Array.from(costByRepo.entries())) {
		if (!repo || output.some((row) => row.repository === repo)) continue;
		outputRows.push({
			repository: repo,
			linesAdded: 0,
			linesRemoved: 0,
			sessions: 0,
			chargedCost: cost.chargedCost,
			coveredValue: cost.coveredValue,
			untrackedValue: cost.untrackedValue,
			withSubscriptions: cost.withSubscriptions,
			withoutSubscriptions: cost.withoutSubscriptions,
		});
	}
	outputRows.sort(
		(a, b) =>
			b.withSubscriptions - a.withSubscriptions ||
			b.withoutSubscriptions - a.withoutSubscriptions ||
			b.linesAdded - a.linesAdded
	);

	// Bill-affecting gaps first, then by size.
	const unpricedList = Array.from(unpriced.values()).sort(
		(a, b) => Number(b.affectsBill) - Number(a.affectsBill) || b.tokens - a.tokens
	);
	const dataQuality = buildDataQuality(all);
	const totals = totalsOf(total, seatCost, unassignedSeatCost, chargeCost, all);
	const recommendations = buildRecommendations({
		dataQuality,
		unpriced: unpricedList,
		untrackedValue: total.untrackedValue,
		overageRiskValue,
		idleSeatHolders,
		subscriptionSavings: totals.subscriptionSavings,
		planCharges: charges,
		seatSuggestions: suggestions.length,
	});

	return {
		window: { start: window.start.toISOString(), end: window.end.toISOString() },
		scope,
		totals,
		coverage,
		granularity: hourly ? "hour" : "day",
		overTime: overTimeRows(priced(overTime)),
		// Person rows are keyed by the collector's user name; seats are held
		// by lower-cased name, so idle holders arrive lower-cased too.
		byPerson: breakdown(priced(person), seatsByUser, idleSeatHolders),
		byMachine: breakdown(machineGroups, seatsByUser),
		byProject: breakdown(priced(project), seatsByUser),
		byModel: breakdown(priced(model), seatsByUser),
		byTool: breakdown(priced(tool), seatsByUser),
		byDepartment: departments.size
			? breakdown(
					priced(person).map((group) => ({ ...group, label: departments.get(group.label) || NOT_IN_DIRECTORY })),
					seatsByUser
				)
			: { rows: [], distinct: 0 },
		departmentMembers: departments.size ? membersByDepartment(priced(person).map((group) => group.label), departments) : undefined,
		unpriced: unpricedList,
		output: outputRows,
		shadow,
		dataQuality,
		recommendations,
		options,
		currency: subscriptions[0]?.currency || "USD",
		// SHIELD: the charges this view counts, so its items add up to totals.chargeCost.
		planCharges: { ...charges, items: countedCharges },
	};
}
