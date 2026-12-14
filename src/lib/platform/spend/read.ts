import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { dataCollector } from "@/lib/platform/common";
import { consoleLog } from "@/utils/log";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { DIRECTORY_PEOPLE_TABLE, DIRECTORY_USER_MAP_TABLE } from "@/lib/platform/identity/table-details";
import { VENDOR_COSTS_TABLE, VENDOR_SEATS_TABLE } from "./table-details";
import { AI_SOURCES, USAGE_BILLED_SOURCES } from "./types";

// What the AI vendors billed over a window, and their seats, for the Costs
// page and a person's page.

export type VendorSpend = {
	connected: boolean;
	total: number;
	currency: string;
	byProduct: { source: string; product: string; amount: number; currency: string }[];
	byProject: { product: string; project: string; amount: number }[];
	byItem: { product: string; item: string; amount: number }[];
	daily: { day: string; amount: number }[];
	/**
	 * SHIELD: only what vendors billed for API use by the token (OpenAI,
	 * Anthropic, Azure OpenAI, Bedrock) — an actual, and never seats, which
	 * the subscriptions already count.
	 */
	api: { connected: boolean; total: number; bySource: { source: string; amount: number }[]; daily: { day: string; amount: number }[] };
	/** `unknown`: seats whose vendor does not report use. */
	seats: { product: string; assigned: number; active30: number; idle: number; unknown: number; monthlyCost: number }[];
	idleSeats: { product: string; user: string; displayName: string; lastActiveAt: string | null; monthlyCost: number }[];
};

