// SHIELD: external APIs — types and rules the External APIs page shares with
// the server. Safe in the browser: no server imports.
//
// A host is the third party a service's outbound (client) spans reached:
// server.address, else net.peer.name, else the host of url.full / http.url,
// lowercased and without a port. Cost is always an estimate on this page and
// says which kind:
//
//   usage   AI providers: the cost each model call recorded (tokens × the
//           model's price), the same per-call figure Costs → Apps sums.
//   rate    any other paid API: calls × the price an admin set for the host.
//
// Billed figures (vendor invoices) are per vendor, not per host, and stay on
// the Costs pages.

import { LIST_RANGES, RANGE_MS, type ApmRange, type Latency } from "@/lib/apm/shared";

export const EXTERNAL_API_RANGES: readonly ApmRange[] = LIST_RANGES;
export const isExternalApiRange = (value: unknown): value is ApmRange => typeof value === "string" && (EXTERNAL_API_RANGES as readonly string[]).includes(value);
export { RANGE_MS };

/** Buckets for one host's series: about 60 points in any range. */
export const EXTERNAL_API_BUCKET_SEC: Record<string, number> = { "15m": 15, "1h": 60, "6h": 360, "24h": 1_440 };

export type CostBasis = "usage" | "rate";

/** A cost figure with how it was arrived at. Never a bill: `estimated` is always true here. */
export type CostFigure = {
	amount: number;
	basis: CostBasis;
	estimated: true;
	/** usage: the billing vendor of the priced calls ("openai", "anthropic", ...). */
	vendor?: string;
	/** rate: the price as set, and per what. */
	price?: number;
	unit?: PriceUnit;
};

export type StatusCount = { code: string; calls: number };

export type ExternalApiRow = Latency & {
	host: string;
	/** "ai" when the calls are model calls (gen_ai spans), else "api". */
	kind: "ai" | "api";
	/** AI hosts: the provider the spans named. */
	provider: string;
	calls: number;
	perSecond: number;
	errors: number;
	errorRate: number;
	statusCodes: StatusCount[];
	services: string[];
	serviceCount: number;
	lastSeen: number | null;
	/** null: no price for this host (or the caller may not see costs). */
	cost: CostFigure | null;
};

export type CostAccess = "ok" | "denied" | "error";

export type ExternalApisOverview = {
	range: ApmRange;
	service: string | null;
	errorsOnly: boolean;
	hosts: ExternalApiRow[];
	/** Whether costs were read: denied without cost access, error when a cost read failed. */
	costs: CostAccess;
	/** The priced model usage Costs → Apps shows for the same window (and app), to reconcile the AI rows against. */
	ledger: { amount: number; covered: number } | null;
	canManagePrices: boolean;
	/** Parts that did not answer; the rest still shows. */
	partial: string[];
};

export type HostSeriesPoint = Latency & { at: number; calls: number; errors: number };
export type HostEndpoint = Latency & { endpoint: string; calls: number; errors: number; errorRate: number };
export type HostCaller = { service: string; calls: number; errors: number; errorRate: number; cost: CostFigure | null };
export type HostSample = { at: number; service: string; endpoint: string; status: string; durationMs: number; error: boolean; traceId: string; spanId: string };

export type ExternalApiDetail = {
	host: string;
	range: ApmRange;
	service: string | null;
	bucketSec: number;
	series: HostSeriesPoint[];
	endpoints: HostEndpoint[];
	statusCodes: StatusCount[];
	callers: HostCaller[];
	samples: HostSample[];
	cost: CostFigure | null;
	costs: CostAccess;
	partial: string[];
};

// ---- host names ------------------------------------------------------------

const HOST_RE = /^(?=.{1,253}$)[a-z0-9_]([a-z0-9_-]{0,62})(\.[a-z0-9_]([a-z0-9_-]{0,62}))*$/;
const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * A host as people write it ("https://API.Stripe.com:443/v1", "api.stripe.com")
 * as the page keys it: lowercase, no scheme, port, path or trailing dot.
 * Null when it is not a host name or an IPv4 address.
 */
