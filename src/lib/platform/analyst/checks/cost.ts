import getMessage from "@/constants/messages";
import { normalizeVendor, vendorForApp, vendorForService } from "@/lib/platform/collector/ai-catalog";
import { normalizeProviderHint, preferPrice, providerForTool, type ModelPrice } from "@/lib/platform/collector/pricing";
import { calculateSubscriptionSavings } from "@/lib/platform/collector/spend-math";
import { OTHER_VENDOR, SUBSCRIPTION_CATALOG } from "@/lib/platform/collector/subscription-catalog";
import { promptTokensIncludeCache } from "@/lib/platform/pricing/chat-cost";
import type { Pseudonymiser } from "../privacy";
import type { CostEstimate, FindingSeverity } from "../types";
import { heldSubscriptions, repeatedUsage, SMALL_REQUEST, vendorOfSeatProduct, vendorSeats, type ActivityDays, type HeldSubscription, type RepeatedUsage, type VendorSeat } from "./data";
import { DAY_MS, moneyBucket, moneyRange, money, type CheckDefinition, type CheckHit, type CheckWindow } from "./types";
import { coverageOf, costAt, costOfTokens, memoActivityDays, memoPricedUsage, memoPrices, memoSubscriptions, tokenTotal, USAGE_WINDOW_DAYS, vendorOfActivity, type PricedUsage, type Tokens } from "./usage";

// The cost waste finder: money the platform's own data says could be saved,
// each with a monthly estimate and something concrete to do. Estimates are
// ranges, the low end what is near certain and the high end what is possible,
// and every finding says what its figure rests on. Nothing is claimed more
// precisely than the data allows: the windows are thirty days, so a month's
// figure is the window's, and token prices are the price table's.

const m = () => getMessage();
const lower = (s: string) => s.trim().toLowerCase();
const bullet = (lines: string[]) => lines.map((l) => `- ${l}`).join("\n");
const person = (p: Pseudonymiser, name: string) => (name ? p.alias("person", name) : m().ANALYST_CHECK_UNKNOWN_PERSON);

/** A month's share of the window: the windows are thirty days, so one. */
const perMonth = (value: number, windowDays = USAGE_WINDOW_DAYS) => (value * 30) / windowDays;

const round = (v: number) => Math.round(v * 100) / 100;
const estimate = (low: number, high: number, currency = "USD"): CostEstimate => ({ monthlyLow: round(Math.max(0, low)), monthlyHigh: round(Math.max(0, high, low)), currency });

/** A cost finding's severity from its high end: big enough to be a manager's problem, or not. */
export const COST_WARNING_USD = 500;
const severityOf = (e: CostEstimate): FindingSeverity => (e.monthlyHigh >= COST_WARNING_USD ? "warning" : "info");

/** Below this a month, a finding is not worth anyone's time. */
export const COST_MIN_MONTHLY_USD = 10;

const vendorName = (vendor: string) => SUBSCRIPTION_CATALOG.find((v) => v.key === vendor)?.name ?? vendor;

// ---------------------------------------------------------------- idle seats

/** A seat used on fewer days than this in thirty is underused. */
export const UNDERUSED_DAYS = 4;
/** Seats assigned more recently than this are left alone: their holder may not have started. */
export const NEW_SEAT_DAYS = 14;

type SeatData = { subscriptions: HeldSubscription[]; days: ActivityDays[]; vendorSeats: VendorSeat[] };

