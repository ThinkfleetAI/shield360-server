import { gatewayJson, NetworkPolicy } from "@/lib/platform/agent-gateway/http";
import { CostRow, SpendSourceError, SpendWindow, cost, dayOf } from "../types";

// SHIELD: Claude Enterprise per-member daily costs, from the Claude Enterprise
// Analytics API (GET /v1/organizations/analytics/user_cost_report). It needs
// an Analytics API key — a different key from the Admin API key the spend
// limits use: the primary owner creates it in claude.ai → Organization
// settings → API, with the read:analytics scope.
//
// What the API promises, and how it is read here:
// - Data exists from 2026-01-01, and a request may start no more than 365
//   days back and span at most 31 days, so the window is read in 31-day parts.
// - Amounts are decimal strings in (fractional) cents, post-discount and
//   pre-credit: what the organisation is charged for usage. They are turned
//   into dollars without binary rounding of the cents.
// - Each response carries data_refreshed_at; buckets after it are incomplete.
//   When the watermark falls inside the requested range the part is read
//   again ending at the last whole UTC day before it (a cursor is bound to its
//   query, so the re-read starts from the first page), and any row ending
//   after the watermark is dropped, so a partial day is never stored. The
//   next sync re-reads those days.
// - Cursors are bound to the query and can expire (HTTP 410) when the data
//   refreshes; the part then restarts from its first page.
// - The rate limit is 60 requests a minute for the whole organisation, so
//   pages are paced and an HTTP 429 waits and retries.
// - Values are revised until about 7 days after the end of each month; the
//   connector's lookback re-reads recent days on every sync.

export const CLAUDE_ANALYTICS_START = "2026-01-01";
export const CLAUDE_ENTERPRISE_PRODUCT = "Claude Enterprise";
/** Days before today a request may start: the API refuses anything over 365 days back. */
export const CLAUDE_ANALYTICS_READABLE_DAYS = 364;

const DAY_MS = 86_400_000;
const PART_DAYS = 31;
const MAX_PAGES_PER_PART = 500;
const PAGE_SIZE = 1000;
/** Between requests: under 60 a minute, which the whole organisation shares. */
const DEFAULT_PAUSE_MS = 1100;
const DEFAULT_RETRY_MS = 61_000;
const MAX_RETRIES = 3;

type Actor = { type?: string; user_id?: string; email_address?: string | null; email?: string | null; name?: string | null; deleted?: boolean };
type UserCostRow = {
	actor?: Actor | null;
	amount?: string | null;
	currency?: string | null;
	starting_at?: string | null;
	ending_at?: string | null;
	product?: string | null;
	model?: string | null;
	requests?: number | null;
};
type UserCostPage = { data?: UserCostRow[]; data_refreshed_at?: string | null; has_more?: boolean; next_page?: string | null };

export type ClaudeAnalyticsOptions = {
	apiBase?: string;
	now?: Date;
	/** Milliseconds between requests; tests pass 0. */
	pauseMs?: number;
	/** Milliseconds to wait after an HTTP 429. */
	retryMs?: number;
	sleep?: (ms: number) => Promise<void>;
} & NetworkPolicy;

/**
 * A decimal string in cents as dollars, shifting the decimal point on the
 * digits rather than dividing a float, so large totals keep their cents.
 * "41280.000000" → 412.8. Anything that is not a plain decimal is null.
 */
export function centsToDollars(value: unknown): number | null {
	if (typeof value === "number") return Number.isFinite(value) ? Math.round(value * 1e4) / 1e6 : null;
	if (typeof value !== "string") return null;
	const m = /^\s*(-?)(\d+)(?:\.(\d+))?\s*$/.exec(value);
	if (!m) return null;
	const [, sign, whole, frac = ""] = m;
	const padded = whole.padStart(3, "0");
	const dollars = `${sign}${padded.slice(0, -2)}.${padded.slice(-2)}${frac}`;
	return Math.round(Number(dollars) * 1e6) / 1e6;
}

const startOfDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

const statusOf = (error: unknown): number | undefined => {
	const status = (error as { status?: unknown })?.status;
	if (typeof status === "number") return status;
	const m = /HTTP (\d{3})/.exec(String((error as Error)?.message || ""));
	return m ? Number(m[1]) : undefined;
};

/** The member a row belongs to: their email in lower case, or the vendor's user id when there is no mailbox (deleted accounts, service accounts). */
const memberOf = (actor: Actor | null | undefined) => (actor?.email_address || actor?.email || "").trim().toLowerCase() || actor?.user_id || "";

/**
 * Every member's cost per UTC day over the window, broken out by product
 * surface (chat, claude_code, cowork …) and model. One CostRow per member,
 * day, product and model: product "Claude Enterprise", project = the surface,
 * item = the model (or the surface when the cost has no model), user = the
 * member's email.
 */
