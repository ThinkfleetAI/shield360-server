import { dataCollector, OTEL_TRACES_TABLE_NAME, type MetricParams } from "@/lib/platform/common";
import { getFilterWhereCondition } from "@/helpers/server/platform";
import { getTraceMappingKeyFullPath } from "@/helpers/server/trace";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { getSpendReport } from "@/lib/platform/collector/spend-report";
import { getCostByModel } from "@/lib/platform/llm/cost";
import { getOtterTotalCost } from "@/lib/platform/chat/cost";
import { getEvaluationAnalytics } from "@/lib/platform/evaluation/analytics";
import { getOpengroundTotalCost } from "@/lib/platform/openground/cost-analytics";
import { attributeKeySpend, spendByPerson } from "./attribution";
import { VENDOR_COSTS_TABLE } from "./table-details";
import { AI_SOURCES, NOT_PLAN_USAGE_SOURCES } from "./types";

// Actual against estimate.
//
// The vendors say what they billed. Shield360 says what the usage it saw
// would cost at list rates. The two are put on the same basis here and
// compared by vendor, by model, by day and by person, with a variance and
// the reasons a gap exists, so the figure a CFO repeats is the bill, and the
// estimate is what explains it.
//
// The basis is API usage. Seats are compared on their own line: a seat costs
// its money whether anyone types or not, so folding it into a per-token
// comparison would make every figure wrong in a way nobody could explain.
//
// Estimate = the collector's metered usage (coding agents billed to keys) +
// instrumented app traffic (SDK traces) + the platform's own model use (Rex,
// evaluations, Openground). Usage the collector saw on no plan and no key
// ("untracked") is left out of the estimate and reported as a reason instead:
// somebody is paying for it, but not through a bill Shield360 can see.

export type Side = {
	actual: number;
	estimate: number;
	/** actual minus estimate. */
	variance: number;
	/** variance over actual, or null when there was no bill. */
	variancePct: number | null;
};

export type Reconciliation = {
	/** Whether any spend connector has written costs. */
	connected: boolean;
	currency: string;
	window: { start: string; end: string };
	api: Side;
	seats: { actual: number; configured: number; variance: number };
	byVendor: Array<{ vendor: string; label: string } & Side>;
	byModel: Array<{ family: string; actualItems: string[]; estimateModels: string[] } & Side>;
	byDay: Array<{ day: string } & Side>;
	byPerson: Array<{ userName: string; keys: number } & Side>;
	estimateParts: { collectorCharged: number; sdkApps: number; platform: number };
	reasons: {
		/** Billed against keys no reporting machine has been seen using. */
		unseenKeySpend: number;
		unseenKeys: number;
		/** Billed against no key at all (console use, shared workspaces). */
		unkeyedSpend: number;
		/** Responses the collector priced at zero because the model has no price. */
		unpricedResponses: number;
		/** Usage the collector saw on no plan and no key, at list rates. */
		untrackedValue: number;
		/** Keys seen on machines that no connected account lists. */
		unknownKeys: number;
	};
};

export const VENDOR_LABELS: Record<string, string> = {
	openai: "OpenAI",
	anthropic: "Anthropic",
	google: "Google",
	azure: "Azure OpenAI",
	aws: "Amazon Bedrock",
	cursor: "Cursor usage",
	other: "Other",
};

/** The vendor a connector's rows belong to, from its source type or product. */
export function vendorOfSource(source: string, product = ""): string {
	const s = source.toLowerCase();
	const p = product.toLowerCase();
	if (s.startsWith("openai") || p.startsWith("openai")) return "openai";
	if (s.startsWith("anthropic") || p.startsWith("anthropic")) return "anthropic";
	if (s.startsWith("azure") || p.startsWith("azure")) return "azure";
	if (s.startsWith("aws") || p.includes("bedrock")) return "aws";
	if (s === "cursor" || p.startsWith("cursor")) return "cursor";
	if (s.includes("google") || p.includes("gemini") || p.includes("vertex")) return "google";
	return "other";
}

/**
 * A model name, as a bill or a trace spells it, reduced to the family both
 * sides agree on: lower case, the line-item suffix dropped ("gpt-5, input"),
 * token-type words dropped ("Claude Sonnet 4 input tokens"), dates and
 * snapshot suffixes dropped ("gpt-4o-2024-08-06", "claude-3-5-sonnet-20241022").
 */