export const idleSeats: CheckDefinition<SeatData> = {
	id: "idle_seats",
	kind: "cost",
	severity: "info",
	windowDays: USAGE_WINDOW_DAYS,
	links: () => [{ label: m().ANALYST_CHECK_LINK_SUBSCRIPTIONS, href: "/costs?tab=subscriptions" }],
	load: async (ctx) => {
		const [subscriptions, days, seats] = await Promise.all([
			ctx.memo("held-subscriptions", () => heldSubscriptions(ctx.databaseConfigId)),
			memoActivityDays(ctx),
			ctx.memo("vendor-seats", () => vendorSeats(ctx.databaseConfigId)),
		]);
		return { subscriptions, days, vendorSeats: seats };
	},
	evaluate: ({ subscriptions, days, vendorSeats: seats }, ctx, window) => {
		// The days each person used each vendor, from any source.
		const used = new Map<string, Set<string>>();
		const toolDays = new Map<string, Set<string>>();
		for (const row of days) {
			const key = `${vendorOfActivity(row.source, row.name)}|${lower(row.userName)}`;
			used.set(key, new Set([...Array.from(used.get(key) ?? []), ...row.days]));
			if (row.source === "usage") {
				const tk = `${lower(row.name)}|${lower(row.userName)}`;
				toolDays.set(tk, new Set([...Array.from(toolDays.get(tk) ?? []), ...row.days]));
			}
		}
		// What the vendors' own seat lists say was active in the window.
		const vendorActive = new Set<string>();
		const connectorVendors = new Set<string>();
		for (const seat of seats) {
			const vendor = vendorOfSeatProduct(seat.product);
			connectorVendors.add(vendor);
			if (seat.lastActiveAt && new Date(seat.lastActiveAt.replace(" ", "T") + (seat.lastActiveAt.includes("Z") ? "" : "Z")).getTime() >= window.start.getTime()) {
				const user = lower(seat.user);
				vendorActive.add(`${vendor}|${user}`);
				if (user.includes("@")) vendorActive.add(`${vendor}|${user.slice(0, user.indexOf("@"))}`);
			}
		}
		const newSince = ctx.now.getTime() - NEW_SEAT_DAYS * DAY_MS;

		return subscriptions.flatMap((sub): CheckHit[] => {
			if (sub.seatCostMonthly <= 0) return [];
			const vendor = normalizeVendor(sub.vendor);
			const daysFor = (userName: string) => {
				if (vendor === OTHER_VENDOR || sub.matchTools.length) {
					const out = new Set<string>();
					for (const tool of sub.matchTools) for (const d of Array.from(toolDays.get(`${tool}|${lower(userName)}`) ?? [])) out.add(d);
					if (vendor !== OTHER_VENDOR) for (const d of Array.from(used.get(`${vendor}|${lower(userName)}`) ?? [])) out.add(d);
					return out.size;
				}
				return used.get(`${vendor}|${lower(userName)}`)?.size ?? 0;
			};
			const idle: string[] = [];
			const underused: { userName: string; days: number }[] = [];
			for (const seat of sub.seats) {
				if (seat.assignedAt.getTime() > newSince) continue;
				if (vendorActive.has(`${vendor}|${lower(seat.userName)}`)) continue;
				const n = daysFor(seat.userName);
				if (n === 0) idle.push(seat.userName);
				else if (n < UNDERUSED_DAYS) underused.push({ userName: seat.userName, days: n });
			}
			const unassigned = Math.max(0, sub.seatsPurchased - sub.seats.length);
			if (!idle.length && !underused.length && !unassigned) return [];
			const e = estimate((idle.length + unassigned) * sub.seatCostMonthly, (idle.length + unassigned + underused.length) * sub.seatCostMonthly, sub.currency || "USD");
			if (e.monthlyHigh < COST_MIN_MONTHLY_USD) return [];
			const connector = connectorVendors.has(vendor);
			return [
				{
					subjectKey: sub.id,
					severity: severityOf(e),
					confidence: connector ? "high" : "medium",
					render: (p) => ({
						title: m().ANALYST_COST_IDLE_TITLE(sub.name, idle.length + unassigned + underused.length, moneyRange(e)),
						summary: [
							m().ANALYST_COST_IDLE_SUMMARY({ subscription: sub.name, seatCost: money(sub.seatCostMonthly, e.currency), idle: idle.length, underused: underused.length, unassigned, window: USAGE_WINDOW_DAYS }),
							idle.length ? `${m().ANALYST_COST_IDLE_IDLE_HEADING}\n${bullet(idle.slice(0, 15).map((u) => person(p, u)))}` : "",
							underused.length ? `${m().ANALYST_COST_IDLE_UNDERUSED_HEADING}\n${bullet(underused.slice(0, 15).map((u) => m().ANALYST_COST_IDLE_UNDERUSED_PERSON(person(p, u.userName), u.days)))}` : "",
							m().ANALYST_COST_IDLE_ACTION,
						]
							.filter(Boolean)
							.join("\n\n"),
					}),
					counts: [
						{ label: m().ANALYST_CHECK_COUNT_IDLE_SEATS, value: idle.length },
						{ label: m().ANALYST_CHECK_COUNT_UNDERUSED_SEATS, value: underused.length },
						{ label: m().ANALYST_CHECK_COUNT_UNASSIGNED_SEATS, value: unassigned },
					],
					estimate: e,
					assumptions: [
						m().ANALYST_COST_IDLE_ASSUMPTION_USE(UNDERUSED_DAYS),
						m().ANALYST_COST_IDLE_ASSUMPTION_NEW(NEW_SEAT_DAYS),
						connector ? m().ANALYST_COST_IDLE_ASSUMPTION_CONNECTOR : m().ANALYST_COST_IDLE_ASSUMPTION_UNSEEN,
					],
					fingerprint: `${idle.length}|${underused.length}|${unassigned}`,
				},
			];
		});
	},
};