export function normalizeHost(input: unknown): string | null {
	if (typeof input !== "string") return null;
	let v = input.trim().toLowerCase();
	if (!v || v.length > 300) return null;
	v = v.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
	v = v.split(/[/?#]/)[0];
	if (v.includes("@")) return null;
	v = v.replace(/:\d{1,5}$/, "").replace(/\.$/, "");
	return HOST_RE.test(v) || IPV4_RE.test(v) ? v : null;
}

/** The span attributes a host is read from, first set wins (the SQL's order, sql.ts HOST_SQL). */
export const HOST_ATTRIBUTES = ["server.address", "net.peer.name", "url.full", "http.url"] as const;

/** The host one client span reached, from its attributes, as the SQL reads it. "" when none. */
export function hostOfSpan(attributes: Record<string, string | undefined>): string {
	for (const key of HOST_ATTRIBUTES) {
		const value = attributes[key];
		if (!value) continue;
		return normalizeHost(value) ?? "";
	}
	return "";
}

/**
 * Hosts that are not a third party: loopback, private and link-local IPv4,
 * cluster-internal names (*.svc, *.cluster.local, *.internal, *.local) and
 * single-label names (another service, "orders:8080"). The SQL leaves them
 * out with the same rule (sql.ts INTERNAL_HOST_RE).
 */
export const INTERNAL_HOST_PATTERN =
	"^(localhost|[^.]+|127\\.[0-9.]+|10\\.[0-9.]+|192\\.168\\.[0-9.]+|172\\.(1[6-9]|2[0-9]|3[01])\\.[0-9.]+|169\\.254\\.[0-9.]+|0\\.0\\.0\\.0|.*\\.(svc|local|internal|localhost|cluster\\.local|svc\\.cluster\\.local))$";
const INTERNAL_HOST_RE = new RegExp(INTERNAL_HOST_PATTERN);
export const isInternalHost = (host: string): boolean => INTERNAL_HOST_RE.test(host);

// ---- prices ----------------------------------------------------------------

export const PRICE_UNITS = ["call", "1k"] as const;
export type PriceUnit = (typeof PRICE_UNITS)[number];
export const MAX_PRICE = 1_000_000;

export type HostPrice = { host: string; price: number; unit: PriceUnit; note: string; updatedAt: string };

/** What one call costs at a price set per call or per 1,000 calls. */
export const perCall = (price: number, unit: PriceUnit): number => (unit === "1k" ? price / 1000 : price);

export type ParsedPrice = { ok: true; value: { host: string; price: number; unit: PriceUnit; note: string } } | { ok: false; field: "host" | "price" | "unit" | "note" | "body" };

/** A PUT body: { host, price, unit: "call" | "1k", note? }. */
export function parseHostPrice(body: unknown): ParsedPrice {
	if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, field: "body" };
	const b = body as Record<string, unknown>;
	const host = normalizeHost(b.host);
	if (!host) return { ok: false, field: "host" };
	const price = typeof b.price === "number" ? b.price : Number.NaN;
	if (!Number.isFinite(price) || price < 0 || price > MAX_PRICE) return { ok: false, field: "price" };
	if (typeof b.unit !== "string" || !(PRICE_UNITS as readonly string[]).includes(b.unit)) return { ok: false, field: "unit" };
	if (b.note !== undefined && (typeof b.note !== "string" || b.note.length > 200)) return { ok: false, field: "note" };
	return { ok: true, value: { host, price, unit: b.unit as PriceUnit, note: typeof b.note === "string" ? b.note.trim() : "" } };
}

// ---- cost ------------------------------------------------------------------

/**
 * A host's cost: its priced model usage when its calls recorded any (an AI
 * provider), else its calls at the admin's price, else none. Usage wins so an
 * AI host is never priced twice.
 */
export function hostCost(input: { usage: number; vendor?: string; calls: number; price?: { price: number; unit: PriceUnit } | null }): CostFigure | null {
	if (input.usage > 0) return { amount: input.usage, basis: "usage", estimated: true, vendor: input.vendor || undefined };
	if (input.price) return { amount: input.calls * perCall(input.price.price, input.price.unit), basis: "rate", estimated: true, price: input.price.price, unit: input.price.unit };
	return null;
}
