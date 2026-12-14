import { createHash } from "crypto";
import { gatewayJson, NetworkPolicy } from "@/lib/platform/agent-gateway/http";
import { LimitRow, SpendResult, SpendSourceError, SpendWindow } from "../types";
import { syncClaudeEnterpriseCosts, type ClaudeAnalyticsOptions } from "./claude-analytics";

// SHIELD: spend limits administrators set in a vendor's own console, read so
// Shield360 follows a change (Jane raised from $500 to $750) without anyone
// re-entering it. Each reader returns the vendor's limits as they are now;
// limits/store.ts works out what changed.

const MAX_PAGES = 200;

/** A decimal string in minor units (cents) as major units, to the cent; null stays null. */
export function fromMinorUnits(value: unknown): number | null {
	if (value === null || value === undefined || value === "") return null;
	const n = Number(value);
	return Number.isFinite(n) ? Math.round(n) / 100 : null;
}

/** 00:00 UTC on the first of next month: when a calendar-month limit resets. */
export const nextMonthUtc = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();

// ---------------------------------------------------------------- Claude Enterprise

type ClaudeEffectiveLimit = {
	scope?: { type?: string; user_id?: string } | null;
	actor?: { type?: string; user_id?: string; name?: string | null; email_address?: string | null; deleted?: boolean } | null;
	amount?: string | null;
	currency?: string | null;
	period?: string | null;
	source?: { type?: string; seat_tier?: string; rbac_group_id?: string; rbac_group_name?: string; name?: string } | null;
	spend_limit_id?: string | null;
	period_to_date_spend?: string | null;
};

/** The vendor's name for where a limit came from, as one word Shield360 shows. */
const CLAUDE_ORIGINS: Record<string, string> = { user: "user", seat_tier: "seat_tier", rbac_group: "group", organization: "organization" };

/**
 * Claude Enterprise: every member's effective monthly spend limit, where it
 * is inherited from, and their spend this month, from the Spend Limits API.
 * Needs an Admin API key made in claude.ai with the read:spend_limits scope.
 *
 * With an Analytics API key (read:analytics) and a window it also reads each
 * member's daily costs (claude-analytics.ts). Then the two reads stand apart:
 * one failing is reported beside the other (limitsError / costsError, the
 * stored rows kept), and the run fails only when both do. Without the key the
 * connector reads limits only, as before, and stored costs are left alone.
 */
export async function syncClaudeEnterprise(
	adminKey: string,
	o: { apiBase?: string; now?: Date; analyticsKey?: string; window?: SpendWindow; analytics?: Omit<ClaudeAnalyticsOptions, "apiBase" | "now"> } & NetworkPolicy
): Promise<SpendResult> {
	if (!o.analyticsKey || !o.window) return { ...(await readClaudeLimits(adminKey, o)), costsSkipped: true };
	const network = { allowHttp: o.allowHttp, allowPrivateNetwork: o.allowPrivateNetwork };
	const [limits, costs] = await Promise.allSettled([
		readClaudeLimits(adminKey, o),
		syncClaudeEnterpriseCosts(o.analyticsKey, o.window, { ...o.analytics, ...network, apiBase: o.apiBase, now: o.now }),
	]);
	const reason = (r: PromiseRejectedResult) => String((r.reason as Error)?.message || r.reason).slice(0, 300);
	if (limits.status === "rejected" && costs.status === "rejected") throw new SpendSourceError(`${reason(limits)}; ${reason(costs)}`);
	return {
		costs: costs.status === "fulfilled" ? costs.value : [],
		seats: [],
		...(limits.status === "fulfilled" ? { limits: limits.value.limits } : { limitsError: reason(limits) }),
		...(costs.status === "rejected" ? { costsError: reason(costs) } : {}),
	};
}

