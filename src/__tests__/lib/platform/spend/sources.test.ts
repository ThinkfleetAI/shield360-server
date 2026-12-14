/**
 * @jest-environment node
 */

jest.mock("@/lib/platform/agent-gateway/http", () => ({ gatewayJson: jest.fn() }));

import { gatewayJson } from "@/lib/platform/agent-gateway/http";
import { openAIKeyGroupingStart, syncAnthropicCosts, syncOpenAICosts } from "@/lib/platform/spend/sources/api-vendors";
import { mergeCostRows } from "@/lib/platform/spend/types";
import { signAws, syncAzureAI, syncBedrock } from "@/lib/platform/spend/sources/cloud";
import { syncCopilot, syncCursor } from "@/lib/platform/spend/sources/seat-vendors";
import { seatCostRows } from "@/lib/platform/spend/types";

const json = gatewayJson as jest.Mock;
const net = { allowHttp: false, allowPrivateNetwork: false };
// OpenAI requests are paced and a 429 waits before the retry; not in a test.
process.env.OPENAI_COSTS_PACE_MS = "0";
process.env.OPENAI_COSTS_RETRY_MS = "0";
const window = { start: new Date("2026-09-01T00:00:00Z"), end: new Date("2026-09-03T00:00:00Z") };

beforeEach(() => json.mockReset());

describe("AWS request signing", () => {
	it("matches botocore's SigV4 signature for the same request", () => {
		// Reference computed with botocore's SigV4Auth, which signed at
		// 2026-09-18T18:20:09Z, using the example key pair from AWS's documentation.
		const headers = signAws(
			{ accessKeyId: "AKIDEXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY" },
			{
				host: "ce.us-east-1.amazonaws.com",
				region: "us-east-1",
				service: "ce",
				target: "AWSInsightsIndexService.GetCostAndUsage",
				body: '{"TimePeriod":{"Start":"2026-09-01","End":"2026-09-18"}}',
			},
			new Date("2026-09-18T18:20:09Z")
		);
		expect(headers.authorization).toBe(
			"AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20260918/us-east-1/ce/aws4_request, SignedHeaders=content-type;host;x-amz-date;x-amz-target, Signature=ef9292d11ec0356cc10c7caa2c1183a2057bc2670e8feae9de6e230092d18c04"
		);
	});

	it("asks Cost Explorer only for the Bedrock services, by SERVICE in the request", async () => {
		json
			.mockResolvedValueOnce({
				DimensionValues: [
					{ Value: "Amazon Bedrock" },
					{ Value: "Claude 3.5 Sonnet (Amazon Bedrock Edition)" },
					{ Value: "Amazon Bedrock Agents Marketplace" },
				],
			})
			.mockResolvedValueOnce({
				ResultsByTime: [
					{
						TimePeriod: { Start: "2026-09-01" },
						Groups: [
							{ Keys: ["Amazon Bedrock", "USE1-Claude-Input"], Metrics: { UnblendedCost: { Amount: "12.5", Unit: "USD" } } },
							{ Keys: ["Claude 3.5 Sonnet (Amazon Bedrock Edition)", "Marketplace"], Metrics: { UnblendedCost: { Amount: "3", Unit: "USD" } } },
						],
					},
				],
			});
		const { costs } = await syncBedrock({ accessKeyId: "AKID", secretAccessKey: "s" }, window, net);
		expect(costs.map((c) => [c.project, c.amount])).toEqual([
			["Amazon Bedrock", 12.5],
			["Claude 3.5 Sonnet (Amazon Bedrock Edition)", 3],
		]);
		const [lookup, query] = json.mock.calls;
		expect(lookup[1].headers["x-amz-target"]).toBe("AWSInsightsIndexService.GetDimensionValues");
		expect(JSON.parse(lookup[1].body)).toMatchObject({ Dimension: "SERVICE", SearchString: "Bedrock" });
		expect(query[1].headers["x-amz-target"]).toBe("AWSInsightsIndexService.GetCostAndUsage");
		expect(JSON.parse(query[1].body).Filter).toEqual({
			Dimensions: {
				Key: "SERVICE",
				Values: ["Amazon Bedrock", "Amazon Bedrock Agents Marketplace", "Claude 3.5 Sonnet (Amazon Bedrock Edition)"],
			},
		});
	});

	it("reads nothing more when the window has no Bedrock service", async () => {
		json.mockResolvedValueOnce({ DimensionValues: [] });
		const { costs } = await syncBedrock({ accessKeyId: "AKID", secretAccessKey: "s" }, window, net);
		expect(costs).toEqual([]);
		expect(json).toHaveBeenCalledTimes(1);
	});

	it("still syncs a key without ce:GetDimensionValues, keeping only Bedrock services", async () => {
		json.mockRejectedValueOnce(new Error("HTTP 400: AccessDeniedException: not authorized to perform ce:GetDimensionValues"));
		json.mockResolvedValueOnce({
			ResultsByTime: [
				{
					TimePeriod: { Start: "2026-09-01" },
					Groups: [
						{ Keys: ["Amazon Bedrock", "USE1-Claude-Input"], Metrics: { UnblendedCost: { Amount: "12.5", Unit: "USD" } } },
						{ Keys: ["Claude 3.5 Sonnet (Amazon Bedrock Edition)", "Marketplace"], Metrics: { UnblendedCost: { Amount: "3", Unit: "USD" } } },
						{ Keys: ["Amazon EC2", "BoxUsage"], Metrics: { UnblendedCost: { Amount: "99", Unit: "USD" } } },
					],
				},
			],
		});
		const { costs } = await syncBedrock({ accessKeyId: "AKID", secretAccessKey: "s" }, window, net);
		expect(costs.map((c) => [c.project, c.amount])).toEqual([
			["Amazon Bedrock", 12.5],
			["Claude 3.5 Sonnet (Amazon Bedrock Edition)", 3],
		]);
		expect(JSON.parse(json.mock.calls[1][1].body).Filter).toBeUndefined();
	});
});

