import type { TenantSubscription } from "@/lib/platform/collector/cost";
import { subscriptionFor } from "@/lib/platform/collector/subscription-match";

// SHIELD: Claude extra usage as money billed — derived from what Anthropic
// told Claude Code (reading.ts), reconciled with charges entered from
// receipts.
//
// Anthropic keeps one running total per account of extra usage billed in the
// month, resets it monthly, and every machine signed in to the account caches
// the same total. So:
//
// - Machines are never added together. An account's readings, from every
//   machine, are put in Anthropic's own order (when each was fetched) and only
//   a rise in the total is money: the month's amount is the highest total seen.
// - A fall in the total is the monthly reset. What came before stays counted;
//   counting starts again from zero.
// - Each rise is dated when it was first seen, so a window holds the extra
//   usage that accrued inside it, and is attributed to the account's billing
//   month: from the day of the month the subscription started when Claude
//   Code states it, else the calendar month — and the working says which.
// - A reset nobody saw (every machine was off across it and the new month's
//   first total is already higher than the last one seen) is under-counted by
//   the old total, never double-counted. A receipt for the month corrects it.
// - When a receipt for extra usage is on file for the same subscription and
//   month, the receipt is the amount; the reported figure is shown beside it
//   and any difference flagged, never added to it.

export type ExtraReading = {
	accountHash: string;
	userName: string;
	hostName: string;
	plan: string;
	fetchedAt: Date;
	anchorDay: number | null;
	/** Month-to-date total; null when the reading had none. */
	used: number | null;
	currency: string;
};

export type BillingMonth = {
	/** YYYY-MM of the month's first day. */
	key: string;
	start: Date;
	end: Date;
	basis: "anchor" | "calendar";
	anchorDay: number | null;
};

export type ExtraIncrement = {
	accountHash: string;
	month: BillingMonth;
	at: Date;
	amount: number;
	userName: string;
	hostName: string;
	plan: string;
	currency: string;
};

export type ExtraMonth = {
	accountHash: string;
	month: BillingMonth;
	/** Highest month-to-date total seen in the month, summed over resets within it. */
	amount: number;
	currency: string;
	plan: string;
	/** The reading that last raised the total: whose, on which machine, and when Anthropic said so. */
	userName: string;
	hostName: string;
	asOf: Date;
	/** Every machine that reported the account in the month. */
	hosts: string[];
	resets: number;
};

const DAY = 86_400_000;
const cents = (v: number) => Math.round(v * 100) / 100;

function daysIn(year: number, month: number) {
	return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
}

/** The billing month containing `at`: from the anchor day when known, else the calendar month (UTC). */
export function billingMonthOf(at: Date, anchorDay: number | null): BillingMonth {
	const y = at.getUTCFullYear();
	const m = at.getUTCMonth();
	if (!anchorDay) {
		const start = new Date(Date.UTC(y, m, 1));
		return {
			key: start.toISOString().slice(0, 7),
			start,
			end: new Date(Date.UTC(y, m + 1, 1)),
			basis: "calendar",
			anchorDay: null,
		};
	}
	const startOf = (year: number, month: number) => {
		const norm = new Date(Date.UTC(year, month, 1));
		const yy = norm.getUTCFullYear();
		const mm = norm.getUTCMonth();
		return new Date(Date.UTC(yy, mm, Math.min(anchorDay, daysIn(yy, mm))));
	};
	let start = startOf(y, m);
	if (at.getTime() < start.getTime()) start = startOf(y, m - 1);
	const end = startOf(start.getUTCFullYear(), start.getUTCMonth() + 1);
	return {
		key: start.toISOString().slice(0, 7),
		start,
		end,
		basis: "anchor",
		anchorDay,
	};
}

/** Plans whose extra usage Anthropic bills to the person's own account. */
export function billedToAccount(plan: string): boolean {
	const p = plan.toLowerCase();
	return !p.includes("team") && !p.includes("enterprise");
}

/**
 * Every rise in each account's extra-usage total, dated and attributed to a
 * billing month, and each account's months. Pure; the order of `readings`
 * does not matter.
 */
