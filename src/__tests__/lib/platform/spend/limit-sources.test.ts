/**
 * @jest-environment node
 *
 * Reading spend limits from each vendor: Claude Enterprise, Cursor, GitHub,
 * LiteLLM, OpenRouter, Azure and AWS budgets. Amounts arrive in the units each
 * vendor uses and leave in dollars; where a limit comes from is kept; nothing
 * derived from a key is kept as the vendor gave it.
 */

jest.mock("@/lib/platform/agent-gateway/http", () => ({ gatewayJson: jest.fn() }));

import { gatewayJson } from "@/lib/platform/agent-gateway/http";
import { fromMinorUnits, litellmPeriod, syncClaudeEnterprise, syncLiteLLMBudgets, syncOpenRouterLimits } from "@/lib/platform/spend/sources/limit-vendors";
import { cursorLimits, githubBudgets, syncCopilot, syncCursor } from "@/lib/platform/spend/sources/seat-vendors";
import { awsBudgets, azureBudgets } from "@/lib/platform/spend/sources/cloud-budgets";

const json = gatewayJson as jest.Mock;
const net = { allowHttp: false, allowPrivateNetwork: false };
const window = { start: new Date("2026-10-01T00:00:00Z"), end: new Date("2026-10-15T00:00:00Z") };

beforeEach(() => json.mockReset());

describe("Claude Enterprise", () => {
	const row = (over: Record<string, unknown> = {}) => ({
		scope: { type: "user", user_id: "user_01Jane" },
		actor: { type: "user_actor", user_id: "user_01Jane", name: "Jane Smith", email_address: "Jane@Acme.example", deleted: false },
		amount: "50000",
		currency: "USD",
		period: "monthly",
		source: { type: "seat_tier", seat_tier: "enterprise_standard" },
		spend_limit_id: "spl_1",
		period_to_date_spend: "31402.5",
		...over,
	});

	it("turns cents into dollars and keeps where each limit comes from", async () => {
		json.mockResolvedValueOnce({ data: [row(), row({ scope: { type: "user", user_id: "user_02Bo" }, actor: { user_id: "user_02Bo", email_address: "bo@acme.example", name: "Bo" }, amount: "75000", source: { type: "user" }, period_to_date_spend: "0" })], next_page: null });
		const { limits, costs, seats } = await syncClaudeEnterprise("key", { ...net, now: new Date("2026-10-15T09:00:00Z") });
		expect(costs).toEqual([]);
		expect(seats).toEqual([]);
		expect(limits).toEqual([
			{
				scopeType: "user",
				scopeId: "user_01Jane",
				subject: "jane@acme.example",
				subjectName: "Jane Smith",
				amount: 500,
				currency: "USD",
				period: "monthly",
				origin: "seat_tier",
				originDetail: "enterprise_standard",
				spent: 314.03,
				resetsAt: "2026-11-01T00:00:00.000Z",
			},
			expect.objectContaining({ scopeId: "user_02Bo", amount: 750, origin: "user", spent: 0 }),
		]);
		const [url, init] = json.mock.calls[0];
		expect(url).toBe("https://api.anthropic.com/v1/organizations/spend_limits/effective?limit=100");
		expect(init.headers).toEqual({ "x-api-key": "key", "anthropic-version": "2023-06-01" });
	});

	it("keeps null as unlimited and 0 as included usage only, and maps groups and the organization default", async () => {
		json.mockResolvedValueOnce({
			data: [
				row({ amount: null, source: { type: "organization" } }),
				row({ scope: { user_id: "user_03" }, actor: { user_id: "user_03", email_address: "c@acme.example" }, amount: "0", source: { type: "rbac_group", rbac_group_name: "Engineering" } }),
			],
		});
		const { limits } = await syncClaudeEnterprise("key", net);
		expect(limits!.map((l) => [l.amount, l.origin, l.originDetail])).toEqual([
			[null, "organization", ""],
			[0, "group", "Engineering"],
		]);
	});

	it("follows the cursor and skips deleted members", async () => {
		json
			.mockResolvedValueOnce({ data: [row()], next_page: "page_2" })
			.mockResolvedValueOnce({ data: [row({ scope: { user_id: "user_gone" }, actor: { user_id: "user_gone", deleted: true } })], next_page: null });
		const { limits } = await syncClaudeEnterprise("key", net);
		expect(limits).toHaveLength(1);
		expect(json.mock.calls[1][0]).toContain("page=page_2");
	});

	it("says what the key needs when Anthropic refuses it", async () => {
		json.mockRejectedValueOnce(new Error("HTTP 403: forbidden"));
		await expect(syncClaudeEnterprise("key", net)).rejects.toThrow(/read:spend_limits/);
		await expect(syncClaudeEnterprise("", net)).rejects.toThrow(/Admin API key/);
	});

	it("reads minor units to the cent", () => {
		expect(fromMinorUnits("41280.125")).toBe(412.8);
		expect(fromMinorUnits(null)).toBeNull();
		expect(fromMinorUnits("")).toBeNull();
		expect(fromMinorUnits("abc")).toBeNull();
	});
});