// ------------------------------------------------ premium models on light work

/** Requests that are small… */
export const LIGHT_MIN_SHARE = 0.4;
/** …out of at least this many. */
export const LIGHT_MIN_RESPONSES = 200;
/** A lighter model costs at most this share of the current one, per output token. */
export const LIGHTER_PRICE_SHARE = 0.4;
const NOT_A_CHAT_MODEL = /embed|tts|whisper|audio|image|dall|realtime|transcri|moderation|search|vision|rerank|speech|sora|computer-use|instruct/i;

/** The same provider's most capable model that costs at most LIGHTER_PRICE_SHARE of this one: the next tier down, not the cheapest thing listed. */
export function lighterModel(current: ModelPrice, prices: ModelPrice[]): ModelPrice | null {
	if (current.output <= 0) return null;
	const provider = normalizeProviderHint(current.provider);
	const candidates = prices.filter(
		(p) =>
			normalizeProviderHint(p.provider) === provider &&
			p.modelId !== current.modelId &&
			!NOT_A_CHAT_MODEL.test(p.modelId) &&
			p.output > 0 &&
			p.input > 0 &&
			p.output <= current.output * LIGHTER_PRICE_SHARE &&
			p.input <= current.input
	);
	if (!candidates.length) return null;
	return [...candidates].sort((a, b) => b.output - a.output || preferPrice(a, b))[0];
}

type LightData = { usage: PricedUsage[]; prices: ModelPrice[] };

