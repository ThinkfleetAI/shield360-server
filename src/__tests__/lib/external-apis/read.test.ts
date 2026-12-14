/**
 * @jest-environment node
 *
 * SHIELD: external APIs — the reads: one row per host (model calls counted
 * once), costs only for a caller who may see them, priced from usage or the
 * project's own prices, the ledger read for the same window, and a part that
 * fails costing only itself.
 */
jest.mock("@/lib/apm/read", () => ({ query: jest.fn() }));
jest.mock("@/lib/external-apis/prices", () => ({ listHostPrices: jest.fn() }));
jest.mock("@/lib/platform/spend/app-cost", () => ({ readAppUsage: jest.fn() }));
jest.mock("@/lib/platform/spend/app-cost-rollup", () => ({ appCostExprs: () => ({ cost: "SpanAttributes['gen_ai.usage.cost']", provider: "SpanAttributes['gen_ai.provider.name']" }) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { query } from "@/lib/apm/read";
import { listHostPrices } from "@/lib/external-apis/prices";
import { mergeHostRows, readExternalApi, readExternalApis, statusCounts } from "@/lib/external-apis/read";
import { readAppUsage } from "@/lib/platform/spend/app-cost";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const now = new Date("2026-11-02T12:00:00Z");
const caller = (over: Record<string, unknown> = {}) => ({ databaseConfigId: "cfg_a", projectId: "proj_a", canSeeCosts: true, canManagePrices: false, ...over });

const stripe = { host: "api.stripe.com", ai: 0, provider: "", calls: "10", errors: "2", latency: [100, 200, 300], statuses: [["200", "402"], ["8", "2"]], services: ["billing", "checkout"], serviceCount: "2", lastSeen: "1762084000000", usage: 0 };
const openaiModel = { host: "api.openai.com", ai: 1, provider: "openai", calls: "10", errors: "0", latency: [900, 950, 990], statuses: [[""], ["10"]], services: ["checkout"], serviceCount: "1", lastSeen: "1762084000000", usage: 0.1 };
const openaiHttp = { ...openaiModel, ai: 0, provider: "", calls: "10", latency: [880, 900, 950], statuses: [["200"], ["10"]], usage: 0 };

beforeEach(() => {
	jest.clearAllMocks();
	mocked(listHostPrices).mockResolvedValue([{ host: "api.stripe.com", price: 0.5, unit: "call", note: "", updatedAt: now.toISOString() }]);
	mocked(readAppUsage).mockResolvedValue([{ app: "checkout", provider: "openai", model: "gpt-4o", vendor: "openai", amount: 0.25, calls: 30, tokens: 10 }]);
});

describe("merging rows", () => {
	it("keeps one row per host, counting a model call once", () => {
		const rows = mergeHostRows([stripe, openaiModel, openaiHttp], 3600);
		expect(rows).toHaveLength(2);
		const ai = rows.find((r) => r.host === "api.openai.com")!;
		expect(ai).toMatchObject({ kind: "ai", provider: "openai", calls: 10, p50: 900, usage: 0.1 });
		// Status codes come from the HTTP span under the model call.
		expect(ai.statusCodes).toEqual([{ code: "200", calls: 10 }]);
		expect(rows.find((r) => r.host === "api.stripe.com")).toMatchObject({ kind: "api", calls: 10, errors: 2, errorRate: 0.2, services: ["billing", "checkout"], serviceCount: 2 });
	});

	it("counts status codes, busiest first, without empty codes", () => {
		expect(statusCounts([["500", "200", ""], ["1", "5", "9"]], [["200"], ["1"]], "junk")).toEqual([
			{ code: "200", calls: 6 },
			{ code: "500", calls: 1 },
		]);
	});
});

describe("the list", () => {
	it("prices AI hosts from usage and others from the project's price, all estimates", async () => {
		mocked(query).mockResolvedValue([stripe, openaiModel, openaiHttp]);
		const data = await readExternalApis(caller(), { range: "1h", service: null, errorsOnly: false }, now);
		expect(listHostPrices).toHaveBeenCalledWith("proj_a");
		expect(mocked(query).mock.calls[0][0]).toBe("cfg_a");
		expect(data.costs).toBe("ok");
		expect(data.hosts.find((h) => h.host === "api.stripe.com")!.cost).toEqual({ amount: 5, basis: "rate", estimated: true, price: 0.5, unit: "call" });
		expect(data.hosts.find((h) => h.host === "api.openai.com")!.cost).toEqual({ amount: 0.1, basis: "usage", estimated: true, vendor: "openai" });
		// The same window's priced usage, to reconcile against.
		expect(data.ledger).toEqual({ amount: 0.25, covered: 0.1 });
		expect(mocked(readAppUsage).mock.calls[0][1]).toEqual({ start: new Date(now.getTime() - 3_600_000), end: now });
	});

	it("reads no cost for a caller who may not see costs", async () => {
		mocked(query).mockResolvedValue([stripe, openaiModel]);
		const data = await readExternalApis(caller({ canSeeCosts: false }), { range: "1h", service: null, errorsOnly: false }, now);
		expect(data.costs).toBe("denied");
		expect(data.ledger).toBeNull();
		expect(data.hosts.every((h) => h.cost === null)).toBe(true);
		expect(listHostPrices).not.toHaveBeenCalled();
		expect(readAppUsage).not.toHaveBeenCalled();
	});

	it("narrows the ledger to the chosen service and keeps hosts with errors when asked", async () => {
		mocked(query).mockResolvedValue([stripe, openaiModel]);
		const data = await readExternalApis(caller(), { range: "24h", service: "checkout", errorsOnly: true }, now);
		expect(data.hosts.map((h) => h.host)).toEqual(["api.stripe.com"]);
		expect(mocked(readAppUsage).mock.calls[0][2]).toEqual({ app: "checkout" });
	});

	it("says when prices or the ledger could not be read, and still lists hosts", async () => {
		mocked(query).mockResolvedValue([stripe, openaiModel]);
		mocked(listHostPrices).mockRejectedValue(new Error("db down"));
		mocked(readAppUsage).mockRejectedValue(new Error("ch down"));
		const data = await readExternalApis(caller(), { range: "1h", service: null, errorsOnly: false }, now);
		expect(data.costs).toBe("error");
		expect(data.partial).toEqual(["ledger"]);
		expect(data.hosts.find((h) => h.host === "api.stripe.com")!.cost).toBeNull();
		expect(data.hosts.find((h) => h.host === "api.openai.com")!.cost?.basis).toBe("usage");
	});
});

describe("one host", () => {
	it("reads series, endpoints, callers, status codes and samples, and a failed part costs only itself", async () => {
		mocked(query).mockImplementation(async (_t: string, q: { sql: string }) => {
			if (q.sql.includes("toStartOfInterval")) throw new Error("timeout");
			if (q.sql.includes("AS endpoint, ") && q.sql.includes("GROUP BY endpoint")) return [{ endpoint: "POST /v1/charges", ai: 0, calls: 10, errors: 2, latency: [1, 2, 3] }];
			if (q.sql.includes("GROUP BY service, status")) {
				return [
					{ service: "billing", status: "200", ai: 0, provider: "", calls: 4, errors: 0, usage: 0 },
					{ service: "billing", status: "402", ai: 0, provider: "", calls: 1, errors: 1, usage: 0 },
					{ service: "checkout", status: "200", ai: 0, provider: "", calls: 5, errors: 1, usage: 0 },
				];
			}
			return [
				{ at: 1, service: "checkout", endpoint: "POST /v1/charges", status: "200", durationMs: 50, error: 0, ai: 0, traceId: "t1", spanId: "s1" },
				{ at: 2, service: "billing", endpoint: "POST /v1/charges", status: "402", durationMs: 20, error: 1, ai: 0, traceId: "t2", spanId: "s2" },
			];
		});
		const d = await readExternalApi(caller(), "api.stripe.com", { range: "1h", service: null }, now);
		expect(d.partial).toEqual(["series"]);
		expect(d.series).toEqual([]);
		expect(d.statusCodes).toEqual([
			{ code: "200", calls: 9 },
			{ code: "402", calls: 1 },
		]);
		expect(d.callers.map((c) => [c.service, c.calls, c.cost?.amount])).toEqual([
			["billing", 5, 2.5],
			["checkout", 5, 2.5],
		]);
		expect(d.cost).toEqual({ amount: 5, basis: "rate", estimated: true, price: 0.5, unit: "call" });
		// Failing calls first.
		expect(d.samples.map((s) => s.spanId)).toEqual(["s2", "s1"]);
	});
});