describe("Cursor", () => {
	it("reads each member's effective limit, and whether it was set for them", () => {
		expect(
			cursorLimits([
				{ email: "Jane@acme.example", name: "Jane", spendCents: 41000, monthlyLimitDollars: 500, hardLimitOverrideDollars: 750, effectivePerUserLimitDollars: 750 },
				{ email: "bo@acme.example", spendCents: 100, monthlyLimitDollars: 500, hardLimitOverrideDollars: null, effectivePerUserLimitDollars: 500 },
				{ email: "cy@acme.example", effectivePerUserLimitDollars: null },
			])
		).toEqual([
			expect.objectContaining({ scopeId: "jane@acme.example", subject: "jane@acme.example", amount: 750, origin: "user", spent: 410, period: "monthly" }),
			expect.objectContaining({ scopeId: "bo@acme.example", amount: 500, origin: "team", spent: 1 }),
			expect.objectContaining({ scopeId: "cy@acme.example", amount: null, spent: null }),
		]);
	});

	it("reads no limits when Cursor's response has none, so stored ones are left alone", async () => {
		expect(cursorLimits([{ email: "a@acme.example", spendCents: 10 }])).toBeUndefined();
		json
			.mockResolvedValueOnce({ teamMembers: [{ email: "a@acme.example" }] })
			.mockResolvedValueOnce({ teamMemberSpend: [{ email: "a@acme.example", spendCents: 0 }] })
			.mockResolvedValueOnce({ data: [] });
		expect((await syncCursor("k", window, net)).limits).toBeUndefined();
	});
});

describe("GitHub budgets", () => {
	const headers = { Authorization: "Bearer t" };

	it("maps each budget's scope, amount and what it has consumed, page by page", async () => {
		json
			.mockResolvedValueOnce({
				budgets: [
					{ id: "b1", budget_scope: "user", user: "octocat", budget_amount: 30, consumed_amount: 12.5, budget_product_sku: "copilot_premium_request", prevent_further_usage: true },
					{ id: "b2", budget_scope: "organization", budget_entity_name: "contoso", budget_amount: 1000, budget_product_sku: "copilot" },
				],
				has_next_page: true,
			})
			.mockResolvedValueOnce({ budgets: [{ id: "b3", budget_scope: "enterprise", budget_amount: 5000, consumed_amount: 0 }], has_next_page: false });
		const limits = await githubBudgets("contoso-ent", "https://api.github.com", headers, net);
		expect(limits.map((l) => [l.scopeType, l.scopeId, l.subject, l.amount, l.spent, l.origin, l.originDetail])).toEqual([
			["user", "b1", "octocat", 30, 12.5, "user", "copilot_premium_request · stops usage"],
			["account", "b2", "contoso", 1000, null, "github_org", "copilot"],
			["organisation", "b3", "contoso-ent", 5000, 0, "enterprise", ""],
		]);
		expect(json.mock.calls[1][0]).toBe("https://api.github.com/enterprises/contoso-ent/settings/billing/budgets?per_page=100&page=2");
	});

	it("refuses a slug that could change the request path", async () => {
		await expect(githubBudgets("../orgs", "https://api.github.com", headers, net)).rejects.toThrow(/enterprise slug/);
	});

	it("reports a budgets failure beside the seats instead of failing the sync", async () => {
		json.mockResolvedValueOnce({ total_seats: 0, seats: [] }).mockRejectedValueOnce(new Error("HTTP 403: Must have admin rights"));
		const result = await syncCopilot("contoso", "t", window, { ...net, enterprise: "contoso-ent" });
		expect(result.limits).toBeUndefined();
		expect(result.limitsError).toMatch(/billing manager/);
	});

	it("reads no budgets without an enterprise", async () => {
		json.mockResolvedValueOnce({ total_seats: 0, seats: [] });
		const result = await syncCopilot("contoso", "t", window, net);
		expect(result.limits).toBeUndefined();
		expect(json).toHaveBeenCalledTimes(1);
	});
});

