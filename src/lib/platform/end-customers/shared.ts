// SHIELD: cost per end customer — types and pure helpers the Costs →
// Customers tab, its routes, the margin alert and the Base316 usage push
// share. Nothing here reaches a database, the network or a secret, so it is
// safe in the browser.
//
// A "customer" is the tenant id a builder's app tagged its AI calls with
// (shield360.customer.tenant_id), as stored: as given, or a keyed hash (th_…)
// when the organisation hashes tenant ids. Its cost is the priced usage of
// those calls (tokens × the model's price): an estimate, the same rows the
// Apps tab and the total AI cost are made from.

/** The longest customer id accepted, as the SDKs and ingest cap it. */
export const MAX_CUSTOMER_ID = 256;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** A customer id as a route may accept it: trimmed, 1–256 characters, no control characters. */
export function customerKeyOf(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	if (!trimmed || trimmed.length > MAX_CUSTOMER_ID || CONTROL.test(trimmed)) return null;
	return trimmed;
}

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** A month as YYYY-MM, or null. */
export function monthOf(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	const match = MONTH.exec(trimmed);
	if (!match) return null;
	const year = Number(match[1]);
	return year >= 2000 && year <= 2100 ? trimmed : null;
}

/** The YYYY-MM a date falls in, in UTC. */
export const monthKey = (date: Date) => date.toISOString().slice(0, 7);

const CURRENCY = /^[A-Z]{3}$/;
export function currencyOf(value: unknown): string | null {
	if (value === undefined || value === null || value === "") return "USD";
	if (typeof value !== "string") return null;
	const upper = value.trim().toUpperCase();
	return CURRENCY.test(upper) ? upper : null;
}

/** An amount of revenue: a finite number from 0 to a billion. */
export function amountOf(value: unknown): number | null {
	const n = typeof value === "string" && value.trim() ? Number(value.trim().replace(/[,$]/g, "")) : value;
	return typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1e9 ? Math.round(n * 100) / 100 : null;
}

export type RevenueSource = "manual" | "csv" | "base316";
export type RevenueRow = { customerId: string; month: string; amount: number; currency: string; source: RevenueSource | string };

/** The months a window touches, as YYYY-MM, each with the share of it the window covers. */
export function monthShares(window: { start: Date; end: Date }): { month: string; share: number }[] {
	const out: { month: string; share: number }[] = [];
	let cursor = Date.UTC(window.start.getUTCFullYear(), window.start.getUTCMonth(), 1);
	const end = window.end.getTime();
	for (let guard = 0; cursor < end && guard < 240; guard++) {
		const d = new Date(cursor);
		const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
		const overlap = Math.min(next, end) - Math.max(cursor, window.start.getTime());
		if (overlap > 0) out.push({ month: monthKey(d), share: overlap / (next - cursor) });
		cursor = next;
	}
	return out;
}

/**
 * Each customer's revenue in the window: each month's revenue weighted by
 * the share of the month the window covers (a 7-day window in a 30-day month
 * counts 7/30 of that month). Revenue in another currency than USD is kept
 * apart: costs are in USD and are never converted.
 */
export function revenueInWindow(rows: RevenueRow[], window: { start: Date; end: Date }): Map<string, { amount: number; currency: string; sources: string[] }> {
	const shares = new Map(monthShares(window).map((m) => [m.month, m.share]));
	const out = new Map<string, { amount: number; currency: string; sources: string[] }>();
	for (const row of rows) {
		const share = shares.get(row.month);
		if (!share) continue;
		const entry = out.get(row.customerId) ?? { amount: 0, currency: row.currency, sources: [] };
		if (entry.currency !== row.currency) entry.currency = "MIXED";
		entry.amount += row.amount * share;
		if (!entry.sources.includes(row.source)) entry.sources.push(row.source);
		out.set(row.customerId, entry);
	}
	for (const entry of Array.from(out.values())) entry.amount = Math.round(entry.amount * 100) / 100;
	return out;
}

/** Gross margin and the cost's share of revenue; null without revenue to set them against. */
export function marginOf(cost: number, revenue: number | null): { margin: number | null; costShare: number | null } {
	if (revenue === null || !(revenue > 0)) return { margin: null, costShare: null };
	return { margin: Math.round(((revenue - cost) / revenue) * 10_000) / 10_000, costShare: Math.round((cost / revenue) * 10_000) / 10_000 };
}

export type CustomerApp = { app: string; amount: number; calls: number };

export type CustomerCostRow = {
	/** The tenant id as stored; "" is the untagged calls. */
	customer: string;
	/** The customer's name from a billing connector, when one matched. */
	name: string | null;
	amount: number;
	counted: number;
	inBill: number;
	previous: number;
	change: number | null;
	calls: number;
	tokens: number;
	topModel: string | null;
	daily: number[];
	apps: CustomerApp[];
	/** Revenue in the window (USD), or null when none is recorded. */
	revenue: number | null;
	/** Where the revenue came from. */
	revenueSources: string[];
	/** Revenue recorded in another currency: shown, never set against USD cost. */
	revenueCurrency: string | null;
	margin: number | null;
	costShare: number | null;
	/** AI cost is more than the threshold share of revenue. */
	flagged: boolean;
};

export type CustomerCostReport = {
	window: { start: string; end: string };
	previousWindow: { start: string; end: string };
	currency: "USD";
	basis: "estimate";
	days: string[];
	customers: CustomerCostRow[];
	/** Customers past the row cap, still in the totals. */
	omitted: number;
	untagged: CustomerCostRow | null;
	totals: {
		amount: number;
		counted: number;
		inBill: number;
		calls: number;
		tokens: number;
		tagged: number;
		untagged: number;
		revenue: number;
		customers: number;
		flagged: number;
	};
	threshold: number;
	hashTenantIds: boolean;
	billedVendors: string[];
	checks: {
		/** Every app's customer rows (untagged included) add up to the app's usage. */
		customersMatchApps: boolean;
		differences: { app: string; apps: number; customers: number }[];
	};
};