describe("API vendors", () => {
	/** Answers by URL: these connectors now call several endpoints per vendor. */
	const routes = (map: Record<string, unknown>) =>
		json.mockImplementation(async (url: string) => {
			const found = Object.entries(map).find(([part]) => String(url).includes(part));
			if (!found) throw new Error(`no stub for ${url}`);
			return found[1];
		});

	it("OpenAI: names projects, follows pages and says which key spent it", async () => {
		const pages = [
			{
				data: [{ start_time: 1788220800, results: [{ amount: { value: 4.2, currency: "usd" }, line_item: "gpt-5, input", project_id: "proj_1", api_key_id: "key_abc" }] }],
				has_more: true,
				next_page: "p2",
			},
			{ data: [{ start_time: 1788307200, results: [{ amount: { value: 0 } }] }], has_more: false },
		];
		json.mockImplementation(async (url: string) => {
			const text = String(url);
			if (text.includes("/organization/projects/")) {
				return { data: [{ id: "key_abc", name: "support bot", redacted_value: "sk-" + "abc...WXYZ", owner: { type: "user", user: { email: "ana@acme.test", name: "Ana" } } }] };
			}
			if (text.includes("/organization/projects")) return { data: [{ id: "proj_1", name: "Support bot" }] };
			if (text.includes("/organization/costs")) return pages.shift();
			throw new Error(`no stub for ${text}`);
		});
		const { costs, keys } = await syncOpenAICosts("sk-admin", window, net);
		expect(costs).toEqual([
			expect.objectContaining({ day: "2026-09-01", product: "OpenAI API", project: "Support bot", item: "gpt-5, input", amount: 4.2, currency: "USD", keyId: "key_abc" }),
		]);
		expect(keys).toEqual([
			expect.objectContaining({ keyId: "key_abc", hint: "sk-" + "abc...WXYZ", ownerEmail: "ana@acme.test", project: "Support bot" }),
		]);
		const costCalls = json.mock.calls.map(([url]: [string]) => String(url)).filter((url: string) => url.includes("/organization/costs"));
		expect(costCalls[0]).toContain("group_by=api_key_id");
		expect(costCalls[1]).toContain("page=p2");
		// The biggest page OpenAI allows: a backfill is a dozen requests, not sixty.
		expect(costCalls[0]).toContain("limit=180");
	});

	it("OpenAI: waits out a rate limit and asks again instead of failing the sync", async () => {
		let costCalls = 0;
		json.mockImplementation(async (url: string) => {
			const text = String(url);
			if (text.includes("/organization/projects")) return { data: [] };
			if (text.includes("/organization/costs")) {
				costCalls += 1;
				if (costCalls === 1) {
					throw Object.assign(new Error("HTTP 429: You've exceeded the 30 request(s) every 1 minute(s) rate limit"), { status: 429 });
				}
				return { data: [{ start_time: 1788220800, results: [{ amount: { value: 1, currency: "usd" }, api_key_id: "k" }] }], has_more: false };
			}
			throw new Error(`no stub for ${text}`);
		});
		const { costs } = await syncOpenAICosts("sk-admin", window, net);
		expect(costs).toHaveLength(1);
		expect(costCalls).toBe(2);
	});

	it("OpenAI: a second rate limit in a row is an error, said plainly", async () => {
		json.mockImplementation(async (url: string) => {
			if (String(url).includes("/organization/projects")) return { data: [] };
			throw Object.assign(new Error("HTTP 429: slow down"), { status: 429 });
		});
		await expect(syncOpenAICosts("sk-admin", window, net)).rejects.toThrow(/needs an admin key.*429/);
	});

	it("OpenAI: a backfill from before key grouping existed reads the early years without keys and the rest with them", async () => {
		// What OpenAI returns for group_by=api_key_id before the date it names.
		const refusal = new Error(
			'HTTP 400: { "error": { "message": "group_by=api_key_id is not available for this time range. Try a start_time on or after 1763596800.", "type": "invalid_request_error", "param": "start_time" } }'
		);
		expect(openAIKeyGroupingStart(refusal.message)?.toISOString()).toBe("2025-11-20T00:00:00.000Z");
		expect(openAIKeyGroupingStart("HTTP 401: unauthorized")).toBeNull();

		const backfill = { start: new Date("2020-06-01T00:00:00Z"), end: new Date("2026-09-25T00:00:00Z") };
		const costCalls: string[] = [];
		json.mockImplementation(async (url: string) => {
			const text = String(url);
			if (text.includes("/organization/projects/")) return { data: [] };
			if (text.includes("/organization/projects")) return { data: [{ id: "proj_1", name: "Support bot" }] };
			if (text.includes("/organization/costs")) {
				costCalls.push(text);
				const params = new URL(text).searchParams;
				const byKey = params.getAll("group_by").includes("api_key_id");
				if (byKey && params.get("start_time") === "1590969600") throw refusal;
				return {
					data: [{ start_time: Number(params.get("start_time")), results: [{ amount: { value: 1, currency: "usd" }, line_item: "gpt-5, input", project_id: "proj_1", api_key_id: byKey ? "key_abc" : null }] }],
					has_more: false,
				};
			}
			throw new Error(`no stub for ${text}`);
		});
		const { costs } = await syncOpenAICosts("sk-admin", backfill, net);
		expect(costCalls).toHaveLength(3);
		const early = new URL(costCalls[1]).searchParams;
		expect(early.getAll("group_by")).toEqual(["project_id", "line_item"]);
		expect(early.get("start_time")).toBe("1590969600");
		expect(early.get("end_time")).toBe("1763596800");
		const recent = new URL(costCalls[2]).searchParams;
		expect(recent.getAll("group_by")).toContain("api_key_id");
		expect(recent.get("start_time")).toBe("1763596800");
		expect(costs).toEqual([
			expect.objectContaining({ day: "2020-06-01", keyId: "", amount: 1 }),
			expect.objectContaining({ day: "2025-11-20", keyId: "key_abc", amount: 1 }),
		]);
	});

	it("OpenAI: any other refusal is still an error", async () => {
		json.mockImplementation(async (url: string) => {
			const text = String(url);
			if (text.includes("/organization/projects")) return { data: [] };
			throw new Error("HTTP 401: { \"error\": { \"message\": \"Incorrect API key\" } }");
		});
		await expect(syncOpenAICosts("sk-admin", window, net)).rejects.toThrow(/needs an admin key/);
	});

	it("Anthropic: turns cents into dollars, names workspaces and divides a day between keys", async () => {
		routes({
			"/organizations/workspaces": { data: [{ id: "wrk_1", name: "Research" }] },
			"/organizations/usage_report/messages": {
				data: [
					{
						starting_at: "2026-09-01T00:00:00Z",
						results: [
							{ api_key_id: "apikey_1", model: "claude-opus-5", uncached_input_tokens: 300, output_tokens: 0 },
							{ api_key_id: "apikey_2", model: "claude-opus-5", uncached_input_tokens: 100, output_tokens: 0 },
						],
					},
				],
				has_more: false,
			},
			"/organizations/api_keys": {
				data: [{ id: "apikey_1", name: "app", partial_key_hint: "sk-ant-api03-" + "tPF...iAAA", status: "active", scope: { type: "workspace", workspace_id: "wrk_1" } }],
				has_more: false,
			},
			"/organizations/cost_report": {
				data: [{ starting_at: "2026-09-01T00:00:00Z", results: [{ amount: "1234.5", currency: "USD", workspace_id: "wrk_1", model: "claude-opus-5" }] }],
				has_more: false,
			},
		});
		const { costs, keys } = await syncAnthropicCosts("sk-ant-admin", window, net);
		// $12.345 split 3:1 by tokens, and the parts still add up to the bill.
		expect(costs.map((c) => [c.keyId, c.amount])).toEqual([
			["apikey_1", 9.25875],
			["apikey_2", 3.08625],
		]);
		expect(costs.reduce((sum, c) => sum + c.amount, 0)).toBeCloseTo(12.345, 6);
		expect(costs[0]).toMatchObject({ project: "Research", item: "claude-opus-5" });
		expect(keys).toEqual([expect.objectContaining({ keyId: "apikey_1", hint: "sk-ant-api03-" + "tPF...iAAA", project: "Research" })]);
	});

	// SHIELD: the cost report has a line per model for input, output, cache reads
	// and cache writes. Each is labelled with the model and split between keys,
	// so several rows share a day, model and key. They must add up, not collapse
	// to one: that lost ~98% of a real bill.
	it("Anthropic: every line of a model's day counts once its rows are merged", async () => {
		routes({
			"/organizations/workspaces": { data: [] },
			"/organizations/usage_report/messages": {
				data: [
					{
						starting_at: "2026-09-19T00:00:00Z",
						results: [
							{ api_key_id: "apikey_dashful", model: "claude-opus-5", uncached_input_tokens: 900, output_tokens: 0 },
							{ api_key_id: "apikey_other", model: "claude-opus-5", uncached_input_tokens: 100, output_tokens: 0 },
						],
					},
				],
				has_more: false,
			},
			"/organizations/api_keys": { data: [], has_more: false },
			"/organizations/cost_report": {
				data: [
					{
						starting_at: "2026-09-19T00:00:00Z",
						results: [
							{ amount: "2203.0625", currency: "USD", model: "claude-opus-5", description: "Claude Opus 5 Usage - Input Tokens", cost_type: "tokens" },
							{ amount: "578.7675", currency: "USD", model: "claude-opus-5", description: "Claude Opus 5 Usage - Output Tokens", cost_type: "tokens" },
							{ amount: "160.48", currency: "USD", model: "claude-opus-5", description: "Claude Opus 5 Usage - Input Tokens, Cache Hit", cost_type: "tokens" },
						],
					},
				],
				has_more: false,
			},
		});
		const { costs } = await syncAnthropicCosts("sk-ant-admin", window, net);
		const merged = mergeCostRows(costs);
		// Two rows, one per key, carrying the whole $29.4231 between them.
		expect(merged).toHaveLength(2);
		expect(merged.reduce((sum, c) => sum + c.amount, 0)).toBeCloseTo(29.423100, 6);
		const byKey = Object.fromEntries(merged.map((c) => [c.keyId, c.amount]));
		expect(byKey.apikey_dashful).toBeCloseTo(29.4231 * 0.9, 4);
		expect(byKey.apikey_other).toBeCloseTo(29.4231 * 0.1, 4);
	});

	it("Anthropic: a cost stays whole when usage cannot be read", async () => {
		routes({
			"/organizations/workspaces": { data: [] },
			"/organizations/usage_report/messages": Promise.reject(new Error("403")),
			"/organizations/api_keys": { data: [], has_more: false },
			"/organizations/cost_report": {
				data: [{ starting_at: "2026-09-01T00:00:00Z", results: [{ amount: "500", currency: "USD", model: "claude-haiku-4-5" }] }],
				has_more: false,
			},
		});
		const { costs } = await syncAnthropicCosts("sk-ant-admin", window, net);
		expect(costs).toEqual([expect.objectContaining({ amount: 5, keyId: "" })]);
	});
});