export const premiumModelOnLightWork: CheckDefinition<LightData> = {
	id: "premium_model_light_work",
	kind: "cost",
	severity: "info",
	windowDays: USAGE_WINDOW_DAYS,
	links: () => [
		{ label: m().ANALYST_CHECK_LINK_COSTS, href: "/costs" },
		{ label: m().ANALYST_CHECK_LINK_MODELS, href: "/costs?tab=models" },
	],
	load: async (ctx) => {
		const [usage, prices] = await Promise.all([memoPricedUsage(ctx), memoPrices(ctx)]);
		return { usage, prices };
	},
	evaluate: ({ usage, prices }) => {
		type Group = { tool: string; model: string; price: ModelPrice; responses: number; small: number; saving: number; smallCost: number; people: Set<string> };
		const groups = new Map<string, Group>();
		for (const row of usage) {
			if (row.coverage !== "metered" || !row.price) continue;
			const key = `${row.tool}|${row.model}`;
			const g = groups.get(key) ?? { tool: row.tool, model: row.model, price: row.price, responses: 0, small: 0, saving: 0, smallCost: 0, people: new Set<string>() };
			g.responses += row.responses;
			g.small += row.small.responses;
			if (row.userName) g.people.add(lower(row.userName));
			groups.set(key, g);
		}
		const hits: CheckHit[] = [];
		for (const [key, g] of Array.from(groups.entries())) {
			if (g.responses < LIGHT_MIN_RESPONSES || g.small / g.responses < LIGHT_MIN_SHARE) continue;
			const lighter = lighterModel(g.price, prices);
			if (!lighter) continue;
			let saving = 0;
			let smallCost = 0;
			for (const row of usage) {
				if (row.coverage !== "metered" || row.tool !== g.tool || row.model !== g.model || !row.price) continue;
				const now = costAt(row.price, row.tool, row.small);
				smallCost += now;
				saving += now - costAt(lighter, row.tool, row.small);
			}
			const monthly = perMonth(saving);
			if (monthly < COST_MIN_MONTHLY_USD) continue;
			// Not every small request can move: the low end assumes half of them do.
			const e = estimate(monthly * 0.5, monthly);
			const share = Math.round((g.small / g.responses) * 100);
			hits.push({
				subjectKey: key,
				severity: severityOf(e),
				confidence: "medium",
				render: () => ({
					title: m().ANALYST_COST_LIGHT_TITLE(g.model, lighter.modelId, moneyRange(e)),
					summary: m().ANALYST_COST_LIGHT_SUMMARY({ tool: g.tool, model: g.model, lighter: lighter.modelId, share, small: g.small, responses: g.responses, smallCost: money(perMonth(smallCost)), people: g.people.size }),
				}),
				counts: [
					{ label: m().ANALYST_CHECK_COUNT_RESPONSES, value: g.responses },
					{ label: m().ANALYST_CHECK_COUNT_SMALL_RESPONSES, value: g.small },
				],
				estimate: e,
				assumptions: [m().ANALYST_COST_LIGHT_ASSUMPTION_SMALL(SMALL_REQUEST.input, SMALL_REQUEST.output), m().ANALYST_COST_LIGHT_ASSUMPTION_RANGE, m().ANALYST_COST_ASSUMPTION_METERED],
				fingerprint: `${lighter.modelId}|${moneyBucket(monthly)}`,
			});
		}
		return hits;
	},
};

// --------------------------------------------------------- missed prompt caching

export const CACHE_MIN_UNCACHED_TOKENS = 5_000_000;
export const CACHE_MAX_HIT_RATE = 0.05;
/** Of the input sent uncached, the share caching could plausibly serve: the range's ends. */
export const CACHEABLE_SHARE = { low: 0.2, high: 0.5 } as const;

