/**
 * @jest-environment node
 *
 * SHIELD: Claude Enterprise per-member daily costs from the Analytics API's
 * user cost report. Cents leave as dollars, members are known by their email
 * in lower case, every page is read with the query it was issued for, nothing
 * past data_refreshed_at is stored, and the 31-day / 365-day / 2026-01-01
 * bounds hold. Without an Analytics key the connector reads limits only; with
 * one, a failure of either read is reported beside the other.
 */

jest.mock("@/lib/platform/agent-gateway/http", () => ({ gatewayJson: jest.fn() }));

import { gatewayJson } from "@/lib/platform/agent-gateway/http";
import { centsToDollars, syncClaudeEnterpriseCosts } from "@/lib/platform/spend/sources/claude-analytics";
import { syncClaudeEnterprise } from "@/lib/platform/spend/sources/limit-vendors";

const json = gatewayJson as jest.Mock;
const net = { allowHttp: false, allowPrivateNetwork: false };
const now = new Date("2026-10-15T09:00:00Z");
const window = { start: new Date("2026-10-01T00:00:00Z"), end: new Date("2026-10-16T00:00:00Z") };
const quiet = { pauseMs: 0, now };

const row = (over: Record<string, unknown> = {}) => ({
	actor: { type: "user_actor", user_id: "user_01Jane", email_address: "Jane.Smith@Acme.example", email: "Jane.Smith@Acme.example", name: "Jane Smith", deleted: false },
	amount: "41280.000000",
	list_amount: "51600.000000",
	currency: "USD",
	starting_at: "2026-10-02T00:00:00Z",
	ending_at: "2026-10-03T00:00:00Z",
	product: "claude_code",
	model: "claude-opus-5-5",
	requests: 128,
	cost_type: null,
	token_type: null,
	...over,
});
const page = (data: unknown[], over: Record<string, unknown> = {}) => ({ data, data_refreshed_at: "2026-10-16T00:00:00Z", has_more: false, next_page: null, organization_id: "org_1", ...over });
const queryOf = (call: unknown[]) => new URL(String(call[0])).searchParams;

beforeEach(() => json.mockReset());

describe("centsToDollars", () => {
	it("moves the decimal point on the digits, so large amounts keep their cents", () => {
		expect(centsToDollars("41280.000000")).toBe(412.8);
		expect(centsToDollars("5")).toBe(0.05);
		expect(centsToDollars("123456789012.5")).toBe(1234567890.125);
		expect(centsToDollars("-250")).toBe(-2.5);
		expect(centsToDollars("0.000001")).toBe(0);
		expect(centsToDollars("abc")).toBeNull();
		expect(centsToDollars(null)).toBeNull();
	});
});

