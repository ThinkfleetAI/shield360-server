import prisma from "@/lib/prisma";
import { MS_PER_MONTH, loadSubscriptions, seatWindowCost, type TenantSubscription } from "@/lib/platform/collector/cost";
import { getSpendReport, getSpendSummary, type SpendReport } from "@/lib/platform/collector/spend-report";
import type { Window } from "@/lib/platform/collector/queries";
import { readAiCost, type AiCostReport } from "@/lib/platform/spend/ai-cost";
import { vendorSpend } from "@/lib/platform/spend/read";
import { spendTypeLabel } from "@/lib/platform/connectors/spend/descriptors";
import type { PlanCharges } from "@/lib/platform/ai-plan/extra-usage";

// SHIELD: the cost ledger — one figure for AI spend in a window, and the
// working behind it.
//
// The total is the shared definition every page shows (spend/ai-cost.ts):
// seats and one-off charges, what each connected vendor billed for API use,
// AI services on the cloud bill, and usage on vendors with no connected bill
// priced by Shield360 and labelled an estimate. This adds what a finance
// reader needs to trust it: each part's line items down to the records, what
// was left out and why, how fresh the inputs are, and splits by vendor and
// person that add back up to the total.
//
// Nothing here prices anything a second time; the parts come from the same
// reads the pages use, and `checks` says whether they reconcile.

/** SHIELD: "reported" is a figure the vendor stated (Claude extra usage, as Anthropic told Claude Code), not an invoice. */
export type LedgerBasis = "contract" | "receipt" | "invoice" | "reported" | "estimate";

export type LedgerLine = {
	label: string;
	amount: number;
	/** How the amount was arrived at, in words: "3 seats × $200 a month × 0.47 months". */
	detail: string;
	/** Where it came from: a subscription, a connector, Shield360's price table. */
	source: string;
};

export type LedgerPart = {
	key: "seats" | "charges" | "reported" | "api" | "cloud" | "estimated";
	amount: number;
	basis: LedgerBasis;
	lines: LedgerLine[];
	/** The page whose own figure this part is. */
	href: string;
};

export type LedgerExclusion = { key: string; label: string; amount: number; reason: string };

export type LedgerSplitRow = { key: string; label: string; amount: number; estimated: number };

export type FinanceLedger = {
	window: { start: string; end: string; zone: string };
	currency: string;
	/** Other currencies found on subscriptions; amounts are not converted. */
	otherCurrencies: string[];
	total: number;
	previousTotal: number | null;
	/** The part of `total` priced by Shield360 rather than billed. */
	estimated: number;
	/** Share of `total` backed by an invoice, a receipt or a contract price. */
	billedShare: number;
	parts: LedgerPart[];
	excluded: LedgerExclusion[];
	/** What plan usage would have cost at API rates. Context, never spend. */
	planValue: { covered: number; untracked: number; seatCost: number };
	waste: { unassignedSeatCost: number; idleSeats: number; idleSeatMonthlyCost: number };
	byVendor: LedgerSplitRow[];
	byDepartment: LedgerSplitRow[];
	byPerson: LedgerSplitRow[];
	/**
	 * SHIELD: chargeback — what each vendor API key was billed in the window
	 * (invoice basis, inside the "api" part). Not a split of the total: key
	 * bills sit beside the people's priced usage, so these rows add up to the
	 * keyed part of the API bill, never to `total`.
	 */
	byKey: LedgerSplitRow[];
	/**
	 * SHIELD: cost per app — instrumented applications' priced usage by the
	 * app (service) that made the calls (spend/app-cost.ts). Not a split of the
	 * total: `amount` is the app's usage priced by Shield360 (an estimate),
	 * `estimated` the part the total counts (vendors with no connected bill,
	 * inside the "estimated" part); the rest is inside a connected vendor bill.
	 * The rows add up to the application usage behind the total.
	 */
	byApplication: LedgerSplitRow[];
	/**
	 * SHIELD: cost per end customer — the same application usage split by the
	 * builder's customer the calls were tagged with. Keys are tenant ids as
	 * stored; "untagged" is calls with no customer, "other" the long tail past
	 * the largest customers. Like byApplication, an estimate and not a split
	 * of the total; the rows add up to the apps'.
	 */
	byCustomer: LedgerSplitRow[];
	/** What no person or department carries: unassigned seats, plan charges, bills that cannot be split. */
	unattributed: number;
	freshness: { lastBillDay: string | null; unpricedResponses: number; unpricedModels: string[] };
	checks: {
		partsSumToTotal: boolean;
		vendorsSumToTotal: boolean;
		peopleSumToTotal: boolean;
		seatsMatchReport: boolean;
		/** SHIELD: the apps' usage adds up to the application usage the total is made from, and their counted parts to its estimate. */
		applicationsMatchUsage: boolean;
		/** SHIELD: the customers' usage (untagged and the long tail included) adds up to the apps'. */
		customersMatchApplications: boolean;
	};
};