export type CustomerDetail = {
	customer: string;
	name: string | null;
	byApp: { app: string; amount: number; calls: number; tokens: number; models: { model: string; provider: string; amount: number; calls: number; tokens: number }[] }[];
	totals: { amount: number; calls: number; tokens: number };
};

const csvCell = (value: unknown) => {
	const text = value === null || value === undefined ? "" : String(value);
	// A leading =, +, - or @ would be run as a formula by a spreadsheet.
	const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
	return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** The table as CSV, with the basis of each figure in the header. */
export function customersCsv(report: CustomerCostReport, untaggedLabel: string): string {
	const header = ["customer", "name", "ai_cost_usd_estimate", "counted_usd", "in_connected_bill_usd", "previous_usd", "calls", "tokens", "top_model", "revenue_usd", "revenue_source", "gross_margin", "ai_cost_share_of_revenue", "flagged"];
	const rows = [...report.customers, ...(report.untagged ? [report.untagged] : [])].map((row) =>
		[
			row.customer || untaggedLabel,
			row.name ?? "",
			row.amount,
			row.counted,
			row.inBill,
			row.previous,
			row.calls,
			row.tokens,
			row.topModel ?? "",
			row.revenue ?? "",
			row.revenueSources.join("+"),
			row.margin ?? "",
			row.costShare ?? "",
			row.flagged ? "yes" : "",
		]
			.map(csvCell)
			.join(",")
	);
	return [header.join(","), ...rows].join("\n") + "\n";
}

export type CsvRevenueParse = { ok: true; rows: { customerId: string; month: string; amount: number; currency: string }[] } | { ok: false; line: number; problem: "header" | "customer" | "month" | "amount" | "currency" | "size" };

/** Most rows one import may hold. */
export const MAX_IMPORT_ROWS = 5000;

function splitCsvLine(line: string): string[] {
	const out: string[] = [];
	let cell = "";
	let quoted = false;
	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (quoted) {
			if (ch === '"' && line[i + 1] === '"') {
				cell += '"';
				i++;
			} else if (ch === '"') quoted = false;
			else cell += ch;
		} else if (ch === '"') quoted = true;
		else if (ch === ",") {
			out.push(cell);
			cell = "";
		} else cell += ch;
	}
	out.push(cell);
	return out.map((c) => c.trim());
}

/**
 * Revenue rows from CSV: a header naming `customer`, `month` (YYYY-MM) and
 * `amount`, and optionally `currency` (USD when absent). Any bad row refuses
 * the whole import and names its line.
 */
export function parseRevenueCsv(text: string): CsvRevenueParse {
	const lines = text.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim() !== "");
	if (!lines.length) return { ok: false, line: 1, problem: "header" };
	if (lines.length - 1 > MAX_IMPORT_ROWS) return { ok: false, line: MAX_IMPORT_ROWS + 2, problem: "size" };
	const header = splitCsvLine(lines[0]).map((h) => h.toLowerCase());
	const col = (name: string) => header.indexOf(name);
	const [ci, mi, ai, cur] = [col("customer"), col("month"), col("amount"), col("currency")];
	if (ci < 0 || mi < 0 || ai < 0) return { ok: false, line: 1, problem: "header" };
	const rows: { customerId: string; month: string; amount: number; currency: string }[] = [];
	for (let i = 1; i < lines.length; i++) {
		const cells = splitCsvLine(lines[i]);
		const customerId = customerKeyOf(cells[ci]);
		if (!customerId) return { ok: false, line: i + 1, problem: "customer" };
		const month = monthOf(cells[mi]);
		if (!month) return { ok: false, line: i + 1, problem: "month" };
		const amount = amountOf(cells[ai]);
		if (amount === null) return { ok: false, line: i + 1, problem: "amount" };
		const currency = currencyOf(cur >= 0 ? cells[cur] : "");
		if (!currency) return { ok: false, line: i + 1, problem: "currency" };
		rows.push({ customerId, month, amount, currency });
	}
	return { ok: true, rows };
}

/** The units a usage push can report in. */
export const PUSH_UNITS = ["tokens", "calls", "cost"] as const;
export type PushUnit = (typeof PUSH_UNITS)[number];
export const isPushUnit = (value: unknown): value is PushUnit => typeof value === "string" && (PUSH_UNITS as readonly string[]).includes(value);

/** The quantity one customer's usage is pushed as, in a unit. Cost is USD, to six decimals. */
export function quantityIn(unit: PushUnit, usage: { amount: number; calls: number; tokens: number }): number {
	if (unit === "calls") return usage.calls;
	if (unit === "tokens") return usage.tokens;
	return Math.round(usage.amount * 1e6) / 1e6;
}

export type UsagePushPreview = {
	connectorId: string;
	meterEvent: string;
	valueProperty: string;
	unit: PushUnit;
	window: { start: string; end: string };
	rows: { customer: string; externalRef: string | null; name: string | null; quantity: number; matched: boolean }[];
	matched: number;
	unmatched: number;
};

export type UsagePushLogRow = {
	id: string;
	customerId: string;
	externalRef: string | null;
	periodStart: string;
	periodEnd: string;
	unit: string;
	quantity: number;
	status: string;
	error: string | null;
	createdAt: string;
};