describe("the user cost report", () => {
	it("reads daily rows by product and model, in dollars, under the member's lower-case email", async () => {
		json.mockResolvedValueOnce(page([row(), row({ actor: { user_id: "user_02Bo", email_address: null, email: "BO@acme.example" }, amount: "100", product: "chat", model: null, requests: null })]));
		const costs = await syncClaudeEnterpriseCosts("analytics-key", window, { ...quiet, ...net });
		expect(costs).toEqual([
			{ day: "2026-10-02", product: "Claude Enterprise", project: "claude_code", item: "claude-opus-5-5", user: "jane.smith@acme.example", keyId: "", amount: 412.8, currency: "USD", quantity: 128, unit: "requests" },
			{ day: "2026-10-02", product: "Claude Enterprise", project: "chat", item: "chat", user: "bo@acme.example", keyId: "", amount: 1, currency: "USD", quantity: 0, unit: "" },
		]);
		const [url, init] = json.mock.calls[0];
		expect(String(url).startsWith("https://api.anthropic.com/v1/organizations/analytics/user_cost_report?")).toBe(true);
		expect(init.headers).toEqual({ "x-api-key": "analytics-key", "anthropic-version": "2023-06-01" });
		const q = queryOf(json.mock.calls[0]);
		expect(q.get("starting_at")).toBe("2026-10-01T00:00:00.000Z");
		// Never past now.
		expect(q.get("ending_at")).toBe("2026-10-15T09:00:00.000Z");
		expect(q.get("bucket_width")).toBe("1d");
		expect(q.get("limit")).toBe("1000");
		expect(q.getAll("group_by[]")).toEqual(["product", "model"]);
		expect(q.has("page")).toBe(false);
	});

	it("stores a member with no mailbox (deleted or a service account) under the vendor's user id", async () => {
		json.mockResolvedValueOnce(page([row({ actor: { user_id: "user_gone", email_address: null, email: null, deleted: true, name: "Deleted User" } })]));
		const [cost] = await syncClaudeEnterpriseCosts("k", window, quiet);
		expect(cost.user).toBe("user_gone");
	});

	it("follows the cursor with the query unchanged", async () => {
		json.mockResolvedValueOnce(page([row()], { has_more: true, next_page: "cur_2" })).mockResolvedValueOnce(page([row({ starting_at: "2026-10-03T00:00:00Z", ending_at: "2026-10-04T00:00:00Z" })]));
		const costs = await syncClaudeEnterpriseCosts("k", window, quiet);
		expect(costs.map((c) => c.day)).toEqual(["2026-10-02", "2026-10-03"]);
		const [first, second] = json.mock.calls.map(queryOf);
		expect(second.get("page")).toBe("cur_2");
		second.delete("page");
		expect(second.toString()).toBe(first.toString());
	});

	it("re-reads up to the last whole day before data_refreshed_at, and never stores a row past it", async () => {
		json
			// The watermark sits inside the range: the tail after it is incomplete.
			.mockResolvedValueOnce(page([row({ starting_at: "2026-10-14T00:00:00Z", ending_at: "2026-10-15T00:00:00Z" })], { data_refreshed_at: "2026-10-14T20:00:00Z" }))
			.mockResolvedValueOnce(
				page([row({ starting_at: "2026-10-13T00:00:00Z", ending_at: "2026-10-14T00:00:00Z" }), row({ starting_at: "2026-10-14T00:00:00Z", ending_at: "2026-10-15T00:00:00Z" })], {
					data_refreshed_at: "2026-10-14T20:00:00Z",
				})
			);
		const costs = await syncClaudeEnterpriseCosts("k", window, quiet);
		expect(json).toHaveBeenCalledTimes(2);
		const second = queryOf(json.mock.calls[1]);
		expect(second.get("ending_at")).toBe("2026-10-14T00:00:00.000Z");
		expect(second.has("page")).toBe(false);
		// The 14th ends after the watermark: left for the next sync.
		expect(costs.map((c) => c.day)).toEqual(["2026-10-13"]);
	});

	it("stores nothing while no export covers the range", async () => {
		json.mockResolvedValueOnce(page([], { data_refreshed_at: null }));
		expect(await syncClaudeEnterpriseCosts("k", window, quiet)).toEqual([]);
	});

	it("restarts a part from its first page when a cursor expires (HTTP 410)", async () => {
		const expired = Object.assign(new Error("HTTP 410: cursor expired"), { status: 410 });
		json
			.mockResolvedValueOnce(page([row()], { has_more: true, next_page: "cur_2" }))
			.mockRejectedValueOnce(expired)
			.mockResolvedValueOnce(page([row()]));
		const costs = await syncClaudeEnterpriseCosts("k", window, quiet);
		expect(costs).toHaveLength(1);
		expect(queryOf(json.mock.calls[2]).has("page")).toBe(false);
	});

	it("paces its requests and waits out a rate limit (HTTP 429)", async () => {
		const sleep = jest.fn(async () => undefined);
		json
			.mockRejectedValueOnce(Object.assign(new Error("HTTP 429: rate limited"), { status: 429 }))
			.mockResolvedValueOnce(page([row()], { has_more: true, next_page: "cur_2" }))
			.mockResolvedValueOnce(page([]));
		const costs = await syncClaudeEnterpriseCosts("k", window, { now, sleep, pauseMs: 1100, retryMs: 61_000 });
		expect(costs).toHaveLength(1);
		expect(sleep.mock.calls.map((c) => (c as unknown[])[0])).toEqual([61_000, 1100, 1100]);
	});

	it("reads in parts of at most 31 days, from 2026-01-01 and no more than 365 days back", async () => {
		json.mockResolvedValue(page([]));
		await syncClaudeEnterpriseCosts("k", { start: new Date("2025-06-01T00:00:00Z"), end: new Date("2026-03-01T00:00:00Z") }, { pauseMs: 0, now: new Date("2026-03-01T00:00:00Z") });
		const ranges = json.mock.calls.map(queryOf).map((q) => [q.get("starting_at")!.slice(0, 10), q.get("ending_at")!.slice(0, 10)]);
		expect(ranges).toEqual([
			["2026-01-01", "2026-02-01"],
			["2026-02-01", "2026-03-01"],
		]);
		json.mockClear();
		await syncClaudeEnterpriseCosts("k", { start: new Date("2026-01-01T00:00:00Z"), end: new Date("2027-06-02T00:00:00Z") }, { pauseMs: 0, now: new Date("2027-06-01T12:00:00Z") });
		expect(queryOf(json.mock.calls[0]).get("starting_at")).toBe("2026-06-02T00:00:00.000Z");
		for (const q of json.mock.calls.map(queryOf)) expect(Date.parse(q.get("ending_at")!) - Date.parse(q.get("starting_at")!)).toBeLessThanOrEqual(31 * 86_400_000);
	});

	it("names the key it needs when the vendor refuses it", async () => {
		json.mockRejectedValueOnce(Object.assign(new Error("HTTP 401: invalid x-api-key"), { status: 401 }));
		await expect(syncClaudeEnterpriseCosts("k", window, quiet)).rejects.toThrow(/Analytics API key with read:analytics/);
	});
});

