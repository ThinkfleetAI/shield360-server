import { gatewayJson, NetworkPolicy } from "@/lib/platform/agent-gateway/http";
import { seatActivityOf, type CopilotSeatActivity } from "@/lib/platform/copilot/github";
import { CostRow, LimitRow, SeatRow, SpendResult, SpendSourceError, SpendWindow, cost, dayOf, seatCostRows } from "../types";

// Per-seat AI tools: who has a seat, when they last used it, and what the
// seats cost. GitHub Copilot and ChatGPT Enterprise bill per seat only; Cursor
// also bills usage beyond what a seat includes, per member.

const MAX_PAGES = 200;

// ---------------------------------------------------------------- GitHub Copilot

type CopilotSeat = {
	created_at?: string;
	last_activity_at?: string | null;
	plan_type?: string;
	assignee?: { login?: string; email?: string | null; name?: string | null };
	// SHIELD: kept for the Copilot usage tables (lib/platform/copilot).
	last_activity_editor?: string | null;
	last_authenticated_at?: string | null;
	pending_cancellation_date?: string | null;
	assigning_team?: { slug?: string; name?: string } | null;
};

/** Public list prices per seat per month, overridable per connector. */
export const COPILOT_PRICES: Record<string, number> = { business: 19, enterprise: 39 };

export async function syncCopilot(
	org: string,
	token: string,
	window: SpendWindow,
	o: { apiBase?: string; seatPrice?: number; enterprise?: string } & NetworkPolicy
): Promise<SpendResult> {
	if (!org || !token) throw new SpendSourceError("Set the GitHub organization and a token.");
	if (!/^[A-Za-z0-9-]{1,39}$/.test(org)) throw new SpendSourceError("That is not a GitHub organization name.");
	const base = (o.apiBase || "https://api.github.com").replace(/\/+$/, "");
	const headers = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
	const raw: CopilotSeat[] = [];
	for (let page = 1; page <= MAX_PAGES; page++) {
		const res = await gatewayJson<{ total_seats?: number; seats?: CopilotSeat[] }>(`${base}/orgs/${org}/copilot/billing/seats?per_page=100&page=${page}`, { headers }, o).catch(
			(error) => {
				throw new SpendSourceError(`Reading Copilot seats failed (the token needs Copilot billing read access): ${(error as Error).message}`);
			}
		);
		raw.push(...(res.seats || []));
		if (!res.seats?.length || raw.length >= (res.total_seats ?? 0)) break;
	}
	const seats: SeatRow[] = raw
		.filter((s) => s.assignee?.login)
		.map((s) => {
			const plan = s.plan_type || "business";
			return {
				product: `Copilot ${plan[0].toUpperCase()}${plan.slice(1)}`,
				user: s.assignee?.email || s.assignee?.login || "",
				displayName: s.assignee?.name || s.assignee?.login || "",
				plan,
				monthlyCost: o.seatPrice || COPILOT_PRICES[plan] || 0,
				currency: "USD",
				assignedAt: s.created_at || null,
				lastActiveAt: s.last_activity_at || null,
			};
		});
	// SHIELD: each seat's last activity and editor, for the Copilot usage view.
	const copilotSeats = raw.map((s) => seatActivityOf(s as Record<string, unknown>)).filter((s): s is CopilotSeatActivity => !!s);
	// SHIELD: vendor spend limits — the enterprise's billing budgets, when an
	// enterprise is set. A failure is reported; the seats above still count.
	let limits: LimitRow[] | undefined;
	let limitsError: string | undefined;
	if (o.enterprise) {
		try {
			limits = await githubBudgets(o.enterprise, base, headers, o);
		} catch (error) {
			limitsError = (error as Error).message.slice(0, 200);
		}
	}
	return { costs: seatCostRows(seats, window), seats, copilotSeats, limits, limitsError };
}

type GitHubBudget = {
	id?: string;
	budget_amount?: number;
	budget_scope?: string;
	budget_entity_name?: string | null;
	user?: string | null;
	consumed_amount?: number | null;
	budget_product_sku?: string | null;
	prevent_further_usage?: boolean;
};

/** GitHub's budget scopes as Shield360's limit scopes. */
const GITHUB_SCOPES: Record<string, LimitRow["scopeType"]> = {
	enterprise: "organisation",
	organization: "account",
	repository: "project",
	cost_center: "team",
	multi_user_customer: "team",
	multi_user_cost_center: "team",
	user: "user",
};