export function deriveExtraUsage(readings: ExtraReading[]): {
	increments: ExtraIncrement[];
	months: ExtraMonth[];
} {
	const byAccount = new Map<string, ExtraReading[]>();
	for (const r of readings) {
		if (r.used === null || !Number.isFinite(r.used) || r.used < 0 || !r.currency) continue;
		const list = byAccount.get(r.accountHash) ?? [];
		list.push(r);
		byAccount.set(r.accountHash, list);
	}
	const increments: ExtraIncrement[] = [];
	const months = new Map<string, ExtraMonth>();
	for (const [accountHash, list] of Array.from(byAccount.entries())) {
		list.sort((a, b) => a.fetchedAt.getTime() - b.fetchedAt.getTime() || a.hostName.localeCompare(b.hostName));
		// The latest stated anchor applies to the account's whole history.
		const anchor = [...list].reverse().find((r) => r.anchorDay)?.anchorDay ?? null;
		let high = 0;
		let currency = list[0].currency;
		for (const r of list) {
			const used = r.used as number;
			const month = billingMonthOf(r.fetchedAt, anchor);
			const key = `${accountHash}|${month.key}`;
			const entry =
				months.get(key) ??
				({
					accountHash,
					month,
					amount: 0,
					currency: r.currency,
					plan: r.plan,
					userName: r.userName,
					hostName: r.hostName,
					asOf: r.fetchedAt,
					hosts: [],
					resets: 0,
				} as ExtraMonth);
			if (!entry.hosts.includes(r.hostName)) entry.hosts.push(r.hostName);
			// A lower total, or a different currency, is a new month's count.
			if (used < high - 0.000_1 || r.currency !== currency) {
				high = 0;
				currency = r.currency;
				entry.resets += 1;
			}
			const rise = used - high;
			if (rise > 0.000_1) {
				increments.push({
					accountHash,
					month,
					at: r.fetchedAt,
					amount: rise,
					userName: r.userName,
					hostName: r.hostName,
					plan: r.plan,
					currency: r.currency,
				});
				entry.amount += rise;
				entry.userName = r.userName;
				entry.hostName = r.hostName;
				entry.asOf = r.fetchedAt;
				entry.plan = r.plan || entry.plan;
				entry.currency = r.currency;
				high = used;
			} else if (used === high && entry.amount > 0 && r.fetchedAt > entry.asOf) {
				// Still the same total, confirmed later: the figure is current to here.
				entry.asOf = r.fetchedAt;
				entry.hostName = r.hostName;
			}
			months.set(key, entry);
		}
	}
	return {
		increments,
		months: Array.from(months.values())
			.map((m) => ({ ...m, amount: cents(m.amount) }))
			.sort((a, b) => a.month.start.getTime() - b.month.start.getTime() || a.accountHash.localeCompare(b.accountHash)),
	};
}

// ---------------------------------------------------------------- charges

export type HandCharge = {
	id: string;
	subscriptionId: string;
	amount: number;
	chargedAt: Date;
	kind: string;
	note: string;
	/** The person the charge was entered for; "" when not stated. */
	userName?: string;
};

export type PlanCharge = {
	id: string;
	/** receipt: entered from a receipt. reported: Anthropic's figure, as Claude Code cached it. */
	source: "receipt" | "reported";
	subscriptionId: string | null;
	subscriptionName: string;
	/** Lower-cased person the charge belongs to; "" when nobody can be named. */
	userName: string;
	/** In the window. */
	amount: number;
	currency: string;
	at: Date;
	kind: string;
	label: string;
	/** The working, in words. */
	detail: string;
	/** Where it came from. */
	sourceText: string;
};

export type PlanChargeReconciliation = {
	subscriptionId: string;
	subscriptionName: string;
	month: string;
	monthBasis: BillingMonth["basis"];
	receipt: number;
	reported: number;
	/** receipt − reported. */
	difference: number;
	hosts: string[];
	asOf: string;
};

export type PlanCharges = {
	items: PlanCharge[];
	reconciliations: PlanChargeReconciliation[];
	/** Every account-month with reported extra usage that touches the window, for display. */
	reportedMonths: (ExtraMonth & {
		subscriptionId: string | null;
		subscriptionName: string;
		counted: boolean;
		reason: string;
	})[];
	/** Reported extra usage left out of spend, and why (Team and Enterprise plans). */
	excluded: { label: string; amount: number; reason: string }[];
	/**
	 * People (lower-cased) whose Claude Code reports plan usage: their
	 * overage is known, so it is not estimated at API rates.
	 */
	reportingUsers: string[];
};