describe("the Claude Enterprise connector", () => {
	const limit = { scope: { type: "user", user_id: "user_01Jane" }, actor: { user_id: "user_01Jane", email_address: "jane@acme.example" }, amount: "50000", currency: "USD", period: "monthly", source: { type: "user" } };
	const byUrl = (handlers: { limits?: () => unknown; costs?: () => unknown }) =>
		json.mockImplementation(async (url: string) => {
			const handler = url.includes("/spend_limits/") ? handlers.limits : handlers.costs;
			if (!handler) throw new Error(`unexpected ${url}`);
			return handler();
		});

	it("without an Analytics key reads limits only, as before, and says no costs were read", async () => {
		byUrl({ limits: () => ({ data: [limit], next_page: null }) });
		const result = await syncClaudeEnterprise("admin-key", { ...net, now, window });
		expect(json).toHaveBeenCalledTimes(1);
		expect(result).toMatchObject({ costs: [], costsSkipped: true, limits: [expect.objectContaining({ amount: 500 })] });
		// Still fails the run on a refused admin key, as before.
		json.mockReset();
		byUrl({ limits: () => Promise.reject(new Error("HTTP 403: forbidden")) });
		await expect(syncClaudeEnterprise("admin-key", { ...net, window })).rejects.toThrow(/read:spend_limits/);
	});

	it("with one reads limits and costs, each with its own key", async () => {
		byUrl({ limits: () => ({ data: [limit], next_page: null }), costs: () => page([row()]) });
		const result = await syncClaudeEnterprise("admin-key", { ...net, now, window, analyticsKey: "analytics-key", analytics: { pauseMs: 0 } });
		expect(result.costs).toHaveLength(1);
		expect(result.limits).toHaveLength(1);
		expect(result.costsSkipped).toBeUndefined();
		const keys = json.mock.calls.map(([url, init]) => [String(url).includes("analytics") ? "costs" : "limits", init.headers["x-api-key"]]);
		expect(keys).toEqual(expect.arrayContaining([["limits", "admin-key"], ["costs", "analytics-key"]]));
	});

	it("reports a failed cost read beside the limits, and a failed limit read beside the costs", async () => {
		byUrl({ limits: () => ({ data: [limit], next_page: null }), costs: () => Promise.reject(new Error("HTTP 401: invalid")) });
		const costsFailed = await syncClaudeEnterprise("admin-key", { ...net, now, window, analyticsKey: "bad", analytics: { pauseMs: 0 } });
		expect(costsFailed.limits).toHaveLength(1);
		expect(costsFailed.costsError).toMatch(/read:analytics.*HTTP 401/);

		json.mockReset();
		byUrl({ limits: () => Promise.reject(new Error("HTTP 403: forbidden")), costs: () => page([row()]) });
		const limitsFailed = await syncClaudeEnterprise("admin-key", { ...net, now, window, analyticsKey: "k", analytics: { pauseMs: 0 } });
		expect(limitsFailed.costs).toHaveLength(1);
		expect(limitsFailed.limits).toBeUndefined();
		expect(limitsFailed.limitsError).toMatch(/read:spend_limits/);
	});

	it("fails the run only when both reads fail", async () => {
		byUrl({ limits: () => Promise.reject(new Error("HTTP 403: forbidden")), costs: () => Promise.reject(new Error("HTTP 401: invalid")) });
		await expect(syncClaudeEnterprise("admin-key", { ...net, now, window, analyticsKey: "k", analytics: { pauseMs: 0 } })).rejects.toThrow(/read:spend_limits.*read:analytics/);
	});
});