async function readClaudeLimits(adminKey: string, o: { apiBase?: string; now?: Date } & NetworkPolicy): Promise<SpendResult> {
	if (!adminKey) throw new SpendSourceError("Set the Claude Enterprise Admin API key.");
	const base = (o.apiBase || "https://api.anthropic.com").replace(/\/+$/, "");
	const headers = { "x-api-key": adminKey, "anthropic-version": "2023-06-01" };
	const now = o.now ?? new Date();
	const limits: LimitRow[] = [];
	let page = "";
	for (let i = 0; i < MAX_PAGES; i++) {
		const query = new URLSearchParams({ limit: "100", ...(page ? { page } : {}) });
		const res = await gatewayJson<{ data?: ClaudeEffectiveLimit[]; next_page?: string | null }>(
			`${base}/v1/organizations/spend_limits/effective?${query}`,
			{ headers },
			o
		).catch((error) => {
			throw new SpendSourceError(
				`Reading Claude Enterprise spend limits failed (needs a Claude Enterprise Admin API key with read:spend_limits, and usage credits on): ${(error as Error).message}`
			);
		});
		for (const r of res.data || []) {
			const userId = r.scope?.user_id || r.actor?.user_id;
			if (!userId || r.actor?.deleted) continue;
			const origin = CLAUDE_ORIGINS[r.source?.type || ""] ?? (r.source?.type || "");
			const period = r.period || "monthly";
			limits.push({
				scopeType: "user",
				scopeId: userId,
				subject: (r.actor?.email_address || "").toLowerCase() || userId,
				subjectName: r.actor?.name || "",
				amount: fromMinorUnits(r.amount),
				currency: (r.currency || "USD").toUpperCase(),
				period,
				origin,
				originDetail: r.source?.seat_tier || r.source?.rbac_group_name || r.source?.name || r.source?.rbac_group_id || "",
				spent: fromMinorUnits(r.period_to_date_spend),
				resetsAt: period === "monthly" ? nextMonthUtc(now) : null,
			});
		}
		if (!res.next_page) break;
		page = res.next_page;
	}
	return { costs: [], seats: [], limits };
}

/** A one-way id for a vendor's key id, so nothing derived from a key is kept as it was given. */
const keyRef = (value: string) => `k_${createHash("sha256").update(value).digest("hex").slice(0, 24)}`;

const money = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);

// ---------------------------------------------------------------- LiteLLM

type LiteLLMBudgeted = {
	max_budget?: number | null;
	spend?: number | null;
	budget_duration?: string | null;
	budget_reset_at?: string | null;
};
type LiteLLMKey = LiteLLMBudgeted & { token?: string; key_alias?: string | null; user_id?: string | null; team_id?: string | null };
type LiteLLMUser = LiteLLMBudgeted & { user_id?: string; user_email?: string | null; user_alias?: string | null };
type LiteLLMTeam = LiteLLMBudgeted & { team_id?: string; team_alias?: string | null };

/** LiteLLM's budget_duration ("30d", "1mo", "7d", "24h") as a period. */
export function litellmPeriod(duration: string | null | undefined): string {
	const d = (duration || "").trim().toLowerCase();
	if (!d) return "total";
	if (/^(1mo|30d|31d)$/.test(d)) return "monthly";
	if (/^(1d|24h)$/.test(d)) return "daily";
	if (/^(7d|1w)$/.test(d)) return "weekly";
	return d.slice(0, 16);
}

function litellmLimit(scopeType: LimitRow["scopeType"], scopeId: string, subject: string, subjectName: string, b: LiteLLMBudgeted): LimitRow {
	return {
		scopeType,
		scopeId,
		subject,
		subjectName,
		amount: money(b.max_budget),
		currency: "USD",
		period: litellmPeriod(b.budget_duration),
		origin: scopeType === "api_key" ? "key" : scopeType,
		originDetail: b.budget_duration || "",
		spent: money(b.spend),
		resetsAt: b.budget_reset_at || null,
	};
}

/**
 * LiteLLM proxy: the max budget on each virtual key, user and team that has
 * one, and what LiteLLM has counted against it. Needs the proxy's master key
 * or an admin key. Keys are named by alias; LiteLLM's key ids are hashed
 * again before they are kept, and its masked key names are never read.
 */