export async function syncClaudeEnterpriseCosts(analyticsKey: string, window: SpendWindow, o: ClaudeAnalyticsOptions = {}): Promise<CostRow[]> {
	if (!analyticsKey) throw new SpendSourceError("Set the Claude Enterprise Analytics API key.");
	const base = (o.apiBase || "https://api.anthropic.com").replace(/\/+$/, "");
	const headers = { "x-api-key": analyticsKey, "anthropic-version": "2023-06-01" };
	const now = o.now ?? new Date();
	const pauseMs = o.pauseMs ?? DEFAULT_PAUSE_MS;
	const retryMs = o.retryMs ?? DEFAULT_RETRY_MS;
	const sleep = o.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

	// No earlier than the API keeps (2026-01-01, and 365 days back), no later than now.
	const earliest = Math.max(Date.parse(`${CLAUDE_ANALYTICS_START}T00:00:00Z`), startOfDay(now).getTime() - CLAUDE_ANALYTICS_READABLE_DAYS * DAY_MS);
	const start = new Date(Math.max(startOfDay(window.start).getTime(), earliest));
	const end = new Date(Math.min(window.end.getTime(), now.getTime()));
	if (start >= end) return [];

	let requests = 0;
	const get = async (query: URLSearchParams): Promise<UserCostPage> => {
		for (let attempt = 0; ; attempt++) {
			if (requests++ > 0 && pauseMs > 0) await sleep(pauseMs);
			try {
				return await gatewayJson<UserCostPage>(`${base}/v1/organizations/analytics/user_cost_report?${query}`, { headers }, o);
			} catch (error) {
				if (statusOf(error) === 429 && attempt < MAX_RETRIES) {
					await sleep(retryMs);
					continue;
				}
				throw error;
			}
		}
	};

	const rows: CostRow[] = [];
	for (let partStart = start; partStart < end; partStart = new Date(partStart.getTime() + PART_DAYS * DAY_MS)) {
		const partEnd = new Date(Math.min(partStart.getTime() + PART_DAYS * DAY_MS, end.getTime()));
		rows.push(...(await readPart(partStart, partEnd)));
	}
	return rows;

	async function readPart(partStart: Date, requestedEnd: Date): Promise<CostRow[]> {
		let partEnd = requestedEnd;
		let trimmed = false;
		let restarts = 0;
		restart: for (;;) {
			const out: CostRow[] = [];
			let page = "";
			let watermark = Number.POSITIVE_INFINITY;
			for (let i = 0; i < MAX_PAGES_PER_PART; i++) {
				const query = new URLSearchParams({
					starting_at: partStart.toISOString(),
					ending_at: partEnd.toISOString(),
					bucket_width: "1d",
					limit: String(PAGE_SIZE),
				});
				query.append("group_by[]", "product");
				query.append("group_by[]", "model");
				if (page) query.set("page", page);
				let res: UserCostPage;
				try {
					res = await get(query);
				} catch (error) {
					// A cursor expired because the data refreshed: start the part again.
					if (page && statusOf(error) === 410 && restarts < 2) {
						restarts++;
						continue restart;
					}
					throw new SpendSourceError(
						`Reading Claude Enterprise costs failed (needs a Claude Enterprise Analytics API key with read:analytics, made by the primary owner in claude.ai): ${(error as Error).message}`
					);
				}
				if (i === 0) {
					// No export covers the range yet: nothing to store.
					if (!res.data_refreshed_at) return [];
					watermark = Date.parse(res.data_refreshed_at);
					if (Number.isNaN(watermark)) watermark = Number.POSITIVE_INFINITY;
					// The tail after the watermark is incomplete: read again up to the last whole day before it.
					if (watermark < partEnd.getTime() && !trimmed) {
						trimmed = true;
						const wholeDays = startOfDay(new Date(watermark));
						if (wholeDays <= partStart) return [];
						partEnd = wholeDays;
						continue restart;
					}
				}
				for (const r of res.data || []) {
					if (!r.starting_at) continue;
					const bucketEnd = r.ending_at ? Date.parse(r.ending_at) : Date.parse(r.starting_at) + DAY_MS;
					if (bucketEnd > watermark) continue;
					const amount = centsToDollars(r.amount);
					const user = memberOf(r.actor);
					if (amount === null || !user) continue;
					const surface = r.product || "";
					out.push(
						cost({
							day: dayOf(new Date(r.starting_at)),
							product: CLAUDE_ENTERPRISE_PRODUCT,
							project: surface,
							item: r.model || surface,
							user,
							amount,
							currency: (r.currency || "USD").toUpperCase(),
							quantity: typeof r.requests === "number" ? r.requests : 0,
							unit: typeof r.requests === "number" ? "requests" : "",
						})
					);
				}
				if (!res.has_more || !res.next_page) return out;
				page = res.next_page;
			}
			throw new SpendSourceError(`Reading Claude Enterprise costs stopped after ${MAX_PAGES_PER_PART} pages for ${dayOf(partStart)}.`);
		}
	}
}