export const missedPromptCaching: CheckDefinition<PricedUsage[]> = {
	id: "missed_prompt_caching",
	kind: "cost",
	severity: "info",
	windowDays: USAGE_WINDOW_DAYS,
	links: () => [{ label: m().ANALYST_CHECK_LINK_COSTS, href: "/costs" }],
	load: (ctx) => memoPricedUsage(ctx),
	evaluate: (usage) => {
		const groups = new Map<string, { tool: string; model: string; price: ModelPrice; uncached: number; cacheRead: number; cacheWrite: number; people: Set<string> }>();
		for (const row of usage) {
			if (row.coverage !== "metered" || !row.price) continue;
			const includes = promptTokensIncludeCache(providerForTool(row.tool), row.inputTokens, row.cacheReadTokens, row.cacheWriteTokens);
			const uncached = includes ? Math.max(0, row.inputTokens - row.cacheReadTokens - row.cacheWriteTokens) : row.inputTokens;
			const key = `${row.tool}|${row.model}`;
			const g = groups.get(key) ?? { tool: row.tool, model: row.model, price: row.price, uncached: 0, cacheRead: 0, cacheWrite: 0, people: new Set<string>() };
			g.uncached += uncached;
			g.cacheRead += row.cacheReadTokens;
			g.cacheWrite += row.cacheWriteTokens;
			if (row.userName) g.people.add(lower(row.userName));
			groups.set(key, g);
		}
		const hits: CheckHit[] = [];
		for (const [key, g] of Array.from(groups.entries())) {
			const { price } = g;
			// The provider must price cache reads, and below fresh input, for caching to save anything.
			if (!(price.cacheRead > 0 && price.cacheRead < price.input)) continue;
			const uncachedMonthly = perMonth(g.uncached);
			const hitRate = g.cacheRead / Math.max(1, g.uncached + g.cacheRead + g.cacheWrite);
			if (uncachedMonthly < CACHE_MIN_UNCACHED_TOKENS || hitRate >= CACHE_MAX_HIT_RATE) continue;
			const perToken = (price.input - price.cacheRead) / 1_000_000;
			const e = estimate(uncachedMonthly * CACHEABLE_SHARE.low * perToken, uncachedMonthly * CACHEABLE_SHARE.high * perToken);
			if (e.monthlyHigh < COST_MIN_MONTHLY_USD) continue;
			hits.push({
				subjectKey: key,
				severity: severityOf(e),
				confidence: "medium",
				render: () => ({
					title: m().ANALYST_COST_CACHE_TITLE(g.model, moneyRange(e)),
					summary: m().ANALYST_COST_CACHE_SUMMARY({ tool: g.tool, model: g.model, uncached: Math.round(uncachedMonthly), hitRate: Math.round(hitRate * 1000) / 10, people: g.people.size }),
				}),
				counts: [
					{ label: m().ANALYST_CHECK_COUNT_UNCACHED_TOKENS, value: Math.round(uncachedMonthly) },
					{ label: m().ANALYST_CHECK_COUNT_CACHE_READ_TOKENS, value: g.cacheRead },
				],
				estimate: e,
				assumptions: [m().ANALYST_COST_CACHE_ASSUMPTION(Math.round(CACHEABLE_SHARE.low * 100), Math.round(CACHEABLE_SHARE.high * 100)), m().ANALYST_COST_ASSUMPTION_METERED],
				fingerprint: `${moneyBucket(e.monthlyHigh)}`,
			});
		}
		return hits;
	},
};

// ------------------------------------------------------------- retries and loops

export const RETRY_MIN_REPEATS = 50;
export const RETRY_MIN_SHARE = 0.02;

type RetryData = { repeats: RepeatedUsage[]; usage: PricedUsage[]; prices: ModelPrice[]; subscriptions: Awaited<ReturnType<typeof memoSubscriptions>> };

export const retryWaste: CheckDefinition<RetryData> = {
	id: "retry_waste",
	kind: "cost",
	severity: "info",
	windowDays: USAGE_WINDOW_DAYS,
	links: () => [{ label: m().ANALYST_CHECK_LINK_COSTS, href: "/costs" }],
	load: async (ctx, window) => {
		const [repeats, usage, prices, subscriptions] = await Promise.all([repeatedUsage(ctx.databaseConfigId, window), memoPricedUsage(ctx), memoPrices(ctx), memoSubscriptions(ctx)]);
		return { repeats, usage, prices, subscriptions };
	},
	evaluate: ({ repeats, usage, prices, subscriptions }) => {
		const totals = new Map<string, number>();
		for (const row of usage) if (row.coverage === "metered") totals.set(`${row.tool}|${row.model}`, (totals.get(`${row.tool}|${row.model}`) ?? 0) + row.responses);
		const groups = new Map<string, { tool: string; model: string; repeats: number; cost: number; people: Set<string> }>();
		for (const row of repeats) {
			const usageRow = { ...row, overageEnabled: false };
			if (coverageOf(usageRow, subscriptions).coverage !== "metered") continue;
			const key = `${row.tool}|${row.model}`;
			const g = groups.get(key) ?? { tool: row.tool, model: row.model, repeats: 0, cost: 0, people: new Set<string>() };
			g.repeats += row.repeats;
			g.cost += costOfTokens(usageRow, row as Tokens, prices);
			if (row.userName) g.people.add(lower(row.userName));
			groups.set(key, g);
		}
		const hits: CheckHit[] = [];
		for (const [key, g] of Array.from(groups.entries())) {
			const total = totals.get(key) ?? 0;
			const monthly = perMonth(g.cost);
			if (g.repeats < RETRY_MIN_REPEATS || !total || g.repeats / total < RETRY_MIN_SHARE || monthly < COST_MIN_MONTHLY_USD) continue;
			// Some identical requests are deliberate (a benchmark, a fixed prompt): half is the low end.
			const e = estimate(monthly * 0.5, monthly);
			hits.push({
				subjectKey: key,
				severity: severityOf(e),
				confidence: "medium",
				render: () => ({
					title: m().ANALYST_COST_RETRY_TITLE(g.model || g.tool, moneyRange(e)),
					summary: m().ANALYST_COST_RETRY_SUMMARY({ tool: g.tool, model: g.model, repeats: g.repeats, share: Math.round((g.repeats / total) * 1000) / 10, people: g.people.size }),
				}),
				counts: [
					{ label: m().ANALYST_CHECK_COUNT_REPEATS, value: g.repeats },
					{ label: m().ANALYST_CHECK_COUNT_RESPONSES, value: total },
				],
				estimate: e,
				assumptions: [m().ANALYST_COST_RETRY_ASSUMPTION, m().ANALYST_COST_ASSUMPTION_METERED],
				fingerprint: `${moneyBucket(monthly)}`,
			});
		}
		return hits;
	},
};