describe("LiteLLM", () => {
	it("reads keys, users and teams that have a max budget, with a hashed key id and never the key", async () => {
		json
			.mockResolvedValueOnce({
				keys: [
					{ token: "88dc28d0f030c55ed4ab77ed8faf098196cb1c05df778539800c9f1243fe6b4b", key_alias: "ci-bot", key_name: "sk-...abcd", max_budget: 100, spend: 42.5, budget_duration: "30d", budget_reset_at: "2026-11-01T00:00:00Z" },
					{ token: "no-budget", key_alias: "free", max_budget: null, spend: 9 },
				],
				total_pages: 1,
			})
			.mockResolvedValueOnce({ users: [{ user_id: "u1", user_email: "Jane@acme.example", max_budget: 750, spend: 100, budget_duration: "1mo" }], total_pages: 1 })
			.mockResolvedValueOnce([{ team_id: "t1", team_alias: "Platform", max_budget: 5000, spend: 1200, budget_duration: null }]);
		const { limits } = await syncLiteLLMBudgets("https://litellm.example.com/", "sk-master", net);
		expect(limits!.map((l) => [l.scopeType, l.subject, l.amount, l.spent, l.period])).toEqual([
			["api_key", "ci-bot", 100, 42.5, "monthly"],
			["user", "jane@acme.example", 750, 100, "monthly"],
			["team", "Platform", 5000, 1200, "total"],
		]);
		expect(limits![0].scopeId).toMatch(/^k_[0-9a-f]{24}$/);
		expect(JSON.stringify(limits)).not.toMatch(/88dc28d0|sk-\.\.\.abcd/);
		expect(json.mock.calls[0][0]).toBe("https://litellm.example.com/key/list?return_full_object=true&page=1&size=100");
	});

	it("names LiteLLM's durations as periods", () => {
		expect([litellmPeriod("30d"), litellmPeriod("24h"), litellmPeriod("7d"), litellmPeriod(null), litellmPeriod("90d")]).toEqual(["monthly", "daily", "weekly", "total", "90d"]);
	});
});

describe("OpenRouter", () => {
	it("reads each key's limit with the usage of its reset period, skipping disabled and unlimited keys", async () => {
		json.mockResolvedValueOnce({
			data: [
				{ hash: "h1", name: "Prod", label: "sk-or-v1-abc...xyz", limit: 200, limit_reset: "monthly", usage: 900, usage_monthly: 150 },
				{ hash: "h2", name: "Lab", limit: 20, limit_reset: null, usage: 5 },
				{ hash: "h3", name: "Off", limit: 20, disabled: true },
				{ hash: "h4", name: "Open", limit: null },
			],
		});
		const { limits } = await syncOpenRouterLimits("mgmt", net);
		expect(limits!.map((l) => [l.subject, l.amount, l.spent, l.period])).toEqual([
			["Prod", 200, 150, "monthly"],
			["Lab", 20, 5, "total"],
		]);
		expect(JSON.stringify(limits)).not.toMatch(/sk-or-v1|"h1"/);
	});
});

describe("cloud budgets", () => {
	it("Azure: reads cost budgets with their current spend and follows only Azure's own next links", async () => {
		json
			.mockResolvedValueOnce({
				value: [
					{ id: "/subscriptions/s1/providers/Microsoft.Consumption/budgets/AI", name: "AI", properties: { category: "Cost", amount: 2000, timeGrain: "Monthly", currentSpend: { amount: 1700, unit: "USD" } } },
					{ id: "/subscriptions/s1/providers/Microsoft.Consumption/budgets/Units", name: "Units", properties: { category: "Usage", amount: 5 } },
				],
				nextLink: "https://evil.example/steal",
			});
		const limits = await azureBudgets("https://management.azure.com", "token", ["s1"], net);
		expect(limits).toEqual([expect.objectContaining({ scopeType: "account", subject: "AI", amount: 2000, spent: 1700, period: "monthly", origin: "budget", originDetail: "s1" })]);
		expect(json).toHaveBeenCalledTimes(1);
	});

	it("AWS: asks DescribeBudgets for the account, signed, and keeps cost budgets only", async () => {
		json.mockResolvedValueOnce({
			Budgets: [
				{ BudgetName: "Bedrock monthly", BudgetType: "COST", TimeUnit: "MONTHLY", BudgetLimit: { Amount: "1500.0", Unit: "USD" }, CalculatedSpend: { ActualSpend: { Amount: "1234.56", Unit: "USD" } } },
				{ BudgetName: "Hours", BudgetType: "USAGE", TimeUnit: "MONTHLY", BudgetLimit: { Amount: "10", Unit: "Hrs" } },
			],
		});
		const limits = await awsBudgets({ accessKeyId: "AKID", secretAccessKey: "s" }, "123456789012", net);
		expect(limits).toEqual([expect.objectContaining({ subject: "Bedrock monthly", amount: 1500, spent: 1234.56, period: "monthly", originDetail: "123456789012" })]);
		const [url, init] = json.mock.calls[0];
		expect(url).toBe("https://budgets.amazonaws.com");
		expect(init.headers["x-amz-target"]).toBe("AWSBudgetServiceGateway.DescribeBudgets");
		expect(init.headers.authorization).toMatch(/\/us-east-1\/budgets\/aws4_request/);
		expect(JSON.parse(init.body)).toMatchObject({ AccountId: "123456789012" });
	});

	it("AWS: refuses an account id that is not 12 digits", async () => {
		await expect(awsBudgets({ accessKeyId: "AKID", secretAccessKey: "s" }, "12345", net)).rejects.toThrow(/12 digits/);
	});
});
