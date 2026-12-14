import type { CopilotSeatActivity } from "@/lib/platform/copilot/github";
// What an AI spend connector returns, whatever the vendor.

export type CostRow = {
	/** YYYY-MM-DD, UTC. */
	day: string;
	/** "OpenAI API", "Copilot Business seats", "Azure OpenAI" … */
	product: string;
	/** Project, workspace, resource or account the cost belongs to. */
	project: string;
	/** Model, meter or line item. */
	item: string;
	/** The person, when the vendor bills per person. */
	user: string;
	/** The vendor's id for the API key this cost belongs to, when it says. */
	keyId: string;
	amount: number;
	currency: string;
	quantity: number;
	unit: string;
};

export type SeatRow = {
	product: string;
	/** Email or login as the vendor has it. */
	user: string;
	displayName: string;
	plan: string;
	monthlyCost: number;
	currency: string;
	assignedAt: string | null;
	lastActiveAt: string | null;
};

/**
 * An API key as the vendor lists it. The hint is the vendor's own redacted
 * form (`sk-ant-api03-R2D...igAA`, `sk-abc...def`). It is held only between
 * the vendor's response and the write, which keeps keyed hashes of it
 * (key-hints.ts) and never the hint itself.
 */
export type KeyRow = {
	product: string;
	/** The id the vendor's usage and cost reports use. */
	keyId: string;
	name: string;
	hint: string;
	/** Who owns it, when the vendor says. */
	ownerEmail: string;
	ownerName: string;
	/** Project or workspace it belongs to. */
	project: string;
	status: string;
	createdAt: string | null;
	lastUsedAt: string | null;
};

/** SHIELD: what a spend limit is on, whatever the vendor calls it. */
export const LIMIT_SCOPE_TYPES = ["user", "api_key", "team", "project", "account", "organisation"] as const;
export type LimitScopeType = (typeof LIMIT_SCOPE_TYPES)[number];

/**
 * SHIELD: a spend limit an administrator set in the vendor's console, as the
 * vendor reports it now. Amounts are in major units (dollars, not cents).
 */
export type LimitRow = {
	scopeType: LimitScopeType;
	/** The vendor's stable id for what the limit is on. */
	scopeId: string;
	/** The person's email, or the key's, team's or account's name. */
	subject: string;
	subjectName: string;
	/** null: no limit. 0: nothing beyond what the plan includes. */
	amount: number | null;
	currency: string;
	/** monthly | daily | weekly | quarterly | yearly | total */
	period: string;
	/** Where the vendor says the limit comes from (user, seat_tier, group, organization, key, budget…). */
	origin: string;
	originDetail: string;
	/** What the vendor counts against the limit this period; null when it does not say. */
	spent: number | null;
	resetsAt: string | null;
};

export type SpendResult = {
	costs: CostRow[];
	seats: SeatRow[];
	keys?: KeyRow[];
	/**
	 * SHIELD: spend limits set in the vendor, when the connector reads them.
	 * Absent: the connector does not read limits, and the stored ones are left
	 * alone. limitsError: reading them failed this time; nothing is removed.
	 */
	limits?: LimitRow[];
	limitsError?: string;
	/**
	 * SHIELD: the connector read no costs this time — it is set up for limits
	 * only (`costsSkipped`), or reading them failed (`costsError`). Either way
	 * the costs already stored are left as they are.
	 */
	costsSkipped?: boolean;
	costsError?: string;
	/** SHIELD: GitHub Copilot only — each seat's activity, kept by the Copilot usage tables. */
	copilotSeats?: CopilotSeatActivity[];
	/** SHIELD: Microsoft 365 Copilot — its activity and interactions, written beside the seats (m365-copilot/write.ts). */
	m365?: import("@/lib/platform/m365-copilot/source").M365Result;
};

export type SpendWindow = { start: Date; end: Date };

export class SpendSourceError extends Error {}

export const dayOf = (date: Date) => date.toISOString().slice(0, 10);

export const cost = (row: Partial<CostRow> & Pick<CostRow, "day" | "product" | "amount">): CostRow => ({
	project: "",
	item: "",
	user: "",
	keyId: "",
	currency: "USD",
	quantity: 0,
	unit: "",
	...row,
});

/**
 * One row per day, product, project, item, person, key and currency, with the
 * amounts summed.
 *
 * The costs table keeps one row for each of those keys, so rows that share one
 * must be added together before they are written, or all but the last are
 * lost. Vendors do send them: Anthropic's cost report has a line each for
 * input, output, cache reads and cache writes of the same model on the same
 * day, and each of those is then divided between the keys that used it.
 */
export function mergeCostRows(rows: CostRow[]): CostRow[] {
	const merged = new Map<string, CostRow>();
	for (const row of rows) {
		const key = JSON.stringify([row.day, row.product, row.project, row.item, row.user, row.keyId, row.currency]);
		const seen = merged.get(key);
		if (!seen) {
			merged.set(key, { ...row });
			continue;
		}
		seen.amount = Math.round((seen.amount + row.amount) * 1e6) / 1e6;
		seen.quantity = (seen.quantity || 0) + (row.quantity || 0);
		// Quantities of different units cannot be added into one.
		if (seen.unit !== row.unit) {
			seen.unit = "";
			seen.quantity = 0;
		}
	}
	return Array.from(merged.values());
}

/** Every UTC day from start up to (not including) end. */
export function daysIn({ start, end }: SpendWindow): string[] {
	const days: string[] = [];
	const d = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate()));
	while (d < end) {
		days.push(dayOf(d));
		d.setUTCDate(d.getUTCDate() + 1);
	}
	return days;
}

const daysInMonth = (day: string) => {
	const [y, m] = day.split("-").map(Number);
	return new Date(Date.UTC(y, m, 0)).getUTCDate();
};

