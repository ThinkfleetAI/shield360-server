// SHIELD: cost per end customer — calls to a builder's OWN Base316
// environment, with the secret key they stored on their Base316 connector.
// This is not Shield360's Base316 (lib/base316/*, the platform's billing):
// it never reads BASE316_SECRET_KEY, and the key it is given is sent only as
// the bearer token to the Base316 API. Errors carry the path and the status,
// never the key or a response body.
//
// API shapes (Base316 public API, @base316/sdk 0.10):
//   GET  /v1/whoami                         the key's environment
//   GET  /v1/customers?limit&cursor         { data, nextCursor, hasMore }
//   GET  /v1/organizations?limit&cursor     { data, nextCursor, hasMore }, each with customer { id, externalId }
//   GET  /v1/subscriptions?limit&cursor     planVersion { planId, currency, interval, intervalCount }
//   GET  /v1/plans/:id                      versions[].prices[] (featureId null = the flat fee)
//   GET  /v1/meters?limit&cursor            key, name, unit, eventName, aggregation, valueProperty
//   POST /v1/events                         { customerId | externalId, event, idempotencyKey, payload, occurredAt }
//                                           → { id, metered, duplicate }; the idempotency key is unique per environment forever

/** A Base316 secret key: b316_sk_live_… or b316_sk_sandbox_…. */
export const BASE316_SECRET_KEY = /^b316_sk_(live|sandbox)_[A-Za-z0-9_-]{8,200}$/;

export const isBase316SecretKey = (value: unknown): value is string => typeof value === "string" && BASE316_SECRET_KEY.test(value.trim());

const DEFAULT_API = "https://api.base316.com";
const TIMEOUT_MS = 10_000;
/** Pages read per list at most (100 rows each). */
export const MAX_PAGES = 100;

/** The Base316 API the deployment talks to. Never taken from a connector's settings, so a connector cannot point the key anywhere else. */
export function base316ApiUrl(): string {
	const configured = process.env.BASE316_API_URL?.trim();
	return (configured || DEFAULT_API).replace(/\/$/, "");
}

export class BuilderBase316Error extends Error {
	constructor(
		readonly path: string,
		readonly status: number
	) {
		super(`Base316 ${path} failed: HTTP ${status}`);
	}
}

/** One path segment, refused unless it is a plain id. */
export function idSegment(value: string): string {
	if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new Error("Refusing an unexpected Base316 id");
	return encodeURIComponent(value);
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export type BuilderBase316 = {
	request<T>(path: string, init?: { method?: string; body?: unknown; query?: Record<string, string>; headers?: Record<string, string> }): Promise<T>;
	listAll<T>(path: string, query?: Record<string, string>, maxPages?: number): Promise<{ rows: T[]; truncated: boolean }>;
};

/** A client for one builder's key. `fetchImpl` is for tests. */
export function builderBase316(secretKey: string, fetchImpl: FetchLike = (url, init) => fetch(url, init)): BuilderBase316 {
	const key = secretKey.trim();
	if (!isBase316SecretKey(key)) throw new Error("That is not a Base316 secret key.");
	const api = base316ApiUrl();

	async function request<T>(path: string, init: { method?: string; body?: unknown; query?: Record<string, string>; headers?: Record<string, string> } = {}): Promise<T> {
		const url = new URL(`${api}${path}`);
		for (const [k, v] of Object.entries(init.query || {})) url.searchParams.set(k, v);
		const response = await fetchImpl(url.toString(), {
			method: init.method || "GET",
			headers: { ...(init.headers || {}), "content-type": "application/json", authorization: `Bearer ${key}` },
			...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
			cache: "no-store",
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		if (!response.ok) throw new BuilderBase316Error(path, response.status);
		return (await response.json()) as T;
	}

	async function listAll<T>(path: string, query: Record<string, string> = {}, maxPages = MAX_PAGES): Promise<{ rows: T[]; truncated: boolean }> {
		const rows: T[] = [];
		let cursor: string | null = null;
		for (let page = 0; page < maxPages; page++) {
			const result: { data?: T[]; nextCursor?: string | null; hasMore?: boolean } = await request(path, { query: { ...query, limit: "100", ...(cursor ? { cursor } : {}) } });
			rows.push(...(Array.isArray(result?.data) ? result.data : []));
			if (!result?.hasMore || !result.nextCursor) return { rows, truncated: false };
			cursor = String(result.nextCursor);
		}
		return { rows, truncated: true };
	}

	return { request, listAll };
}

// ------------------------------------------------------------------ shapes

export type B316Customer = { id: string; externalId?: string | null; name?: string | null; currency?: string | null; runtimeOrganizationId?: string | null };
export type B316Organization = { id: string; externalId?: string | null; name?: string | null; customer?: { id: string; externalId?: string | null } | null };
export type B316Subscription = {
	id: string;
	customerId: string;
	planVersionId: string;
	status: string;
	quantity?: number;
	planVersion?: { planId?: string; currency?: string; interval?: string; intervalCount?: number; plan?: { key?: string; name?: string } };
};
export type B316Plan = { id: string; versions?: { id: string; prices?: { amount?: string | number | null; featureId?: string | null; currency?: string | null }[] }[] };
export type B316Meter = { id: string; key: string; name?: string; unit?: string; eventName: string; aggregation: string; valueProperty?: string | null };
export type B316EventResult = { id: string; metered?: boolean; duplicate?: boolean };

/** Months in one billing interval (Base316's own MRR rule, reporting.ts subscriptionMonthlyValue). */
export function intervalMonths(interval: string | undefined, count: number | undefined): number | null {
	const n = Number.isFinite(count) && (count as number) > 0 ? (count as number) : 1;
	switch ((interval || "").toUpperCase()) {
		case "MONTH":
			return n;
		case "YEAR":
			return 12 * n;
		case "WEEK":
			return ((7 * 12) / 365) * n;
		case "DAY":
			return (12 / 365) * n;
		default:
			return null;
	}
}

/**
 * A subscription's monthly recurring revenue: the flat prices of its plan
 * version (featureId null) over the interval in months, as Base316's MRR
 * report computes it. Only live, paying statuses count. Null when it cannot
 * be priced.
 */
export function subscriptionMrr(subscription: B316Subscription, plan: B316Plan | undefined): { mrr: number; currency: string } | null {
	if (!["ACTIVE", "PAST_DUE"].includes(String(subscription.status).toUpperCase())) return null;
	const version = plan?.versions?.find((v) => v.id === subscription.planVersionId);
	if (!version) return null;
	const months = intervalMonths(subscription.planVersion?.interval, subscription.planVersion?.intervalCount);
	if (!months) return null;
	const flat = (version.prices || []).filter((p) => !p.featureId).reduce((t, p) => t + (Number(p.amount) || 0), 0);
	const currency = String(subscription.planVersion?.currency || version.prices?.[0]?.currency || "USD").toUpperCase();
	return { mrr: Math.round((flat / months) * 100) / 100, currency };
}