const cents = (v: number) => Math.round(v * 100) / 100;
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const usd = (v: number) => `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Each subscription's seats for the window: billable seats × monthly price × months. */
export function seatLines(subscriptions: TenantSubscription[], window: Window): LedgerLine[] {
	const months = Math.max(window.end.getTime() - window.start.getTime(), 0) / MS_PER_MONTH;
	return subscriptions
		.map((s) => {
			const cost = seatWindowCost(s, window);
			// Seat-months over the window's months: the average seats paid for.
			const seats = months > 0 ? (cost.heldMonths + cost.unassignedMonths) / months : 0;
			const whole = Math.abs(seats - Math.round(seats)) < 0.005;
			const count = whole ? String(Math.round(seats)) : seats.toFixed(2);
			const held = cost.unassignedMonths > 0 ? ` (${(cost.heldMonths / (months || 1)).toFixed(whole ? 0 : 2)} held, the rest bought and unassigned)` : "";
			return {
				label: s.plan ? `${s.name} (${s.plan})` : s.name,
				amount: cents(cost.total),
				detail: `${count} ${count === "1" ? "seat" : "seats"}${held} × ${usd(s.seatCostMonthly)} a month × ${months.toFixed(2)} months`,
				source: `Subscription on file, ${s.vendor}`,
			};
		})
		.filter((line) => line.amount !== 0)
		.sort((a, b) => b.amount - a.amount);
}

/**
 * SHIELD: the spend report's plan charges as ledger lines: receipts, and Claude
 * extra usage Anthropic reported, each with its working and source.
 */
export function planChargeLines(charges: PlanCharges | undefined): { receipts: LedgerLine[]; reported: LedgerLine[]; excluded: LedgerExclusion[] } {
	if (!charges) return { receipts: [], reported: [], excluded: [] };
	const line = (item: PlanCharges["items"][number]): LedgerLine => ({ label: item.label, amount: cents(item.amount), detail: item.detail, source: item.sourceText });
	return {
		receipts: charges.items.filter((i) => i.source === "receipt").map(line),
		reported: charges.items.filter((i) => i.source === "reported").map(line),
		excluded: charges.excluded.map((e, i) => ({ key: `plan-extra:${i}`, label: e.label, amount: cents(e.amount), reason: e.reason })),
	};
}

async function chargeLines(tenantId: string, window: Window): Promise<LedgerLine[]> {
	const rows = await prisma.subscriptionCharge.findMany({
		where: { subscription: { databaseConfigId: tenantId }, chargedAt: { gte: window.start, lte: window.end } },
		include: { subscription: { select: { name: true } } },
		orderBy: { chargedAt: "asc" },
	});
	return rows.map((row) => ({
		label: `${row.subscription.name}: ${row.kind === "other" ? "charge" : "extra usage"}`,
		amount: cents(row.amount),
		detail: `Charged ${row.chargedAt.toISOString().slice(0, 10)}${row.note ? ` · ${row.note}` : ""}`,
		source: "Entered from the receipt under Subscriptions",
	}));
}

const VENDOR_OF_SOURCE: Record<string, string> = {
	openai_costs: "openai",
	anthropic_costs: "anthropic",
	// SHIELD: Claude Enterprise usage is Anthropic's bill too (a different organisation from the Console one; see spend/types.ts).
	claude_enterprise: "anthropic",
	azure_openai: "azure",
	aws_bedrock: "aws",
	aws_costs: "aws",
	azure_costs: "azure",
	gcp_costs: "google",
};

/** Builds the ledger from the reads the pages already make. Exported for tests. */
export function composeLedger(input: {
	window: Window;
	zone: string;
	report: SpendReport;
	aiCost: AiCostReport;
	previousTotal: number | null;
	subscriptions: TenantSubscription[];
	charges: LedgerLine[];
	/** SHIELD: Claude extra usage Anthropic reported, inside `totals.chargeCost`. */
	reportedCharges?: LedgerLine[];
	/** SHIELD: reported extra usage left out of spend, and why. */
	chargeExclusions?: LedgerExclusion[];
	idle: { seats: number; monthlyCost: number };
	lastBillDay: string | null;
	/** SHIELD: chargeback — vendor-billed spend per API key id; omitted when no connector lists keys. */
	keys?: { keyId: string; label: string; amount: number }[];
}): FinanceLedger {
	const { report, aiCost, subscriptions } = input;
	const totals = report.totals;

	const seats = seatLines(subscriptions, input.window);
	const chargeAmount = cents(Number(totals.chargeCost) || 0);
	const seatAmount = cents(aiCost.subscriptions - chargeAmount);
	// SHIELD: of the charges, what Anthropic reported; the rest is receipts.
	const reportedLines = input.reportedCharges ?? [];
	const reportedAmount = cents(Math.min(chargeAmount, sum(reportedLines.map((l) => l.amount))));
	const receiptAmount = cents(chargeAmount - reportedAmount);

	const parts: LedgerPart[] = [
		{ key: "seats", amount: seatAmount, basis: "contract", lines: seats, href: "/costs?tab=subscriptions" },
	];
	if (receiptAmount || input.charges.length) {
		parts.push({ key: "charges", amount: receiptAmount, basis: "receipt", lines: input.charges, href: "/costs?tab=subscriptions" });
	}
	if (reportedAmount || reportedLines.length) {
		parts.push({ key: "reported", amount: reportedAmount, basis: "reported", lines: reportedLines, href: "/costs?tab=subscriptions" });
	}
	if (aiCost.apiBilled !== null) {
		parts.push({
			key: "api",
			amount: cents(aiCost.apiBilled),
			basis: "invoice",
			lines: aiCost.apiBySource.map((row) => ({
				label: spendTypeLabel(row.source),
				amount: row.amount,
				detail: "Usage the vendor billed in the period",
				source: `${spendTypeLabel(row.source)} billing connector`,
			})),
			href: "/costs?tab=reconcile",
		});
	}
	if (aiCost.cloudAi !== null) {
		parts.push({
			key: "cloud",
			amount: cents(aiCost.cloudAi),
			basis: "invoice",
			lines: aiCost.cloudAiLines.map((row) => ({
				label: row.item,
				amount: row.amount,
				detail: "AI service on the cloud bill",
				source: `${spendTypeLabel(row.source)} bill`,
			})),
			href: "/costs?tab=cloud",
		});
	}
	const unbilled = aiCost.usageByVendor.filter((row) => !row.billed);
	if (aiCost.estimated > 0) {
		const lines: LedgerLine[] = [];
		for (const row of unbilled) {
			if (row.endpoints) lines.push({ label: `${row.vendor}: endpoint usage`, amount: row.endpoints, detail: "Metered tokens the collector saw × the model's price", source: "Shield360 price table" });
			if (row.apps) lines.push({ label: `${row.vendor}: application usage`, amount: row.apps, detail: "Cost instrumented applications recorded per call", source: "Application traces" });
		}
		parts.push({ key: "estimated", amount: cents(aiCost.estimated), basis: "estimate", lines, href: "/costs" });
	}

	const excluded: LedgerExclusion[] = [...(input.chargeExclusions ?? [])];
	for (const row of aiCost.usageByVendor.filter((r) => r.billed)) {
		const amount = cents(row.endpoints + row.apps);
		if (amount) excluded.push({ key: `in-bill:${row.vendor}`, label: `${row.vendor} usage priced by Shield360`, amount, reason: `Already in ${row.vendor}'s connected bill, which counts instead.` });
	}
	for (const row of aiCost.cloudBilledElsewhere) {
		excluded.push({ key: `cloud:${row.source}:${row.item}`, label: `${row.item} on the ${spendTypeLabel(row.source)} bill`, amount: row.amount, reason: "Already billed through its own AI vendor connector." });
	}
	if (totals.coveredValue) excluded.push({ key: "plan-covered", label: "Plan usage at API rates", amount: cents(totals.coveredValue), reason: "Covered by seats on file: the seat is the cost, not the tokens." });
	if (totals.untrackedValue) excluded.push({ key: "plan-untracked", label: "Usage on plans not on file, at API rates", amount: cents(totals.untrackedValue), reason: "Paid on a plan with no subscription recorded. Add the subscription to count its seats." });

	const total = cents(aiCost.total);
	const partsTotal = cents(sum(parts.map((p) => p.amount)));
	const estimated = cents(aiCost.estimated);

	// By vendor: seats and charges by the subscription's vendor, bills by source, estimates by vendor.
	const vendors = new Map<string, { amount: number; estimated: number }>();
	const addVendor = (vendor: string, amount: number, est = 0) => {
		const row = vendors.get(vendor) ?? { amount: 0, estimated: 0 };
		row.amount += amount;
		row.estimated += est;
		vendors.set(vendor, row);
	};
	const months = Math.max(input.window.end.getTime() - input.window.start.getTime(), 0) / MS_PER_MONTH;
	for (const s of subscriptions) addVendor(s.vendor || "other", seatWindowCost(s, input.window).total);
	addVendor("charges", chargeAmount);
	for (const row of aiCost.apiBySource) addVendor(VENDOR_OF_SOURCE[row.source] ?? row.source, row.amount);
	for (const row of aiCost.cloudAiLines) addVendor(VENDOR_OF_SOURCE[row.source] ?? row.source, row.amount);
	if (aiCost.apiBilled === null) {
		for (const row of aiCost.usageByVendor) addVendor(row.vendor, row.endpoints + row.apps, row.endpoints + row.apps);
	} else {
		for (const row of unbilled) addVendor(row.vendor, row.endpoints + row.apps, row.endpoints + row.apps);
	}
	const byVendor = Array.from(vendors.entries())
		.map(([key, row]) => ({ key, label: key === "charges" ? "Extra usage and charges" : key, amount: cents(row.amount), estimated: cents(row.estimated) }))
		.filter((row) => row.amount !== 0)
		.sort((a, b) => b.amount - a.amount);

	// By person and department: their seats plus their metered usage, priced.
	// What no one carries is its own figure, so the rows add up to the total.
	const byPerson = report.byPerson.rows
		.map((row) => ({ key: row.key, label: row.key, amount: cents(row.withSubscriptions), estimated: cents(row.chargedCost) }))
		.filter((row) => row.amount !== 0)
		.sort((a, b) => b.amount - a.amount);
	const byDepartment = report.byDepartment.rows
		.map((row) => ({ key: row.key, label: row.key, amount: cents(row.withSubscriptions), estimated: cents(row.chargedCost) }))
		.filter((row) => row.amount !== 0)
		.sort((a, b) => b.amount - a.amount);
	const attributed = cents(sum(byDepartment.map((row) => row.amount)));
	const unattributed = cents(total - attributed);

	const backed = sum(parts.filter((p) => p.basis !== "estimate").map((p) => p.amount));
	const currencies = Array.from(new Set(subscriptions.map((s) => (s.currency || "USD").toUpperCase())));
	const currency = currencies.includes("USD") || !currencies.length ? "USD" : currencies[0];
	const close = (a: number, b: number) => Math.abs(a - b) < 0.05;
	// SHIELD: cost per app. Each app row is rounded on its own, so the check allows half a cent a row.
	const apps = aiCost.usageByApplication ?? [];
	const byApplication = apps
		.map((row) => ({ key: row.app, label: row.app, amount: cents(row.amount), estimated: cents(row.counted) }))
		.filter((row) => row.amount !== 0);
	const appSlack = Math.max(0.05, 0.005 * (apps.length + aiCost.usageByVendor.length));
	const near = (a: number, b: number) => Math.abs(a - b) <= appSlack;
	const appUsage = sum(aiCost.usageByVendor.map((row) => row.apps));
	const appCounted = sum(unbilled.map((row) => row.apps));
	// SHIELD: cost per end customer.
	const customers = aiCost.usageByCustomer ?? [];
	const byCustomer = customers
		.map((row) => ({
			key: row.other ? "other" : row.customer || "untagged",
			label: row.other ? "other" : row.customer || "untagged",
			amount: cents(row.amount),
			estimated: cents(row.counted),
		}))
		.filter((row) => row.amount !== 0);
	const customerSlack = Math.max(0.05, 0.005 * (customers.length + apps.length));
	const customersMatch =
		Math.abs(sum(customers.map((row) => row.amount)) - sum(apps.map((row) => row.amount))) <= customerSlack &&
		Math.abs(sum(customers.map((row) => row.counted)) - sum(apps.map((row) => row.counted))) <= customerSlack;

	return {
		window: { start: input.window.start.toISOString(), end: input.window.end.toISOString(), zone: input.zone },
		currency,
		otherCurrencies: currencies.filter((c) => c !== currency),
		total,
		previousTotal: input.previousTotal === null ? null : cents(input.previousTotal),
		estimated,
		billedShare: total > 0 ? Math.round((backed / total) * 1000) / 1000 : 0,
		parts,
		excluded: excluded.sort((a, b) => b.amount - a.amount),
		planValue: { covered: cents(totals.coveredValue), untracked: cents(totals.untrackedValue), seatCost: seatAmount },
		waste: { unassignedSeatCost: cents(totals.unassignedSeatCost), idleSeats: input.idle.seats, idleSeatMonthlyCost: cents(input.idle.monthlyCost) },
		byVendor,
		byDepartment,
		byPerson,
		byKey: (input.keys ?? [])
			.map((k) => ({ key: k.keyId, label: k.label || k.keyId, amount: cents(k.amount), estimated: 0 }))
			.filter((row) => row.amount !== 0)
			.sort((a, b) => b.amount - a.amount),
		byApplication,
		byCustomer,
		unattributed,
		freshness: {
			lastBillDay: input.lastBillDay,
			unpricedResponses: totals.unpricedResponses,
			unpricedModels: (report.unpriced ?? [])
				.filter((u) => u.affectsBill !== false)
				.map((u) => u.model)
				.slice(0, 20),
		},
		checks: {
			partsSumToTotal: close(partsTotal, total),
			vendorsSumToTotal: close(sum(byVendor.map((row) => row.amount)), total),
			peopleSumToTotal: close(attributed + unattributed, total),
			seatsMatchReport: close(sum(seats.map((l) => l.amount)), seatAmount),
			customersMatchApplications: customersMatch,
			applicationsMatchUsage: near(sum(apps.map((row) => row.amount)), appUsage) && near(sum(apps.map((row) => row.counted)), appCounted),
		},
	};
}