/**
 * SHIELD: an enterprise's billing budgets (Copilot premium requests and other
 * metered products), each with what it has consumed. GitHub budgets are
 * monthly. Needs an enterprise owner or billing manager's token, or one with
 * read access to enterprise billing.
 */
export async function githubBudgets(enterprise: string, base: string, headers: Record<string, string>, o: NetworkPolicy): Promise<LimitRow[]> {
	if (!/^[A-Za-z0-9-]{1,60}$/.test(enterprise)) throw new SpendSourceError("That is not a GitHub enterprise slug.");
	const budgets: GitHubBudget[] = [];
	for (let page = 1; page <= MAX_PAGES; page++) {
		const res = await gatewayJson<{ budgets?: GitHubBudget[]; has_next_page?: boolean }>(
			`${base}/enterprises/${enterprise}/settings/billing/budgets?per_page=100&page=${page}`,
			{ headers },
			o
		).catch((error) => {
			throw new SpendSourceError(`Reading GitHub budgets failed (needs an enterprise owner or billing manager): ${(error as Error).message}`);
		});
		budgets.push(...(res.budgets || []));
		if (!res.has_next_page || !res.budgets?.length) break;
	}
	return budgets
		.filter((b) => b.id && typeof b.budget_amount === "number")
		.map((b) => {
			const scope = b.budget_scope || "";
			return {
				scopeType: GITHUB_SCOPES[scope] ?? "account",
				scopeId: String(b.id),
				subject: (scope === "user" ? b.user || b.budget_entity_name : b.budget_entity_name || b.user) || (scope === "enterprise" ? enterprise : scope),
				subjectName: "",
				amount: b.budget_amount as number,
				currency: "USD",
				period: "monthly",
				// "organization" here is one GitHub organisation's budget, not an organisation-wide default.
				origin: scope === "organization" ? "github_org" : scope,
				originDetail: [b.budget_product_sku, b.prevent_further_usage ? "stops usage" : ""].filter(Boolean).join(" · "),
				spent: typeof b.consumed_amount === "number" ? b.consumed_amount : null,
				resetsAt: null,
			};
		});
}

// ---------------------------------------------------------------- Cursor

type CursorMember = { name?: string; email: string; role?: string };
type CursorSpend = {
	email: string;
	name?: string;
	spendCents?: number;
	fastPremiumRequests?: number;
	// SHIELD: vendor spend limits — the member's limit, and whether it was set for them.
	monthlyLimitDollars?: number | null;
	hardLimitOverrideDollars?: number | null;
	effectivePerUserLimitDollars?: number | null;
};

/**
 * SHIELD: vendor spend limits — each member's effective monthly limit, and
 * whether an administrator set it for them (hardLimitOverrideDollars) or it
 * is the team's. Absent when Cursor's response carries no limit fields, so
 * the stored limits are left alone rather than reported removed.
 */
export function cursorLimits(members: CursorSpend[]): LimitRow[] | undefined {
	if (!members.some((m) => "effectivePerUserLimitDollars" in m)) return undefined;
	const dollars = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
	return members
		.filter((m) => m.email)
		.map((m) => {
			const override = dollars(m.hardLimitOverrideDollars);
			return {
				scopeType: "user" as const,
				// The email, which every row has; a numeric id that some rows lack would
				// read as one member removed and another added.
				scopeId: m.email.toLowerCase(),
				subject: m.email.toLowerCase(),
				subjectName: m.name || "",
				amount: dollars(m.effectivePerUserLimitDollars),
				currency: "USD",
				period: "monthly",
				origin: override !== null ? "user" : "team",
				originDetail: "",
				spent: typeof m.spendCents === "number" ? Math.round(m.spendCents) / 100 : null,
				resetsAt: null,
			};
		});
}