// ------------------------------------------------------------ the right plan

/** Metered spend at this multiple of the vendor's top seat makes a seat the cheaper way to pay. */
export const HEAVY_SEAT_MULTIPLE = 1.5;
/** Covered usage worth less than this share of the seat makes the seat the dearer way to pay. */
export const LIGHT_SEAT_SHARE = 0.25;
/** Web or app time on the vendor above this says the seat is used in ways usage rows do not show. */
const LIGHT_SEAT_MAX_WEB_DAYS = 0;

const topSeat = (vendor: string) => {
	const plans = SUBSCRIPTION_CATALOG.find((v) => v.key === vendor)?.plans.filter((p) => p.seatCostMonthly !== null) ?? [];
	return plans.sort((a, b) => (b.seatCostMonthly ?? 0) - (a.seatCostMonthly ?? 0))[0] ?? null;
};

type PlanData = { usage: PricedUsage[]; subscriptions: HeldSubscription[]; days: ActivityDays[] };

export const planFit: CheckDefinition<PlanData> = {
	id: "plan_fit",
	kind: "cost",
	severity: "info",
	windowDays: USAGE_WINDOW_DAYS,
	links: () => [
		{ label: m().ANALYST_CHECK_LINK_SUBSCRIPTIONS, href: "/costs?tab=subscriptions" },
		{ label: m().ANALYST_CHECK_LINK_COSTS, href: "/costs" },
	],
	load: async (ctx) => {
		const [usage, subscriptions, days] = await Promise.all([
			memoPricedUsage(ctx),
			ctx.memo("held-subscriptions", () => heldSubscriptions(ctx.databaseConfigId)),
			memoActivityDays(ctx),
		]);
		return { usage, subscriptions, days };
	},
	evaluate: ({ usage, subscriptions, days }) => {
		const hits: CheckHit[] = [];
		const seatVendorsByUser = new Map<string, Set<string>>();
		for (const sub of subscriptions) for (const seat of sub.seats) {
			const key = lower(seat.userName);
			seatVendorsByUser.set(key, new Set([...Array.from(seatVendorsByUser.get(key) ?? []), normalizeVendor(sub.vendor)]));
		}

		// Heavy metered use where a seat would cost less.
		const metered = new Map<string, { userName: string; vendor: string; cost: number }>();
		for (const row of usage) {
			if (row.coverage !== "metered" || !row.userName) continue;
			const key = `${lower(row.userName)}|${row.vendor}`;
			const e = metered.get(key) ?? { userName: row.userName, vendor: row.vendor, cost: 0 };
			e.cost += row.cost;
			metered.set(key, e);
		}
		for (const e of Array.from(metered.values())) {
			const plan = topSeat(e.vendor);
			if (!plan?.seatCostMonthly) continue;
			if (seatVendorsByUser.get(lower(e.userName))?.has(e.vendor)) continue;
			const monthly = perMonth(e.cost);
			if (monthly < plan.seatCostMonthly * HEAVY_SEAT_MULTIPLE) continue;
			const saving = monthly - plan.seatCostMonthly;
			// A plan has usage limits; some heavy use may still spill past it.
			const est = estimate(saving * 0.5, saving);
			hits.push({
				subjectKey: `${lower(e.userName)}|${e.vendor}|seat`,
				severity: severityOf(est),
				confidence: "medium",
				render: (p) => ({
					title: m().ANALYST_COST_PLAN_SEAT_TITLE(person(p, e.userName), plan.name, moneyRange(est)),
					summary: m().ANALYST_COST_PLAN_SEAT_SUMMARY({ person: person(p, e.userName), vendor: vendorName(e.vendor), metered: money(monthly), plan: plan.name, seat: money(plan.seatCostMonthly ?? 0) }),
				}),
				counts: [{ label: m().ANALYST_CHECK_COUNT_METERED_MONTHLY, value: Math.round(monthly) }],
				estimate: est,
				assumptions: [m().ANALYST_COST_PLAN_SEAT_ASSUMPTION, m().ANALYST_COST_ASSUMPTION_METERED],
				fingerprint: `${plan.key}|${moneyBucket(saving)}`,
			});
		}

		// Seats whose holder's use would cost less by the token.
		const webDays = new Map<string, number>();
		for (const row of days) {
			if (row.source === "usage") continue;
			const vendor = row.source === "site" ? vendorForService(row.name) : vendorForApp(row.name);
			const key = `${lower(row.userName)}|${vendor}`;
			webDays.set(key, (webDays.get(key) ?? 0) + row.days.length);
		}
		for (const sub of subscriptions) {
			if (sub.seatCostMonthly <= 0) continue;
			const vendor = normalizeVendor(sub.vendor);
			for (const seat of sub.seats) {
				const user = lower(seat.userName);
				const covered = perMonth(usage.filter((r) => r.subscriptionId === sub.id && lower(r.userName) === user).reduce((sum, r) => sum + r.cost, 0));
				// No covered use at all is an idle seat (idle_seats), not this.
				if (covered <= 0 || covered > sub.seatCostMonthly * LIGHT_SEAT_SHARE) continue;
				if ((webDays.get(`${user}|${vendor}`) ?? 0) > LIGHT_SEAT_MAX_WEB_DAYS) continue;
				const savings = calculateSubscriptionSavings({ coveredValue: covered, seatCost: sub.seatCostMonthly });
				if (savings >= 0) continue;
				const est = estimate(0, -savings, sub.currency || "USD");
				if (est.monthlyHigh < COST_MIN_MONTHLY_USD) continue;
				hits.push({
					subjectKey: `${user}|${sub.id}|metered`,
					severity: "info",
					confidence: "low",
					render: (p) => ({
						title: m().ANALYST_COST_PLAN_METERED_TITLE(person(p, seat.userName), sub.name, moneyRange(est)),
						summary: m().ANALYST_COST_PLAN_METERED_SUMMARY({ person: person(p, seat.userName), subscription: sub.name, covered: money(covered, est.currency), seat: money(sub.seatCostMonthly, est.currency) }),
					}),
					counts: [{ label: m().ANALYST_CHECK_COUNT_COVERED_MONTHLY, value: Math.round(covered) }],
					estimate: est,
					assumptions: [m().ANALYST_COST_PLAN_METERED_ASSUMPTION],
					fingerprint: `${moneyBucket(-savings)}`,
				});
			}
		}
		return hits;
	},
};