/** The ledger for a window, and the total of the window before it. */
export async function financeLedger(
	tenantId: string,
	window: Window,
	zone = "UTC",
	// SHIELD: the AI spend & risk report reads the window's spend report once and shares it.
	options: { report?: Promise<SpendReport> } = {}
): Promise<FinanceLedger> {
	const span = window.end.getTime() - window.start.getTime();
	const previousWindow = { start: new Date(window.start.getTime() - span), end: window.start };
	const [report, subscriptions, invoices, previous, keyBills] = await Promise.all([
		options.report ?? getSpendReport(window, tenantId, {}, zone),
		loadSubscriptions(tenantId),
		vendorSpend(tenantId, window).catch(() => null),
		getSpendSummary(previousWindow, tenantId, {}, zone)
			.then((summary) => readAiCost(tenantId, previousWindow, summary.totals))
			.then((cost) => cost.total)
			.catch(() => null),
		// SHIELD: chargeback — per-key bills, so cost centres can own keys. Best effort.
		import("@/lib/platform/spend/attribution")
			.then(({ attributeKeySpend }) => attributeKeySpend(tenantId, window))
			.then((a) => a.keys.map((k) => ({ keyId: k.keyId, label: [k.name || k.keyId, k.product].filter(Boolean).join(" · "), amount: k.amount })))
			.catch(() => []),
	]);
	const aiCost = await readAiCost(tenantId, window, report.totals);
	// SHIELD: the charges the report counted, line by line; a report without them (older shared reads) reads receipts here.
	const planLines = report.planCharges ? planChargeLines(report.planCharges) : null;
	const charges = planLines ? planLines.receipts : await chargeLines(tenantId, window);
	const idleSeats = (invoices?.seats || []).reduce((n, s) => n + (Number(s.idle) || 0), 0);
	const idleSeatCost = (invoices?.idleSeats || []).reduce((n, s) => n + (Number(s.monthlyCost) || 0), 0);
	// The latest day any bill has a line for: how current the billed parts are.
	const days = [...(invoices?.daily ?? []), ...(invoices?.api.daily ?? []), ...aiCost.cloudDaily].map((d) => d.day).filter(Boolean).sort();
	return composeLedger({
		window,
		zone,
		report,
		aiCost,
		previousTotal: previous,
		subscriptions,
		charges,
		reportedCharges: planLines?.reported,
		chargeExclusions: planLines?.excluded,
		idle: { seats: idleSeats, monthlyCost: idleSeatCost },
		lastBillDay: days[days.length - 1] ?? null,
		keys: keyBills,
	});
}