/** Cursor Admin API: the key is sent as the basic-auth user name. */
export async function syncCursor(apiKey: string, window: SpendWindow, o: { apiBase?: string; seatPrice?: number } & NetworkPolicy): Promise<SpendResult> {
	if (!apiKey) throw new SpendSourceError("Set the Cursor admin API key.");
	const base = (o.apiBase || "https://api.cursor.com").replace(/\/+$/, "");
	const headers = { Authorization: `Basic ${Buffer.from(`${apiKey}:`).toString("base64")}`, "Content-Type": "application/json" };
	const fail = (what: string) => (error: unknown) => {
		throw new SpendSourceError(`Reading Cursor ${what} failed (needs an admin API key): ${(error as Error).message}`);
	};
	const members = await gatewayJson<{ teamMembers?: CursorMember[] }>(`${base}/teams/members`, { headers }, o).catch(fail("members"));
	const spend = await gatewayJson<{ teamMemberSpend?: CursorSpend[]; subscriptionCycleStart?: number }>(
		`${base}/teams/spend`,
		{ method: "POST", headers, body: "{}" },
		o
	).catch(fail("spend"));
	// Last active day per member, from daily usage within the window.
	const usage = await gatewayJson<{ data?: { date: number; email?: string; isActive?: boolean }[] }>(
		`${base}/teams/daily-usage-data`,
		{ method: "POST", headers, body: JSON.stringify({ startDate: window.start.getTime(), endDate: window.end.getTime() }) },
		o
	).catch(() => ({ data: [] as { date: number; email?: string; isActive?: boolean }[] }));
	const lastActive = new Map<string, number>();
	for (const day of usage.data || []) {
		if (!day.email || !day.isActive) continue;
		lastActive.set(day.email.toLowerCase(), Math.max(lastActive.get(day.email.toLowerCase()) || 0, day.date));
	}
	const price = o.seatPrice ?? 40;
	const seats: SeatRow[] = (members.teamMembers || []).map((m) => ({
		product: "Cursor Business",
		user: m.email,
		displayName: m.name || m.email,
		plan: m.role || "member",
		monthlyCost: price,
		currency: "USD",
		assignedAt: null,
		lastActiveAt: lastActive.has(m.email.toLowerCase()) ? new Date(lastActive.get(m.email.toLowerCase())!).toISOString() : null,
	}));
	// Usage beyond the included requests, per member, for the current billing cycle.
	const cycleDay = dayOf(new Date(spend.subscriptionCycleStart || window.start.getTime()));
	const usageRows: CostRow[] = (spend.teamMemberSpend || [])
		.filter((m) => (m.spendCents || 0) > 0)
		.map((m) =>
			cost({
				day: cycleDay,
				product: "Cursor usage",
				item: "usage beyond included requests (billing cycle to date)",
				user: m.email,
				amount: (m.spendCents || 0) / 100,
				quantity: m.fastPremiumRequests || 0,
				unit: "premium requests",
			})
		);
	return { costs: [...seatCostRows(seats, window), ...usageRows], seats, limits: cursorLimits(spend.teamMemberSpend || []) };
}

// ---------------------------------------------------------------- ChatGPT Enterprise

type ChatGPTUser = { id: string; email?: string; name?: string; role?: string; created_at?: number | string; status?: string };

/**
 * ChatGPT Enterprise / Edu, through the Enterprise Compliance API (OpenAI
 * enables it per workspace). Seats only: ChatGPT bills per seat.
 */
export async function syncChatGPTEnterprise(
	workspaceId: string,
	apiKey: string,
	window: SpendWindow,
	o: { apiBase?: string; seatPrice?: number } & NetworkPolicy
): Promise<SpendResult> {
	if (!workspaceId || !apiKey) throw new SpendSourceError("Set the workspace id and the Compliance API key.");
	if (!/^[A-Za-z0-9_-]{1,100}$/.test(workspaceId)) throw new SpendSourceError("That is not a ChatGPT workspace id.");
	const base = (o.apiBase || "https://api.chatgpt.com/v1").replace(/\/+$/, "");
	const users: ChatGPTUser[] = [];
	let after = "";
	for (let i = 0; i < MAX_PAGES; i++) {
		const res = await gatewayJson<{ data?: ChatGPTUser[]; has_more?: boolean; last_id?: string }>(
			`${base}/compliance/workspaces/${workspaceId}/users?limit=200${after ? `&after=${encodeURIComponent(after)}` : ""}`,
			{ headers: { Authorization: `Bearer ${apiKey}` } },
			o
		).catch((error) => {
			throw new SpendSourceError(`Reading ChatGPT Enterprise users failed (needs the Compliance API): ${(error as Error).message}`);
		});
		users.push(...(res.data || []));
		if (!res.has_more || !res.last_id) break;
		after = res.last_id;
	}
	const price = o.seatPrice ?? 60;
	const seats: SeatRow[] = users
		.filter((u) => u.email && (!u.status || u.status === "active"))
		.map((u) => ({
			product: "ChatGPT Enterprise",
			user: u.email || "",
			displayName: u.name || u.email || "",
			plan: u.role || "member",
			monthlyCost: price,
			currency: "USD",
			assignedAt: u.created_at ? new Date(typeof u.created_at === "number" ? u.created_at * 1000 : u.created_at).toISOString() : null,
			lastActiveAt: null,
		}));
	return { costs: seatCostRows(seats, window), seats };
}
