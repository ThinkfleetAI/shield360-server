// SHIELD: cost behind everything — the types, rules and request parsing every
// entity cost figure shares, so a service, a host, a trace, a case or an AI
// asset shows its cost the same way in each workspace. Safe in the browser:
// no server imports.
//
// A figure is never computed here. The server reads it from the ledgers that
// already exist (entity-cost.ts): priced model usage from the app cost read
// (spend/app-cost.ts readAppUsage, the rows the total AI cost is made of) and
// compute from Costs → Compute (compute-cost/read.ts readComputeCosts). Each
// figure says what it is:
//
//   label    "billed" only for an amount a vendor invoiced as it stands;
//            every share of a bill and every priced usage is "estimated".
//   parts    which ledger each part came from (model usage, compute, a
//            share of compute by server time).
//   window   the instants it covers; scope, whose data (this project's).

import type { WorkspaceId } from "@/lib/workspaces/catalog";

export const COST_LABELS = ["billed", "estimated"] as const;
export type CostLabel = (typeof COST_LABELS)[number];

/** Where a part of a figure came from. */
export const COST_SOURCES = ["ai_usage", "compute", "compute_share", "bill", "ledger", "api_price"] as const;
export type CostSource = (typeof COST_SOURCES)[number];

/** How compute was priced: rates the project set, the cloud bill laid over capacity, or list prices. */
export type ComputeBasis = "set" | "billed" | "list";

export type CostPart = { source: CostSource; amount: number; basis?: ComputeBasis };

export type CostWindow = { start: string; end: string };

export type EntityCost = {
	amount: number;
	label: CostLabel;
	parts: CostPart[];
	/** Cost per 1,000 requests or calls, when the entity has a count to divide by. */
	perThousand?: number | null;
	/** Set when this figure covers a window of its own (a case's attack story). */
	window?: CostWindow;
};

/** The kinds of entity a figure can be read for, and the workspace each belongs to. */
export const ENGINEERING_COST_KINDS = ["service", "endpoint", "host", "workload", "trace", "model"] as const;
export const SECURITY_COST_KINDS = ["case"] as const;
export const COMPLIANCE_COST_KINDS = ["ai_asset"] as const;
export type EngineeringCostKind = (typeof ENGINEERING_COST_KINDS)[number];
export type EntityCostKind = EngineeringCostKind | (typeof SECURITY_COST_KINDS)[number] | (typeof COMPLIANCE_COST_KINDS)[number];

/**
 * Which kinds each workspace's route serves. A workspace reads cost only for
 * its own entities: Engineering never gets a person's or a team's spend
 * (Finance's), and Finance reads its figures through its own reports.
 */
export const COST_KINDS_BY_WORKSPACE: Readonly<Record<WorkspaceId, readonly EntityCostKind[]>> = Object.freeze({
	engineering: ENGINEERING_COST_KINDS,
	// SHIELD: three-pillar consolidation — compliance cost kinds (ai_asset) merged into security.
	security: [...SECURITY_COST_KINDS, ...COMPLIANCE_COST_KINDS],
	finance: [],
});

/** Whose data a figure is: one project environment's (every entity read is). */
export type CostScope = "project";

/** Parts of a read that did not answer; the rest still shows. */
export type CostPartial = "ai_usage" | "compute" | "traces" | "stories";

export type EntityCostReport = {
	kind: EntityCostKind;
	window: CostWindow;
	scope: CostScope;
	currency: "USD";
	/** Figures by the ids asked for. An id with nothing to price is left out. */
	costs: Record<string, EntityCost>;
	partial: CostPartial[];
	asOf: string;
};

/** At most this many entities per read: one list page. */
export const MAX_COST_IDS = 200;
export const MAX_COST_ID_LENGTH = 256;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const TRACE_ID = /^[0-9a-f]{16,32}$/i;
const CASE_ID = /^[a-z0-9]{8,40}$/i;
const ASSET_ID = /^(app|model):./;

/** An id as a kind accepts it, or null. */
export function costIdOf(kind: EntityCostKind, value: unknown): string | null {
	if (typeof value !== "string") return null;
	const v = value.trim();
	if (!v || v.length > MAX_COST_ID_LENGTH || CONTROL.test(v)) return null;
	if (kind === "trace") return TRACE_ID.test(v) ? v.toLowerCase() : null;
	if (kind === "case") return CASE_ID.test(v) ? v : null;
	if (kind === "ai_asset") return ASSET_ID.test(v) ? v : null;
	return v;
}