const usd = (v: number, currency = "USD") =>
	currency === "USD" ? `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : `${v.toFixed(2)} ${currency}`;

export function monthText(month: BillingMonth): string {
	const name = month.start.toLocaleString("en-US", {
		month: "long",
		year: "numeric",
		timeZone: "UTC",
	});
	return month.basis === "anchor"
		? `the billing month from ${month.start.toISOString().slice(0, 10)} (the subscription renews on day ${month.anchorDay})`
		: `${name} (calendar month: Claude Code did not state the billing day)`;
}

export function reportedBasis(hostName: string, asOf: Date): string {
	return `Reported by Anthropic to Claude Code on ${hostName}, as of ${asOf.toISOString().replace(".000Z", "Z")}`;
}

/** The sole holder of a seat on the subscription at a time, if there is exactly one. */
function soleHolder(subscription: TenantSubscription | undefined, at: Date): string {
	if (!subscription) return "";
	const spans =
		subscription.seatHistory ??
		Array.from(subscription.seatUsers).map((user) => ({
			user,
			from: new Date(0),
			to: null,
		}));
	const held = new Set(spans.filter((s) => s.from.getTime() <= at.getTime() && (!s.to || s.to.getTime() > at.getTime())).map((s) => s.user.toLowerCase()));
	return held.size === 1 ? Array.from(held)[0] : "";
}

/**
 * The window's plan charges: receipts dated inside it, and reported extra
 * usage that accrued inside it, less any month a receipt already covers.
 * Pure, so the rules are tested without a database.
 */
export function composePlanCharges(input: {
	window: { start: Date; end: Date };
	readings: ExtraReading[];
	/** Receipts from at least the months the window touches, earlier ones included. */
	handCharges: HandCharge[];
	subscriptions: TenantSubscription[];
}): PlanCharges {
	const { window, subscriptions } = input;
	const inWindow = (at: Date) => at.getTime() >= window.start.getTime() && at.getTime() <= window.end.getTime();
	const subById = new Map(subscriptions.map((s) => [s.id, s]));
	const { increments, months } = deriveExtraUsage(input.readings);
	const monthByKey = new Map(months.map((m) => [`${m.accountHash}|${m.month.key}`, m]));

	const subscriptionOf = (userName: string, plan: string) => subscriptionFor({ user_name: userName, tool: "claude-code", plan }, subscriptions);

	// Which account-months a receipt covers: receipts for extra usage on the
	// same subscription dated in the same billing month.
	const reconciled = new Map<string, PlanChargeReconciliation & { receiptIds: Set<string> }>();
	const coveredMonth = new Set<string>();
	const reportedMonths: PlanCharges["reportedMonths"] = [];
	const excluded: PlanCharges["excluded"] = [];
	for (const month of months) {
		const touches = month.month.start.getTime() <= window.end.getTime() && month.month.end.getTime() > window.start.getTime();
		const subscription = subscriptionOf(month.userName, month.plan);
		const counted = billedToAccount(month.plan);
		const reason = counted ? "" : "Team and Enterprise extra usage is billed on the organization's Anthropic invoice, not to the person's account.";
		if (touches)
			reportedMonths.push({
				...month,
				subscriptionId: subscription?.id ?? null,
				subscriptionName: subscription?.name ?? "",
				counted,
				reason,
			});
		if (!counted) {
			if (touches && month.amount > 0)
				excluded.push({
					label: `Claude extra usage reported for ${month.userName || "an account"} (${month.plan})`,
					amount: month.amount,
					reason,
				});
			continue;
		}
		if (!subscription) continue;
		const receipts = input.handCharges.filter(
			(c) =>
				c.subscriptionId === subscription.id &&
				c.kind === "extra_usage" &&
				c.chargedAt.getTime() >= month.month.start.getTime() &&
				c.chargedAt.getTime() < month.month.end.getTime() &&
				(!c.userName || c.userName.toLowerCase() === month.userName.toLowerCase())
		);
		if (!receipts.length) continue;
		coveredMonth.add(`${month.accountHash}|${month.month.key}`);
		const key = `${subscription.id}|${month.month.key}`;
		const entry = reconciled.get(key) ?? {
			subscriptionId: subscription.id,
			subscriptionName: subscription.name,
			month: month.month.key,
			monthBasis: month.month.basis,
			receipt: 0,
			reported: 0,
			difference: 0,
			hosts: [],
			asOf: month.asOf.toISOString(),
			receiptIds: new Set<string>(),
		};
		for (const r of receipts) {
			if (entry.receiptIds.has(r.id)) continue;
			entry.receiptIds.add(r.id);
			entry.receipt += r.amount;
		}
		entry.reported += month.amount;
		for (const h of month.hosts) if (!entry.hosts.includes(h)) entry.hosts.push(h);
		if (month.asOf.toISOString() > entry.asOf) entry.asOf = month.asOf.toISOString();
		reconciled.set(key, entry);
	}
	const reconciliations = Array.from(reconciled.values()).map(({ receiptIds: _ids, ...r }) => ({
		...r,
		receipt: cents(r.receipt),
		reported: cents(r.reported),
		difference: cents(r.receipt - r.reported),
	}));

	const items: PlanCharge[] = [];
	for (const c of input.handCharges) {
		if (!inWindow(c.chargedAt)) continue;
		const subscription = subById.get(c.subscriptionId);
		const recon = reconciliations.find(
			(r) => r.subscriptionId === c.subscriptionId && c.kind === "extra_usage" && reconciled.get(`${r.subscriptionId}|${r.month}`)?.receiptIds.has(c.id)
		);
		const kindText = c.kind === "other" ? "charge" : "extra usage";
		items.push({
			id: c.id,
			source: "receipt",
			subscriptionId: c.subscriptionId,
			subscriptionName: subscription?.name ?? "",
			userName: (c.userName || soleHolder(subscription, c.chargedAt)).toLowerCase(),
			amount: cents(c.amount),
			currency: subscription?.currency || "USD",
			at: c.chargedAt,
			kind: c.kind,
			label: `${subscription?.name ?? "Subscription"}: ${kindText}`,
			detail:
				`Charged ${c.chargedAt.toISOString().slice(0, 10)}${c.note ? ` · ${c.note}` : ""}` +
				(recon
					? ` · Anthropic reported ${usd(recon.reported)} for ${recon.month}; the receipt counts instead${recon.difference ? ` (differs by ${usd(recon.difference)})` : " (they agree)"}`
					: ""),
			sourceText: "Entered from the receipt under Subscriptions",
		});
	}

	// Reported rises in the window, one item per account and month.
	const reported = new Map<string, PlanCharge>();
	for (const inc of increments) {
		if (!inWindow(inc.at) || !billedToAccount(inc.plan)) continue;
		if (coveredMonth.has(`${inc.accountHash}|${inc.month.key}`)) continue;
		const key = `${inc.accountHash}|${inc.month.key}`;
		const month = monthByKey.get(key)!;
		const subscription = subscriptionOf(month.userName, month.plan);
		const item =
			reported.get(key) ??
			({
				id: `reported:${inc.accountHash.slice(0, 12)}:${inc.month.key}`,
				source: "reported",
				subscriptionId: subscription?.id ?? null,
				subscriptionName: subscription?.name ?? "",
				userName: month.userName.toLowerCase(),
				amount: 0,
				currency: inc.currency,
				at: inc.at,
				kind: "extra_usage",
				label: `Claude extra usage: ${month.userName || "unnamed account"}${subscription ? ` (${subscription.name})` : ""}`,
				detail: "",
				sourceText: reportedBasis(month.hostName, month.asOf),
			} as PlanCharge);
		item.amount += inc.amount;
		item.at = inc.at;
		reported.set(key, item);
	}
	for (const [key, item] of Array.from(reported.entries())) {
		const month = monthByKey.get(key)!;
		item.amount = cents(item.amount);
		const part = Math.abs(item.amount - month.amount) < 0.005 ? "all of it in this period" : `${usd(item.amount, item.currency)} of it accrued in this period`;
		item.detail =
			`Highest month-to-date extra-usage total Anthropic reported for this account in ${monthText(month.month)}: ${usd(month.amount, month.currency)}, ${part}. ` +
			`${month.hosts.length > 1 ? `${month.hosts.length} machines reported the account; the highest total counts once, not per machine.` : "One machine reported the account."}` +
			(month.resets ? " The total fell once in the month, read as Anthropic's monthly reset." : "") +
			(item.subscriptionId ? "" : " No subscription on file covers this account.");
		if (item.amount > 0) items.push(item);
	}
	items.sort((a, b) => a.at.getTime() - b.at.getTime());
	const reportingUsers = Array.from(new Set(input.readings.map((r) => r.userName.toLowerCase()).filter(Boolean))).sort();
	return { items, reconciliations, reportedMonths, excluded, reportingUsers };
}

/** SHIELD: extra usage actually billed in the window, from receipts and Anthropic's reports. */
export function extraUsageBilled(charges: PlanCharges | undefined): { amount: number; accounts: number; reported: number; receipts: number } {
	const items = (charges?.items ?? []).filter((i) => i.kind === "extra_usage");
	const reported = cents(items.filter((i) => i.source === "reported").reduce((s, i) => s + i.amount, 0));
	const receipts = cents(items.filter((i) => i.source === "receipt").reduce((s, i) => s + i.amount, 0));
	return { amount: cents(reported + receipts), accounts: new Set(items.map((i) => i.userName || i.subscriptionId || i.id)).size, reported, receipts };
}

/** Per-subscription totals of a window's charges; reported charges on no subscription under "". */
export function chargesBySubscription(charges: PlanCharges): Map<string, number> {
	const out = new Map<string, number>();
	for (const item of charges.items) {
		const key = item.subscriptionId ?? "";
		out.set(key, cents((out.get(key) ?? 0) + item.amount));
	}
	return out;
}

export const PLAN_READING_LOOKBACK_MS = 70 * DAY;