export function modelFamily(name: string): string {
	let s = String(name || "")
		.toLowerCase()
		.split(",")[0]
		.trim();
	s = s.replace(/\b(input|output|cached|cache|read|write|tokens?|batch|priority|flex|standard|usage|text|image|audio|requests?)\b/g, " ");
	s = s.replace(/[\s_]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
	// Bedrock ids carry a region and vendor prefix and a version suffix:
	// us.anthropic.claude-sonnet-4-20250514-v1:0 → claude-sonnet-4
	s = s.replace(/^(?:[a-z]{2}\.)?(?:anthropic|amazon|meta|mistral|cohere|ai21)\./, "");
	s = s.replace(/-v\d+(:\d+)?$/g, "");
	s = s.replace(/-(latest|preview|snapshot)$/g, "");
	s = s.replace(/-(\d{4}-\d{2}-\d{2}|\d{8}|\d{6})$/g, "");
	return s;
}

/** The vendor a model family is sold by, so an estimate can be laid beside the right bill. */
export function vendorOfModel(family: string): string {
	const f = family.toLowerCase();
	if (/^(gpt|o[1-9]|chatgpt|davinci|babbage|curie|ada|whisper|tts|dall-e|omni|codex|text-embedding)/.test(f)) return "openai";
	if (f.startsWith("claude")) return "anthropic";
	if (f.startsWith("gemini") || f.startsWith("imagen") || f.startsWith("veo")) return "google";
	if (/^(llama|titan|nova|mistral|mixtral|command|jamba|deepseek)/.test(f)) return "aws";
	return "other";
}

function side(actual: number, estimate: number): Side {
	const a = round(actual);
	const e = round(estimate);
	const variance = round(a - e);
	return { actual: a, estimate: e, variance, variancePct: a > 0 ? round(variance / a, 4) : null };
}

const round = (value: number, places = 2) => {
	const f = 10 ** places;
	return Math.round((Number(value) || 0) * f) / f;
};

const day = (d: Date) => d.toISOString().slice(0, 10);

async function read<T>(query: string, tenantId: string): Promise<T[]> {
	if (!query.includes(tenantPredicate(tenantId))) throw new Error("A reconciliation query was about to run without its tenant filter.");
	const { data, err } = await dataCollector({ query }, "query", tenantId);
	if (err) return [];
	return (Array.isArray(data) ? data : []) as T[];
}

function firstNumber(result: unknown, field: string): number {
	const rows = (result as { data?: unknown })?.data;
	const row = Array.isArray(rows) && rows[0] && typeof rows[0] === "object" ? (rows[0] as Record<string, unknown>) : {};
	return Number(row[field]) || 0;
}

/** SDK app spend by day, from traces, the same way the LLM cost helpers read it. */
async function sdkCostByDay(params: MetricParams): Promise<Map<string, number>> {
	const keyPathCost = `SpanAttributes['${getTraceMappingKeyFullPath("cost")}']`;
	const query = `
		SELECT formatDateTime(toDate(Timestamp), '%Y-%m-%d') AS day, SUM(toFloat64OrZero(${keyPathCost})) AS cost
		FROM ${OTEL_TRACES_TABLE_NAME}
		WHERE ${getFilterWhereCondition({ ...params, notEmpty: [{ key: keyPathCost }], operationType: "llm" } as MetricParams, true)}
		GROUP BY day ORDER BY day`;
	const { data } = await dataCollector({ query });
	const out = new Map<string, number>();
	for (const row of (Array.isArray(data) ? data : []) as { day: string; cost: unknown }[]) out.set(row.day, Number(row.cost) || 0);
	return out;
}

/**
 * `options.report`: the window's spend report when the caller has it already
 * (the executive summary reads it too); otherwise it is read here.
 */
export async function reconcileSpend(
	tenantId: string,
	window: { start: Date; end: Date },
	params: MetricParams,
	options: { report?: Promise<Awaited<ReturnType<typeof getSpendReport>>> } = {}
): Promise<Reconciliation> {
	const t = tenantPredicate(tenantId);
	// AI vendors only: cloud connectors share the table and have their own screen.
	const range = `${t} AND ${AI_SOURCES} AND day >= '${day(window.start)}' AND day <= '${day(window.end)}'`;
	// SHIELD: plan-usage bills (Claude Enterprise) are left out: the estimate never prices plan usage (types.ts).
	const api = `${range} AND item != 'seats' AND ${NOT_PLAN_USAGE_SOURCES}`;

	const [actualByVendor, actualByItem, actualByDay, actualSeats, report, sdkByModel, sdkByDay, otter, evaluations, openground, keys] = await Promise.all([
		read<{ source: string; product: string; currency: string; amount: unknown }>(
			`SELECT source, product, any(currency) AS currency, sum(amount) AS amount FROM ${VENDOR_COSTS_TABLE} FINAL WHERE ${api} GROUP BY source, product`,
			tenantId
		),
		read<{ source: string; product: string; item: string; amount: unknown }>(
			`SELECT source, product, item, sum(amount) AS amount FROM ${VENDOR_COSTS_TABLE} FINAL WHERE ${api} GROUP BY source, product, item`,
			tenantId
		),
		read<{ day: string; amount: unknown }>(`SELECT toString(day) AS day, sum(amount) AS amount FROM ${VENDOR_COSTS_TABLE} FINAL WHERE ${api} GROUP BY day ORDER BY day`, tenantId),
		read<{ amount: unknown }>(`SELECT sum(amount) AS amount FROM ${VENDOR_COSTS_TABLE} FINAL WHERE ${range} AND item = 'seats'`, tenantId),
		options.report ?? getSpendReport(window, tenantId),
		getCostByModel(params).catch(() => ({ data: [] })),
		sdkCostByDay(params).catch(() => new Map<string, number>()),
		getOtterTotalCost(params).catch(() => ({ data: [] })),
		getEvaluationAnalytics(params).catch(() => ({ data: [] })),
		getOpengroundTotalCost(params).catch(() => ({ data: [] })),
		attributeKeySpend(tenantId, window).catch(() => null),
	]);

	// ---- estimate, on the API basis
	const collectorCharged = report.totals.chargedCost;
	const sdkModels = ((sdkByModel as { data?: unknown }).data as { model: string; cost: unknown }[] | undefined) || [];
	const sdkApps = sdkModels.reduce((sum, row) => sum + (Number(row.cost) || 0), 0);
	const platform = firstNumber(otter, "total_cost") + firstNumber(evaluations, "total_cost") + firstNumber(openground, "total_cost");
	const estimateTotal = collectorCharged + sdkApps + platform;

	// ---- by vendor
	const vendors = new Map<string, { actual: number; estimate: number }>();
	const vendorEntry = (key: string) => {
		const entry = vendors.get(key) || { actual: 0, estimate: 0 };
		vendors.set(key, entry);
		return entry;
	};
	let actualTotal = 0;
	let currency = "USD";
	for (const row of actualByVendor) {
		const amount = Number(row.amount) || 0;
		actualTotal += amount;
		if (row.currency) currency = row.currency;
		vendorEntry(vendorOfSource(row.source, row.product)).actual += amount;
	}
	// The estimate's vendor is the model's. Azure OpenAI and Bedrock bills are
	// laid beside the OpenAI- and AWS-family estimates; a Claude model billed
	// through Bedrock cannot be told from Anthropic's own by name.
	const estimateByFamily = new Map<string, { estimate: number; models: Set<string> }>();
	const familyEntry = (family: string) => {
		const entry = estimateByFamily.get(family) || { estimate: 0, models: new Set<string>() };
		estimateByFamily.set(family, entry);
		return entry;
	};
	for (const row of report.byModel.rows) {
		const family = modelFamily(row.key);
		const entry = familyEntry(family);
		entry.estimate += row.chargedCost;
		entry.models.add(row.key);
	}
	for (const row of sdkModels) {
		const family = modelFamily(row.model);
		const entry = familyEntry(family);
		entry.estimate += Number(row.cost) || 0;
		entry.models.add(row.model);
	}
	for (const [family, entry] of Array.from(estimateByFamily.entries())) vendorEntry(vendorOfModel(family)).estimate += entry.estimate;
	// Platform use has no model breakdown here; it goes on the vendor line
	// that its model use belongs to only in the total.
	const byVendor = Array.from(vendors.entries())
		.map(([vendor, v]) => ({ vendor, label: VENDOR_LABELS[vendor] || vendor, ...side(v.actual, v.estimate) }))
		.sort((a, b) => b.actual - a.actual);

	// ---- by model family
	const actualByFamily = new Map<string, { actual: number; items: Set<string> }>();
	for (const row of actualByItem) {
		if (!row.item) continue;
		const family = modelFamily(row.item);
		const entry = actualByFamily.get(family) || { actual: 0, items: new Set<string>() };
		entry.actual += Number(row.amount) || 0;
		entry.items.add(row.item);
		actualByFamily.set(family, entry);
	}
	const families = new Set([...Array.from(actualByFamily.keys()), ...Array.from(estimateByFamily.keys())]);
	const byModel = Array.from(families)
		.map((family) => ({
			family,
			actualItems: Array.from(actualByFamily.get(family)?.items || []).slice(0, 8),
			estimateModels: Array.from(estimateByFamily.get(family)?.models || []).slice(0, 8),
			...side(actualByFamily.get(family)?.actual || 0, estimateByFamily.get(family)?.estimate || 0),
		}))
		.sort((a, b) => b.actual + b.estimate - (a.actual + a.estimate));

	// ---- by day
	const estimateByDay = new Map<string, number>();
	for (const bucket of report.overTime) {
		const key = bucket.bucket.slice(0, 10);
		estimateByDay.set(key, (estimateByDay.get(key) || 0) + bucket.chargedCost);
	}
	for (const [key, cost] of Array.from(sdkByDay.entries())) estimateByDay.set(key, (estimateByDay.get(key) || 0) + cost);
	const days = new Set([...actualByDay.map((row) => row.day), ...Array.from(estimateByDay.keys())]);
	const actualDay = new Map(actualByDay.map((row) => [row.day, Number(row.amount) || 0]));
	const byDay = Array.from(days)
		.sort()
		.map((d) => ({ day: d, ...side(actualDay.get(d) || 0, estimateByDay.get(d) || 0) }));

	// ---- by person
	const actualPeople = keys ? spendByPerson(keys) : [];
	const estimatePeople = new Map(report.byPerson.rows.map((row) => [row.key.toLowerCase(), row.chargedCost]));
	const people = new Map<string, { actual: number; estimate: number; keys: number }>();
	for (const person of actualPeople) {
		people.set(person.userName.toLowerCase(), { actual: person.amount, estimate: 0, keys: person.keys });
	}
	for (const [name, estimate] of Array.from(estimatePeople.entries())) {
		if (estimate <= 0) continue;
		const entry = people.get(name) || { actual: 0, estimate: 0, keys: 0 };
		entry.estimate += estimate;
		people.set(name, entry);
	}
	const byPerson = Array.from(people.entries())
		.map(([userName, v]) => ({ userName, keys: v.keys, ...side(v.actual, v.estimate) }))
		.sort((a, b) => b.actual + b.estimate - (a.actual + a.estimate))
		.slice(0, 100);

	const unseen = (keys?.keys || []).filter((k) => k.attribution !== "observed");
	return {
		connected: actualByVendor.length > 0,
		currency,
		window: { start: window.start.toISOString(), end: window.end.toISOString() },
		api: side(actualTotal, estimateTotal),
		seats: {
			actual: round(Number(actualSeats[0]?.amount) || 0),
			configured: round(report.totals.seatCost),
			variance: round((Number(actualSeats[0]?.amount) || 0) - report.totals.seatCost),
		},
		byVendor,
		byModel,
		byDay,
		byPerson,
		estimateParts: { collectorCharged: round(collectorCharged), sdkApps: round(sdkApps), platform: round(platform) },
		reasons: {
			unseenKeySpend: round(unseen.reduce((sum, k) => sum + k.amount, 0)),
			unseenKeys: unseen.length,
			unkeyedSpend: round(keys?.unkeyed || 0),
			unpricedResponses: report.totals.unpricedResponses,
			untrackedValue: round(report.totals.untrackedValue),
			unknownKeys: keys?.unknownKeys.length || 0,
		},
	};
}