/** The ids of a request: each valid, no repeats, at most MAX_COST_IDS; null when any is invalid or there are too many. */
export function costIdsOf(kind: EntityCostKind, values: readonly unknown[]): string[] | null {
	if (!values.length || values.length > MAX_COST_IDS) return null;
	const out = new Set<string>();
	for (const value of values) {
		const id = costIdOf(kind, value);
		if (id === null) return null;
		out.add(id);
	}
	return Array.from(out);
}

export const isCostKindOf = <K extends EntityCostKind>(kinds: readonly K[], value: unknown): value is K =>
	typeof value === "string" && (kinds as readonly string[]).includes(value);

const micros = (v: number) => Math.round(v * 1e6) / 1e6;

/**
 * One figure from its parts: the sum, labelled billed only when every part is
 * an invoice as billed. Null when nothing was priced (no part above zero).
 */
export function costOf(parts: CostPart[], extra: Pick<EntityCost, "perThousand" | "window"> = {}): EntityCost | null {
	const kept = parts.filter((p) => Number.isFinite(p.amount) && p.amount > 0).map((p) => ({ ...p, amount: micros(p.amount) }));
	if (!kept.length) return null;
	const label: CostLabel = kept.every((p) => p.source === "bill") ? "billed" : "estimated";
	return { amount: micros(kept.reduce((s, p) => s + p.amount, 0)), label, parts: kept, ...extra };
}

/** The query string of an entity cost read: kind, each id, and the page's range or window. */
export function entityCostQuery(input: { kind: EntityCostKind; ids: readonly string[]; range?: string; service?: string; from?: string; to?: string; days?: number }): string {
	const q = new URLSearchParams({ kind: input.kind });
	// Sorted so a list re-sorted on the page asks the same question.
	for (const id of Array.from(new Set(input.ids)).sort().slice(0, MAX_COST_IDS)) q.append("id", id);
	if (input.range) q.set("range", input.range);
	if (input.service) q.set("service", input.service);
	if (input.from) q.set("from", input.from);
	if (input.to) q.set("to", input.to);
	if (input.days) q.set("days", String(input.days));
	return q.toString();
}

/** Where each workspace reads entity costs. API paths: each sits under its workspace's module. */
export const ENTITY_COST_API = {
	engineering: "/api/telemetry/cost",
	security: "/api/cases/cost",
	// SHIELD: three-pillar consolidation — ai_asset cost (was compliance) is served by the governance API.
	governance: "/api/governance/inventory/cost",
} as const;

/** Money as a cost figure reads: small amounts keep four digits, a call can cost a fraction of a cent. */
export function formatCost(amount: number, currency = "USD"): string {
	const abs = Math.abs(amount);
	const digits = abs > 0 && abs < 0.01 ? 4 : 2;
	return new Intl.NumberFormat("en-US", { style: "currency", currency, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(amount);
}

/** A figure already on a row (a release's priced model usage while live): model usage, with its calls and window. */
export function usageCostOf(amount: number, calls: number, window?: CostWindow): EntityCost | null {
	return costOf([{ source: "ai_usage", amount }], { perThousand: calls > 0 ? (amount / calls) * 1000 : null, ...(window ? { window } : {}) });
}

/** The change in cost per 1,000 calls from one release to the one before it; null when either has no calls or no cost. */
export function perThousandChange(current: { cost: number; calls: number }, previous: { cost: number; calls: number } | null | undefined): number | null {
	if (!previous || current.calls <= 0 || previous.calls <= 0 || (current.cost <= 0 && previous.cost <= 0)) return null;
	return micros((current.cost / current.calls - previous.cost / previous.calls) * 1000);
}

/**
 * A figure a Finance report already gives, with the basis it was given with
 * ("billed", "estimated", or "mixed": the cost ledger, billed where a vendor
 * bill is connected and estimated elsewhere). `source` names what an
 * estimated figure is made of. A forecast is not a cost and has no figure.
 */
export function moneyCostOf(amount: number, basis: string, window?: CostWindow, source: "ai_usage" | "compute" | "compute_share" = "ai_usage"): EntityCost | null {
	if (basis === "billed") return costOf([{ source: "bill", amount }], window ? { window } : {});
	if (basis === "mixed") return costOf([{ source: "ledger", amount }], window ? { window } : {});
	if (basis === "estimated") return costOf([{ source, amount }], window ? { window } : {});
	return null;
}
