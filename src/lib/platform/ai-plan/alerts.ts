import getMessage from "@/constants/messages";
import type { AlertEventInput } from "@/lib/alerts/emit";
import { planLabel } from "@/lib/platform/ai-accounts/plan-label";
import { billingMonthOf } from "./extra-usage";

// SHIELD: Claude plan alerts — once per transition, never per reading.
//
//   ai_plan.limit_reached            a five-hour or weekly window went from
//                                    not used up to used up
//   ai_plan.extra_usage_started      the month's extra-usage total first rose
//                                    above zero
//   ai_plan.extra_usage_cap_reached  the account's monthly cap was reached
//
// A transition is judged against the account's previous reading from any
// machine, in Anthropic's fetch order, and only for the account's newest
// reading: a stale cache arriving late raises nothing. The dedupe key names
// the window instance (its reset time) or the billing month, so two machines
// reporting the same moment raise one alert. Alerts name the plan only, never
// the person, the machine or the account.

export type PlanState = {
	fetchedAt: Date;
	plan: string;
	anchorDay: number | null;
	fiveHourUtil: number | null;
	fiveHourResetsAt: Date | null;
	fiveHourLocked: string;
	sevenDayUtil: number | null;
	sevenDayResetsAt: Date | null;
	sevenDayLocked: string;
	extraEnabled: boolean | null;
	extraUsed: number | null;
	extraCurrency: string;
	extraCapReached: boolean;
};

export type PlanTransition =
	| { kind: "ai_plan.limit_reached"; window: "five_hour" | "seven_day"; resetsAt: Date | null }
	| { kind: "ai_plan.extra_usage_started"; month: string; amount: number }
	| { kind: "ai_plan.extra_usage_cap_reached"; month: string; amount: number };

const reached = (util: number | null, locked: string) => (util !== null && util >= 100) || Boolean(locked);

/**
 * What changed between the account's previous reading and this one. Pure.
 * `monthBefore` is what earlier readings in this one's billing month showed.
 */
export function planTransitions(current: PlanState, previous: PlanState | null, monthBefore: { extraSeen: boolean; capSeen: boolean }, newest: boolean): PlanTransition[] {
	if (!newest) return [];
	const out: PlanTransition[] = [];
	if (reached(current.fiveHourUtil, current.fiveHourLocked) && !(previous && reached(previous.fiveHourUtil, previous.fiveHourLocked))) {
		out.push({ kind: "ai_plan.limit_reached", window: "five_hour", resetsAt: current.fiveHourResetsAt });
	}
	if (reached(current.sevenDayUtil, current.sevenDayLocked) && !(previous && reached(previous.sevenDayUtil, previous.sevenDayLocked))) {
		out.push({ kind: "ai_plan.limit_reached", window: "seven_day", resetsAt: current.sevenDayResetsAt });
	}
	const month = billingMonthOf(current.fetchedAt, current.anchorDay).key;
	if (current.extraUsed !== null && current.extraUsed > 0 && !monthBefore.extraSeen) {
		out.push({ kind: "ai_plan.extra_usage_started", month, amount: current.extraUsed });
	}
	if (current.extraCapReached && !monthBefore.capSeen) {
		out.push({ kind: "ai_plan.extra_usage_cap_reached", month, amount: current.extraUsed ?? 0 });
	}
	return out;
}

const money = (amount: number, currency: string) =>
	currency === "USD" || !currency ? `$${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : `${amount.toFixed(2)} ${currency}`;

/** The alert for a transition. Plan and figures only. */
export function planAlert(t: PlanTransition, current: PlanState, ctx: { organisationId: string; tenantId: string; accountHash: string }): AlertEventInput {
	const m = getMessage();
	const plan = planLabel("claude-code", current.plan) || m.AI_ACCOUNTS_PLAN_UNKNOWN;
	const base = { organisationId: ctx.organisationId, databaseConfigId: ctx.tenantId, link: "/costs?tab=subscriptions", occurredAt: current.fetchedAt };
	const account = ctx.accountHash.slice(0, 16);
	if (t.kind === "ai_plan.limit_reached") {
		const window = t.window === "five_hour" ? m.AI_PLAN_WINDOW_FIVE_HOUR : m.AI_PLAN_WINDOW_SEVEN_DAY;
		return {
			...base,
			kind: t.kind,
			severity: "info",
			title: m.AI_PLAN_ALERT_LIMIT_TITLE(plan, window),
			body: m.AI_PLAN_ALERT_LIMIT_BODY(window, t.resetsAt ? t.resetsAt.toISOString().replace(".000Z", "Z") : null, current.extraEnabled),
			dedupeKey: `ai-plan:limit:${account}:${t.window}:${t.resetsAt ? t.resetsAt.toISOString() : current.fetchedAt.toISOString().slice(0, 13)}`,
			attributes: { plan: current.plan, window: t.window, extraUsageOn: current.extraEnabled === true },
		};
	}
	if (t.kind === "ai_plan.extra_usage_started") {
		return {
			...base,
			kind: t.kind,
			severity: "warning",
			title: m.AI_PLAN_ALERT_EXTRA_TITLE(plan),
			body: m.AI_PLAN_ALERT_EXTRA_BODY(money(t.amount, current.extraCurrency), t.month),
			dedupeKey: `ai-plan:extra:${account}:${t.month}`,
			attributes: { plan: current.plan, month: t.month, amount: t.amount, currency: current.extraCurrency },
		};
	}
	return {
		...base,
		kind: t.kind,
		severity: "warning",
		title: m.AI_PLAN_ALERT_CAP_TITLE(plan),
		body: m.AI_PLAN_ALERT_CAP_BODY(money(t.amount, current.extraCurrency)),
		dedupeKey: `ai-plan:cap:${account}:${t.month}`,
		attributes: { plan: current.plan, month: t.month, amount: t.amount, currency: current.extraCurrency },
	};
}
