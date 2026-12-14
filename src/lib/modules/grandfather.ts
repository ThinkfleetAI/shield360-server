// SHIELD: product modules — how long the grants every organisation was given
// when modules launched (organisation_module_grants, source "grandfathered")
// last. Pure; read by entitlements.ts when it resolves the plan record.
//
//   Paying organisations (Team or Enterprise, active, trialing or past due):
//   no end. Their grandfathered modules stay for as long as they pay.
//
//   Organisations on the free Personal plan (including a paid plan that was
//   paused or cancelled, which falls back to Personal): moved to Personal's
//   entitlements at their next renewal date after the rule took effect —
//   the first monthly anniversary of their billing period (or, with no
//   subscription, of their plan record) after GRANDFATHER_RULE_FROM. Nothing
//   changes on deploy: that date is always in the future when the rule starts.
//
// An end a platform administrator set on the grants themselves (PUT
// /api/admin/organisations/[id]/modules, endGrandfathered) still applies, to
// paying organisations too; the earlier of the two wins.

/**
 * OWNER: when the renewal rule took effect — the deploy date of the change
 * that introduced it. SHIELD360_GRANDFATHER_RULE_FROM (an ISO date or
 * date-time) overrides it.
 */
export const GRANDFATHER_RULE_FROM = "2026-10-14T00:00:00.000Z";

export function grandfatherRuleFrom(env: Record<string, string | undefined> = process.env): Date {
	const raw = env.SHIELD360_GRANDFATHER_RULE_FROM?.trim();
	const parsed = raw ? new Date(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T00:00:00.000Z` : raw) : null;
	return parsed && !Number.isNaN(parsed.getTime()) ? parsed : new Date(GRANDFATHER_RULE_FROM);
}

const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month + 1, 0)).getUTCDate();

/** `anchor` moved by whole months, on its day of the month (the last day where the month is shorter). */
export function addMonths(anchor: Date, months: number): Date {
	const total = anchor.getUTCFullYear() * 12 + anchor.getUTCMonth() + months;
	const year = Math.floor(total / 12);
	const month = total - year * 12;
	const day = Math.min(anchor.getUTCDate(), daysInMonth(year, month));
	return new Date(
		Date.UTC(year, month, day, anchor.getUTCHours(), anchor.getUTCMinutes(), anchor.getUTCSeconds(), anchor.getUTCMilliseconds())
	);
}

/** The first monthly anniversary of `anchor` strictly after `after`. */
export function nextAnniversary(anchor: Date, after: Date): Date {
	let months = (after.getUTCFullYear() - anchor.getUTCFullYear()) * 12 + (after.getUTCMonth() - anchor.getUTCMonth()) - 1;
	let candidate = addMonths(anchor, months);
	while (candidate <= after) candidate = addMonths(anchor, ++months);
	return candidate;
}

export type GrandfatherPlanFacts = {
	/** What applies now (plan-record.ts effectivePlanOf). */
	effectivePlan: string;
	/** The billing period's end, where the organisation has a subscription. */
	currentPeriodEnd: Date | null;
	/** When the plan record was created: the anchor without a subscription. */
	createdAt: Date | null;
};

/**
 * When an organisation's grandfathered grants end under the renewal rule:
 * null (no end) for a paying organisation; for one on Personal, its next
 * renewal date after the rule took effect.
 */
export function grandfatheredEnd(facts: GrandfatherPlanFacts, ruleFrom: Date = grandfatherRuleFrom()): Date | null {
	if (facts.effectivePlan !== "personal") return null;
	const anchor = facts.currentPeriodEnd ?? facts.createdAt;
	// No anchor at all: a full month from the rule, never sooner.
	if (!anchor || Number.isNaN(anchor.getTime())) return addMonths(ruleFrom, 1);
	return nextAnniversary(anchor, ruleFrom);
}