// ------------------------------------------------------------- reworked AI code

export const REWORK_MIN_LINES = 200;
export const REWORK_MIN_RATE = { repo: 0.2, person: 0.3 } as const;

type ReworkData = {
	repos: { repoKey: string; aiLinesWritten: number; aiLinesReworked: number; reworkEvents: number }[];
	people: { key: string; aiLinesWritten: number; aiLinesReworked: number }[];
	settings: { hourlyRate: number; minutesPerLine: number };
};

export const reworkedAiCode: CheckDefinition<ReworkData> = {
	id: "reworked_ai_code",
	kind: "cost",
	severity: "info",
	windowDays: USAGE_WINDOW_DAYS,
	links: () => [
		{ label: m().ANALYST_CHECK_LINK_AI_CODE, href: "/ai-code" },
		{ label: m().ANALYST_CHECK_LINK_EXECUTIVE, href: "/executive" },
	],
	load: async (ctx, window: CheckWindow) => {
		const { readAiCodeSettings } = await import("@/lib/platform/ai-code/settings");
		const { scorecardAiCode, summariseAiCode } = await import("@/lib/platform/ai-code/queries");
		const settings = await readAiCodeSettings(ctx.databaseConfigId, ctx.projectId);
		const span = { since: window.start, until: window.end };
		const [summary, scorecard] = await Promise.all([summariseAiCode(ctx.databaseConfigId, span, settings), scorecardAiCode(ctx.databaseConfigId, span)]);
		return {
			repos: summary.repos,
			people: scorecard.filter((r) => r.dimension === "person" && r.key !== "unknown"),
			settings: { hourlyRate: settings.hourlyRate, minutesPerLine: settings.minutesPerLine },
		};
	},
	evaluate: ({ repos, people, settings }) => {
		const costOf = (lines: number) => {
			const hoursSpent = (lines * settings.minutesPerLine) / 60;
			return { hours: Math.round(hoursSpent * 10) / 10, cost: settings.hourlyRate > 0 ? perMonth(hoursSpent * settings.hourlyRate) : 0 };
		};
		const assumptions = [m().ANALYST_COST_REWORK_ASSUMPTION(settings.minutesPerLine), ...(settings.hourlyRate > 0 ? [] : [m().ANALYST_COST_REWORK_NO_RATE])];
		const hit = (subjectKey: string, written: number, reworked: number, name: (p: Pseudonymiser) => string, kind: "repo" | "person"): CheckHit => {
			const { hours: h, cost } = costOf(reworked);
			// What the fixing cost is the most there is to save; how much is avoidable is not known.
			const est = estimate(0, cost);
			const rate = Math.round((reworked / written) * 100);
			return {
				subjectKey,
				severity: severityOf(est),
				confidence: "medium",
				render: (p) => ({
					title: m().ANALYST_COST_REWORK_TITLE(name(p), rate),
					summary: m().ANALYST_COST_REWORK_SUMMARY({ subject: name(p), kind, written, reworked, rate, hours: h, cost: settings.hourlyRate > 0 ? money(cost) : null }),
				}),
				counts: [
					{ label: m().ANALYST_CHECK_COUNT_AI_LINES, value: written },
					{ label: m().ANALYST_CHECK_COUNT_REWORKED_LINES, value: reworked },
					{ label: m().ANALYST_CHECK_COUNT_REWORK_HOURS, value: h },
				],
				estimate: est,
				assumptions,
				fingerprint: `${Math.round(rate / 10)}|${moneyBucket(cost)}`,
			};
		};
		const out: CheckHit[] = [];
		for (const r of repos) {
			if (r.aiLinesReworked < REWORK_MIN_LINES || r.aiLinesWritten <= 0 || r.aiLinesReworked / r.aiLinesWritten < REWORK_MIN_RATE.repo) continue;
			out.push(hit(`repo|${r.repoKey}`, r.aiLinesWritten, r.aiLinesReworked, () => r.repoKey, "repo"));
		}
		for (const r of people) {
			if (r.aiLinesReworked < REWORK_MIN_LINES || r.aiLinesWritten <= 0 || r.aiLinesReworked / r.aiLinesWritten < REWORK_MIN_RATE.person) continue;
			out.push(hit(`person|${lower(r.key)}`, r.aiLinesWritten, r.aiLinesReworked, (p) => person(p, r.key), "person"));
		}
		return out;
	},
};

export const COST_CHECKS: CheckDefinition<any>[] = [idleSeats, premiumModelOnLightWork, missedPromptCaching, retryWaste, planFit, reworkedAiCode];