describe("seat vendors", () => {
	it("Copilot: seats at list price by plan, with last activity", async () => {
		json.mockResolvedValueOnce({
			total_seats: 2,
			seats: [
				{ plan_type: "business", created_at: "2026-01-01T00:00:00Z", last_activity_at: "2026-09-01T10:00:00Z", assignee: { login: "rrader" } },
				{ plan_type: "enterprise", created_at: "2026-01-01T00:00:00Z", last_activity_at: null, assignee: { login: "idle-dev" } },
			],
		});
		const { seats, costs } = await syncCopilot("contoso", "t", window, net);
		expect(seats.map((s) => [s.user, s.product, s.monthlyCost, s.lastActiveAt])).toEqual([
			["rrader", "Copilot Business", 19, "2026-09-01T10:00:00Z"],
			["idle-dev", "Copilot Enterprise", 39, null],
		]);
		// Two days of September, each 1/30 of the month's seat price.
		expect(costs.reduce((sum, c) => sum + c.amount, 0)).toBeCloseTo(((19 + 39) / 30) * 2, 6);
	});

	it("Copilot: refuses an organization name that could change the request path", async () => {
		await expect(syncCopilot("../users", "t", window, net)).rejects.toThrow(/organization/);
		expect(json).not.toHaveBeenCalled();
	});

	it("Cursor: seats, last active day, and usage beyond the included requests per member", async () => {
		json
			.mockResolvedValueOnce({ teamMembers: [{ email: "ryan@contoso.com", name: "Ryan" }, { email: "idle@contoso.com" }] })
			.mockResolvedValueOnce({ teamMemberSpend: [{ email: "ryan@contoso.com", spendCents: 2350, fastPremiumRequests: 120 }], subscriptionCycleStart: Date.parse("2026-09-01") })
			.mockResolvedValueOnce({ data: [{ date: Date.parse("2026-09-02"), email: "ryan@contoso.com", isActive: true }] });
		const { seats, costs } = await syncCursor("key", window, net);
		expect(seats.find((s) => s.user === "ryan@contoso.com")?.lastActiveAt).toBe("2026-09-02T00:00:00.000Z");
		expect(seats.find((s) => s.user === "idle@contoso.com")?.lastActiveAt).toBeNull();
		expect(costs.find((c) => c.product === "Cursor usage")).toMatchObject({ user: "ryan@contoso.com", amount: 23.5, quantity: 120 });
	});
});