async function read<T>(query: string, tenantId: string): Promise<T[]> {
	if (!query.includes(tenantPredicate(tenantId))) throw new Error("A spend query was about to run without its tenant filter.");
	const { data, err } = await dataCollector({ query }, "query", tenantId);
	if (err) {
		// A tenant without the tables yet reads as empty; anything else should be seen.
		if (!/UNKNOWN_TABLE|doesn't exist/i.test(String(err))) consoleLog(`Vendor spend query failed: ${String(err).slice(0, 300)}`);
		return [];
	}
	return (Array.isArray(data) ? data : []) as T[];
}

const day = (d: Date) => d.toISOString().slice(0, 10);

/** Vendors whose seat lists say nothing about use: their seats are neither used nor idle, just unknown. */
export const NO_ACTIVITY_SOURCES = ["chatgpt_enterprise"];
const reportsActivity = `source NOT IN (${NO_ACTIVITY_SOURCES.map((s) => `'${s}'`).join(", ")})`;
const n = (v: unknown) => Number(v) || 0;
const nullable = (v: unknown) => (v && v !== "\\N" ? String(v) : null);

export async function vendorSpend(tenantId: string, window: { start: Date; end: Date }): Promise<VendorSpend> {
	const t = tenantPredicate(tenantId);
	// Cloud connectors share the table; their rows have their own screen.
	const range = `${t} AND ${AI_SOURCES} AND day >= '${day(window.start)}' AND day <= '${day(window.end)}'`;
	const apiRange = `${t} AND ${USAGE_BILLED_SOURCES} AND day >= '${day(window.start)}' AND day <= '${day(window.end)}'`;
	const [apiBySource, apiDaily, apiConnectors] = await Promise.all([
		read<Record<string, unknown>>(
			`SELECT source, sum(amount) AS amount FROM ${VENDOR_COSTS_TABLE} FINAL WHERE ${apiRange} GROUP BY source ORDER BY amount DESC`,
			tenantId
		),
		read<Record<string, unknown>>(
			`SELECT toString(day) AS day, sum(amount) AS amount FROM ${VENDOR_COSTS_TABLE} FINAL WHERE ${apiRange} GROUP BY day ORDER BY day`,
			tenantId
		),
		// Connected even when the window holds no spend: $0 billed is a fact, not a gap.
		read<Record<string, unknown>>(`SELECT count() AS n FROM ${VENDOR_COSTS_TABLE} FINAL WHERE ${t} AND ${USAGE_BILLED_SOURCES}`, tenantId),
	]);
	const [byProduct, byProject, byItem, daily, seats, idle] = await Promise.all([
		read<Record<string, unknown>>(
			`SELECT source, product, currency, sum(amount) AS amount FROM ${VENDOR_COSTS_TABLE} FINAL WHERE ${range}
			GROUP BY source, product, currency ORDER BY amount DESC`,
			tenantId
		),
		read<Record<string, unknown>>(
			`SELECT product, project, sum(amount) AS amount FROM ${VENDOR_COSTS_TABLE} FINAL WHERE ${range} AND project != ''
			GROUP BY product, project ORDER BY amount DESC LIMIT 20`,
			tenantId
		),
		read<Record<string, unknown>>(
			`SELECT product, item, sum(amount) AS amount FROM ${VENDOR_COSTS_TABLE} FINAL WHERE ${range} AND item != '' AND item != 'seats'
			GROUP BY product, item ORDER BY amount DESC LIMIT 20`,
			tenantId
		),
		read<Record<string, unknown>>(
			`SELECT toString(day) AS day, sum(amount) AS amount FROM ${VENDOR_COSTS_TABLE} FINAL WHERE ${range} GROUP BY day ORDER BY day`,
			tenantId
		),
		read<Record<string, unknown>>(
			`SELECT product, count() AS assigned,
				countIf(last_active_at >= now() - INTERVAL 30 DAY) AS active30,
				countIf(${reportsActivity} AND (last_active_at IS NULL OR last_active_at < now() - INTERVAL 30 DAY)) AS idle,
				countIf(NOT ${reportsActivity}) AS unknown,
				sum(monthly_cost) AS monthly_cost
			FROM ${VENDOR_SEATS_TABLE} FINAL WHERE ${t} GROUP BY product ORDER BY assigned DESC`,
			tenantId
		),
		read<Record<string, unknown>>(
			`SELECT product, user, display_name, toString(last_active_at) AS last_active, monthly_cost
			FROM ${VENDOR_SEATS_TABLE} FINAL
			WHERE ${t} AND ${reportsActivity} AND (last_active_at IS NULL OR last_active_at < now() - INTERVAL 30 DAY)
			ORDER BY monthly_cost DESC, user LIMIT 200`,
			tenantId
		),
	]);
	const products = byProduct.map((r) => ({ source: String(r.source), product: String(r.product), amount: n(r.amount), currency: String(r.currency || "USD") }));
	return {
		connected: products.length > 0 || seats.length > 0,
		total: products.reduce((sum, p) => sum + p.amount, 0),
		currency: products[0]?.currency || "USD",
		byProduct: products,
		byProject: byProject.map((r) => ({ product: String(r.product), project: String(r.project), amount: n(r.amount) })),
		byItem: byItem.map((r) => ({ product: String(r.product), item: String(r.item), amount: n(r.amount) })),
		daily: daily.map((r) => ({ day: String(r.day), amount: n(r.amount) })),
		api: {
			connected: n(apiConnectors[0]?.n) > 0,
			total: apiBySource.reduce((sum, r) => sum + n(r.amount), 0),
			bySource: apiBySource.map((r) => ({ source: String(r.source), amount: n(r.amount) })),
			daily: apiDaily.map((r) => ({ day: String(r.day), amount: n(r.amount) })),
		},
		seats: seats.map((r) => ({ product: String(r.product), assigned: n(r.assigned), active30: n(r.active30), idle: n(r.idle), unknown: n(r.unknown), monthlyCost: n(r.monthly_cost) })),
		idleSeats: idle.map((r) => ({
			product: String(r.product),
			user: String(r.user),
			displayName: String(r.display_name || ""),
			lastActiveAt: nullable(r.last_active),
			monthlyCost: n(r.monthly_cost),
		})),
	};
}

export type PersonVendorSpend = {
	seats: { product: string; plan: string; monthlyCost: number; lastActiveAt: string | null; source: string; activityReported: boolean }[];
	billed: { product: string; item: string; amount: number; currency: string }[];
};

/**
 * One person's seats and per-person vendor billing. Vendors know people by
 * email or login; the directory ties those to the collector's user name.
 */
export async function vendorSpendForPerson(tenantId: string, userName: string, window: { start: Date; end: Date }): Promise<PersonVendorSpend> {
	const t = tenantPredicate(tenantId);
	const known = await read<{ upn: string; email: string }>(
		`SELECT m.upn AS upn, p.email AS email FROM ${DIRECTORY_USER_MAP_TABLE} AS m FINAL
		LEFT JOIN (SELECT connector_id, external_id, email FROM ${DIRECTORY_PEOPLE_TABLE} FINAL WHERE ${t}) AS p
			ON p.connector_id = m.connector_id AND p.external_id = m.external_id
		WHERE m.${t} AND m.user_name = '${esc(userName)}' LIMIT 1`,
		tenantId
	);
	const identities = Array.from(new Set([userName, known[0]?.upn, known[0]?.email].filter(Boolean).map((v) => String(v).toLowerCase())));
	const list = identities.map((v) => `'${esc(v)}'`).join(", ");
	// With a directory match, only exact identities count. Without one, the OS
	// account may match an email's local part — a guess, so only then.
	const match = known[0]?.upn
		? `lower(user) IN (${list})`
		: `(lower(user) IN (${list}) OR splitByChar('@', lower(user))[1] = '${esc(userName.toLowerCase())}')`;
	const [seats, billed] = await Promise.all([
		read<Record<string, unknown>>(
			`SELECT source, product, plan, monthly_cost, toString(last_active_at) AS last_active
			FROM ${VENDOR_SEATS_TABLE} FINAL WHERE ${t} AND ${match} ORDER BY product`,
			tenantId
		),
		read<Record<string, unknown>>(
			`SELECT product, item, currency, sum(amount) AS amount FROM ${VENDOR_COSTS_TABLE} FINAL
			WHERE ${t} AND day >= '${day(window.start)}' AND day <= '${day(window.end)}' AND user != '' AND ${match}
			GROUP BY product, item, currency ORDER BY amount DESC`,
			tenantId
		),
	]);
	return {
		seats: seats.map((r) => ({
			source: String(r.source),
			product: String(r.product),
			plan: String(r.plan || ""),
			monthlyCost: n(r.monthly_cost),
			lastActiveAt: nullable(r.last_active),
			activityReported: !NO_ACTIVITY_SOURCES.includes(String(r.source)),
		})),
		billed: billed.map((r) => ({ product: String(r.product), item: String(r.item), amount: n(r.amount), currency: String(r.currency || "USD") })),
	};
}