/**
 * Seat costs as daily rows: each seat's monthly price spread over the days of
 * its month, from the day it was assigned. Labelled as seats × price — the
 * vendor's invoice is the authority on the exact amount.
 */
export function seatCostRows(seats: SeatRow[], window: SpendWindow): CostRow[] {
	const rows: CostRow[] = [];
	for (const day of daysIn(window)) {
		const byProduct = new Map<string, { amount: number; count: number; currency: string }>();
		for (const seat of seats) {
			if (!seat.monthlyCost) continue;
			if (seat.assignedAt && seat.assignedAt.slice(0, 10) > day) continue;
			const entry = byProduct.get(seat.product) ?? { amount: 0, count: 0, currency: seat.currency };
			entry.amount += seat.monthlyCost / daysInMonth(day);
			entry.count += 1;
			byProduct.set(seat.product, entry);
		}
		for (const [product, entry] of Array.from(byProduct.entries())) {
			rows.push(cost({ day, product, item: "seats", amount: entry.amount, currency: entry.currency, quantity: entry.count, unit: "seats" }));
		}
	}
	return rows;
}

/**
 * Connector types that bill for a cloud as a whole rather than for AI. Their
 * rows share the costs table but are kept out of every AI figure: the
 * reconciliation, the "Billed by vendors" section and key attribution.
 */
export const CLOUD_SPEND_TYPES = ["aws_costs", "azure_costs", "gcp_costs"] as const;

const cloudList = CLOUD_SPEND_TYPES.map((t) => `'${t}'`).join(", ");

/** SQL predicate keeping only AI vendors' rows. */
export const AI_SOURCES = `source NOT IN (${cloudList})`;

/**
 * SHIELD: vendors that bill for API use by the token. Their rows are money a
 * vendor charged for usage. Seat vendors (Copilot, Cursor, ChatGPT
 * Enterprise) bill per seat, which the subscriptions already count, and the
 * clouds bill for everything; neither belongs in "API billed".
 */
//
// SHIELD: Claude Enterprise (claude_enterprise) is here too: what the
// Analytics API's user cost report gives is usage the organisation is charged
// for (usage-based plans, or usage credits on seat-based ones) — an actual,
// not an estimate. It is a separate bill from anthropic_costs: a Claude
// Console organisation and a Claude Enterprise organisation are different
// organisations with different keys, and neither report includes the other's
// usage, so adding both counts nothing twice. Seats on a seat-based
// Enterprise plan are not in it (the report covers usage credits only), so it
// does not overlap the subscriptions either.
export const USAGE_BILLED_TYPES = ["openai_costs", "anthropic_costs", "claude_enterprise", "azure_openai", "aws_bedrock"] as const;
export const USAGE_BILLED_SOURCES = `source IN (${USAGE_BILLED_TYPES.map((t) => `'${t}'`).join(", ")})`;

/**
 * SHIELD: whose usage each per-token bill covers. Usage on a vendor with no
 * connected bill is priced by Shield360 and counted as an estimate; usage on a
 * vendor whose bill is connected is already in that bill. Azure OpenAI and
 * Bedrock bill model use routed through those clouds, which nothing the
 * collector or an SDK reports can tell apart, so they cover no usage here.
 *
 * Claude Enterprise covers no usage either. Its bill is for claude.ai use
 * (chat, Cowork, Claude Code signed in to the Enterprise organisation), which
 * the collector sees as plan usage — reported as "covered" or "untracked" plan
 * value, never in the metered estimate. Metered Anthropic usage the collector
 * and SDKs see is made with Console API keys, which the Enterprise bill does
 * not include; marking "anthropic" covered by it would drop that estimate with
 * nothing billing it in its place.
 */
export const BILL_COVERS_VENDOR: Record<string, string | null> = {
	openai_costs: "openai",
	anthropic_costs: "anthropic",
	claude_enterprise: null,
	azure_openai: null,
	aws_bedrock: null,
};

/**
 * SHIELD: usage bills for a vendor's own seat product (claude.ai), not for API
 * keys. They count in the API-billed total, but are kept out of the
 * reconciliation and key attribution: Shield360's estimate never prices plan
 * usage, so laying this bill beside it would show a variance that is not one,
 * and its rows belong to members, not to keys.
 */
export const PLAN_USAGE_BILLED_TYPES = ["claude_enterprise"] as const;
export const NOT_PLAN_USAGE_SOURCES = `source NOT IN (${PLAN_USAGE_BILLED_TYPES.map((t) => `'${t}'`).join(", ")})`;

/** The vendor that bills a model or provider name, as BILL_COVERS_VENDOR names them. */
export function billingVendorOf(name: string): string {
	const v = (name || "").toLowerCase();
	if (/claude|anthropic/.test(v)) return "anthropic";
	if (/\bgpt|openai|chatgpt|codex|\bo[1-9]\b|o[1-9]-|davinci|text-embedding|whisper|dall-e|tts-1/.test(v)) return "openai";
	if (/gemini|google|vertex|palm/.test(v)) return "google";
	if (/mistral|mixtral|codestral/.test(v)) return "mistral";
	if (/cohere|command-r/.test(v)) return "cohere";
	if (/llama|meta/.test(v)) return "meta";
	return v || "unknown";
}

/** SQL predicate keeping only cloud rows. */
export const CLOUD_SOURCES = `source IN (${cloudList})`;

/** Cloud services that are AI: what share of a cloud bill is model use. */
export const CLOUD_AI_SERVICE = /bedrock|sagemaker|azure openai|cognitive services|ai foundry|foundry models|azure ai|vertex ai|generative language|gemini|dialogflow|document ai|speech|translation|vision ai|natural language/i;