export async function syncLiteLLMBudgets(baseUrl: string, adminKey: string, o: NetworkPolicy): Promise<SpendResult> {
	if (!baseUrl || !adminKey) throw new SpendSourceError("Set the LiteLLM proxy URL and an admin key.");
	const base = baseUrl.replace(/\/+$/, "");
	const headers = { Authorization: `Bearer ${adminKey}` };
	const fail = (what: string) => (error: unknown) => {
		throw new SpendSourceError(`Reading LiteLLM ${what} failed (needs the master key or an admin key): ${(error as Error).message}`);
	};
	const limits: LimitRow[] = [];
	const budgeted = (b: LiteLLMBudgeted) => money(b.max_budget) !== null;

	for (let page = 1; page <= MAX_PAGES; page++) {
		const res = await gatewayJson<{ keys?: LiteLLMKey[]; total_pages?: number }>(`${base}/key/list?return_full_object=true&page=${page}&size=100`, { headers }, o).catch(fail("keys"));
		for (const k of res.keys || []) {
			if (!k.token || !budgeted(k)) continue;
			const ref = keyRef(k.token);
			limits.push(litellmLimit("api_key", ref, k.key_alias || ref, "", k));
		}
		if (!res.keys?.length || page >= (res.total_pages ?? 1)) break;
	}
	for (let page = 1; page <= MAX_PAGES; page++) {
		const res = await gatewayJson<{ users?: LiteLLMUser[]; total_pages?: number }>(`${base}/user/list?page=${page}&page_size=100`, { headers }, o).catch(fail("users"));
		for (const u of res.users || []) {
			if (!u.user_id || !budgeted(u)) continue;
			limits.push(litellmLimit("user", u.user_id, (u.user_email || u.user_id).toLowerCase(), u.user_alias || "", u));
		}
		if (!res.users?.length || page >= (res.total_pages ?? 1)) break;
	}
	const teams = await gatewayJson<LiteLLMTeam[] | { teams?: LiteLLMTeam[] }>(`${base}/team/list`, { headers }, o).catch(fail("teams"));
	for (const t of Array.isArray(teams) ? teams : teams.teams || []) {
		if (!t.team_id || !budgeted(t)) continue;
		limits.push(litellmLimit("team", t.team_id, t.team_alias || t.team_id, "", t));
	}
	return { costs: [], seats: [], limits };
}

// ---------------------------------------------------------------- OpenRouter

type OpenRouterKey = {
	hash?: string;
	name?: string | null;
	disabled?: boolean;
	limit?: number | null;
	limit_reset?: string | null;
	usage?: number | null;
	usage_daily?: number | null;
	usage_weekly?: number | null;
	usage_monthly?: number | null;
};

const OPENROUTER_PERIODS: Record<string, { period: string; usage: keyof OpenRouterKey }> = {
	daily: { period: "daily", usage: "usage_daily" },
	weekly: { period: "weekly", usage: "usage_weekly" },
	monthly: { period: "monthly", usage: "usage_monthly" },
};

/**
 * OpenRouter: the credit limit on each API key, how often it resets, and the
 * key's usage in that period. Credits are US dollars. Needs a management
 * (provisioning) key. The masked key in `label` is never read.
 */
export async function syncOpenRouterLimits(managementKey: string, o: { apiBase?: string } & NetworkPolicy): Promise<SpendResult> {
	if (!managementKey) throw new SpendSourceError("Set the OpenRouter management key.");
	const base = (o.apiBase || "https://openrouter.ai/api/v1").replace(/\/+$/, "");
	const headers = { Authorization: `Bearer ${managementKey}` };
	const keys: OpenRouterKey[] = [];
	for (let i = 0; i < MAX_PAGES; i++) {
		const res = await gatewayJson<{ data?: OpenRouterKey[] }>(`${base}/keys?offset=${keys.length}`, { headers }, o).catch((error) => {
			throw new SpendSourceError(`Reading OpenRouter keys failed (needs a management key): ${(error as Error).message}`);
		});
		const page = res.data || [];
		keys.push(...page);
		if (page.length < 100) break;
	}
	const limits = keys
		.filter((k) => k.hash && !k.disabled && money(k.limit) !== null)
		.map((k): LimitRow => {
			const reset = OPENROUTER_PERIODS[(k.limit_reset || "").toLowerCase()];
			const ref = keyRef(k.hash as string);
			return {
				scopeType: "api_key",
				scopeId: ref,
				subject: k.name || ref,
				subjectName: "",
				amount: money(k.limit),
				currency: "USD",
				period: reset?.period ?? "total",
				origin: "key",
				originDetail: k.limit_reset || "",
				spent: money(reset ? k[reset.usage] : k.usage),
				resetsAt: null,
			};
		});
	return { costs: [], seats: [], limits };
}