describe("seat cost rows", () => {
	it("start from the day a seat was assigned", () => {
		const rows = seatCostRows(
			[{ product: "X", user: "a", displayName: "", plan: "", monthlyCost: 30, currency: "USD", assignedAt: "2026-09-02T00:00:00Z", lastActiveAt: null }],
			window
		);
		expect(rows.map((r) => [r.day, r.amount])).toEqual([["2026-09-02", 1]]);
	});
});

describe("full history", () => {
	const years = { start: new Date("2019-01-01T00:00:00Z"), end: new Date("2026-09-19T00:00:00Z") };

	const costCalls = () => json.mock.calls.filter((c) => c[1].headers["x-amz-target"] === "AWSInsightsIndexService.GetCostAndUsage");

	it("Bedrock: falls back to what Cost Explorer keeps when the full range is refused", async () => {
		json
			.mockResolvedValueOnce({ DimensionValues: [{ Value: "Amazon Bedrock" }] })
			.mockRejectedValueOnce(new Error("HTTP 400: ValidationException: start date is too old for historical data"))
			.mockResolvedValueOnce({ DimensionValues: [{ Value: "Amazon Bedrock" }] })
			.mockResolvedValueOnce({ ResultsByTime: [{ TimePeriod: { Start: "2023-09-01" }, Groups: [{ Keys: ["Amazon Bedrock", "x"], Metrics: { UnblendedCost: { Amount: "5", Unit: "USD" } } }] }] });
		const { costs } = await syncBedrock({ accessKeyId: "AKID", secretAccessKey: "s" }, years, net);
		expect(costs).toHaveLength(1);
		const second = JSON.parse(costCalls()[1][1].body);
		expect(second.TimePeriod.Start).toBe("2023-08-01"); // 37 months before the end, from the first of the month
	});

	it("Bedrock: does not retry a failure that is not about the date range", async () => {
		json
			.mockResolvedValueOnce({ DimensionValues: [{ Value: "Amazon Bedrock" }] })
			.mockRejectedValueOnce(new Error("HTTP 403: AccessDeniedException"));
		await expect(syncBedrock({ accessKeyId: "AKID", secretAccessKey: "s" }, years, net)).rejects.toThrow(/AccessDenied/);
		expect(costCalls()).toHaveLength(1);
	});

	it("Azure: reads a year at a time, newest first, and stops at the first empty year", async () => {
		const page = (rows: unknown[][]) => ({ properties: { columns: [{ name: "Cost" }, { name: "UsageDate" }, { name: "Currency" }], rows, nextLink: null } });
		json
			.mockResolvedValueOnce({ access_token: "t" })
			.mockResolvedValueOnce(page([[10, 20260801, "USD"]]))
			.mockResolvedValueOnce(page([[4, 20250101, "USD"]]))
			.mockResolvedValueOnce(page([]));
		const { costs } = await syncAzureAI({ tenantId: "t", clientId: "c", clientSecret: "s" }, ["11111111-2222-3333-4444-555555555555"], years, net);
		expect(costs.map((c) => c.day)).toEqual(["2026-08-01", "2025-01-01"]);
		expect(json).toHaveBeenCalledTimes(4); // token + three years, the third empty
		const spans = json.mock.calls.slice(1).map((c) => JSON.parse(c[1].body).timePeriod);
		for (const span of spans) expect(Date.parse(span.to) - Date.parse(span.from)).toBeLessThanOrEqual(365 * 86_400_000);
	});
});
