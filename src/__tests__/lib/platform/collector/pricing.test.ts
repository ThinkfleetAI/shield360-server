/**
 * @jest-environment node
 */
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn() }));

import { connectorDataCollector } from "@/lib/platform/common";
import {
	loadModelPrices,
	matchModelPrice,
	normalizeProviderHint,
	preferPrice,
	type ModelPrice,
} from "@/lib/platform/collector/pricing";

const price = (over: Partial<ModelPrice>): ModelPrice => ({
	modelId: "claude-opus-4-6",
	provider: "anthropic",
	input: 5,
	output: 25,
	cacheRead: 0.5,
	cacheWrite: 6.25,
	source: "litellm",
	overridden: false,
	updatedAt: "2026-09-01 00:00:00",
	...over,
});

describe("matchModelPrice", () => {
	it("bills with the negotiated rate when a person overrode the list price", () => {
		const list = price({});
		const negotiated = price({ input: 4, output: 20, overridden: true });
		expect(matchModelPrice("claude-opus-4-6", [list, negotiated]).price).toBe(negotiated);
		expect(matchModelPrice("claude-opus-4-6", [negotiated, list]).price).toBe(negotiated);
	});

	it("does not pick the higher price, or the lower one, when nobody overrode anything", () => {
		const older = price({ input: 15, output: 75, updatedAt: "2026-01-01 00:00:00" });
		const newer = price({ input: 5, output: 25, updatedAt: "2026-09-01 00:00:00" });
		expect(matchModelPrice("claude-opus-4-6", [older, newer]).price).toBe(newer);
		const cheaperButOlder = price({ input: 1, output: 2, updatedAt: "2026-01-01 00:00:00" });
		expect(matchModelPrice("claude-opus-4-6", [cheaperButOlder, newer]).price).toBe(newer);
	});

	it("prefers the row for the provider the span names", () => {
		const direct = price({ provider: "anthropic", input: 5 });
		const bedrock = price({ provider: "bedrock", input: 6 });
		expect(matchModelPrice("claude-opus-4-6", [direct, bedrock], "aws.bedrock").price).toBe(bedrock);
		expect(matchModelPrice("claude-opus-4-6", [direct, bedrock], "anthropic").price).toBe(direct);
	});

	it("falls back to every provider when the hint matches no row", () => {
		const direct = price({ provider: "anthropic" });
		expect(matchModelPrice("claude-opus-4-6", [direct], "azure").price).toBe(direct);
	});

	it("ranks a manual row above the gateway, the list and the seed", () => {
		const seed = price({ source: "seed", updatedAt: "2026-09-09 00:00:00" });
		const list = price({ source: "litellm", updatedAt: "2026-09-09 00:00:00" });
		const gateway = price({ source: "gateway", updatedAt: "2026-09-09 00:00:00" });
		const manual = price({ source: "manual", updatedAt: "2026-01-01 00:00:00" });
		expect(matchModelPrice("claude-opus-4-6", [seed, list, gateway, manual]).price).toBe(manual);
		expect(matchModelPrice("claude-opus-4-6", [seed, list, gateway]).price).toBe(gateway);
		expect(matchModelPrice("claude-opus-4-6", [seed, list]).price).toBe(list);
	});

	// Opus 5.5 costs less than Opus 4.7 and Sonnet 5 less than Sonnet 4.6: a
	// versioned release with no row of its own is unpriced, never priced at
	// an older generation's rate.
	it("never prices a versioned release at another version's rate", () => {
		const list = price({ modelId: "claude-opus-4-7" });
		const negotiated = price({ modelId: "claude-opus-4-7", input: 4, overridden: true });
		expect(matchModelPrice("claude-opus-5-5", [list, negotiated])).toEqual({ price: null, basis: "unpriced" });
		expect(matchModelPrice("claude-opus-5", [price({ modelId: "claude-opus-5-5" })])).toEqual({ price: null, basis: "unpriced" });
		expect(matchModelPrice("claude-sonnet-5", [price({ modelId: "claude-sonnet-4-6" })]).basis).toBe("unpriced");
		expect(matchModelPrice("claude-fable-5-1", [price({ modelId: "claude-fable-5" })]).basis).toBe("unpriced");
		expect(matchModelPrice("gpt-5-6-sol", [price({ modelId: "gpt-5.5", provider: "openai" })]).basis).toBe("unpriced");
	});

	it("matches the same version written differently, and an unversioned name to the newest, with the same preference", () => {
		const list = price({ modelId: "claude-opus-4-7" });
		const negotiated = price({ modelId: "claude-opus-4-7", input: 4, overridden: true });
		const older = price({ modelId: "claude-opus-4-1", input: 15 });
		// Dated snapshots and dotted names normalise to the same id: exact.
		expect(matchModelPrice("claude-opus-4.7-20261001", [older, list]).basis).toBe("exact");
		const match = matchModelPrice("claude-opus", [older, list, negotiated]);
		expect(match.basis).toBe("family");
		expect(match.matchedModel).toBe("claude-opus-4-7");
		expect(match.price).toBe(negotiated);
	});

	// Reasoning effort is a request setting, not a different price; the hook
	// and the enrich processor normalise the same way.
	it("matches a model id carrying a reasoning-effort suffix exactly", () => {
		const sol = price({ modelId: "gpt-5.6-sol", provider: "openai", input: 4 });
		expect(matchModelPrice("gpt-5.6-sol-medium", [sol]).basis).toBe("exact");
		expect(matchModelPrice("gpt-5.6-sol-xhigh", [sol]).basis).toBe("exact");
	});

	it("still says unpriced when nothing matches", () => {
		expect(matchModelPrice("mystery-9", [price({})])).toEqual({ price: null, basis: "unpriced" });
	});
});

describe("preferPrice and normalizeProviderHint", () => {
	it("orders overridden first, then by source, then by recency", () => {
		const rows = [
			price({ modelId: "a", source: "seed", updatedAt: "2026-09-09 00:00:00" }),
			price({ modelId: "b", source: "manual", updatedAt: "2026-01-01 00:00:00" }),
			price({ modelId: "c", source: "litellm", overridden: true, updatedAt: "2025-01-01 00:00:00" }),
			price({ modelId: "d", source: "manual", updatedAt: "2026-05-01 00:00:00" }),
		];
		expect([...rows].sort(preferPrice).map((r) => r.modelId)).toEqual(["c", "d", "b", "a"]);
	});

	it("reads the loose provider names telemetry uses", () => {
		expect(normalizeProviderHint("google_genai")).toBe("google");
		expect(normalizeProviderHint("AWS.Bedrock")).toBe("bedrock");
		expect(normalizeProviderHint("azure_ai")).toBe("azure");
		expect(normalizeProviderHint("openai")).toBe("openai");
		expect(normalizeProviderHint(undefined)).toBe("");
	});
});

describe("loadModelPrices", () => {
	beforeEach(() => jest.resetAllMocks());

	it("reads every priced row with its provenance, without collapsing providers", async () => {
		(connectorDataCollector as jest.Mock).mockResolvedValue({
			data: [
				{ provider: "anthropic", model_id: "claude-opus-4-6", input: 5, output: 25, cache_read: 0.5, cache_write: 6.25, price_source: "litellm", overridden_at: null, updated_at: "2026-09-01 00:00:00" },
				{ provider: "bedrock", model_id: "claude-opus-4-6", input: 6, output: 30, cache_read: 0, cache_write: 0, price_source: "manual", overridden_at: "2026-09-02 00:00:00", updated_at: "2026-09-02 00:00:00" },
			],
		});
		const prices = await loadModelPrices("db-1");
		expect(prices).toHaveLength(2);
		expect(prices[0]).toMatchObject({ provider: "anthropic", source: "litellm", overridden: false });
		expect(prices[1]).toMatchObject({ provider: "bedrock", source: "manual", overridden: true });
		const query = (connectorDataCollector as jest.Mock).mock.calls[0][0].query as string;
		expect(query).not.toContain("GROUP BY");
		expect(query).toContain("price_source");
		expect(query).toContain("overridden_at");
	});

	it("reads one-hour cache-write and long-context prices", async () => {
		(connectorDataCollector as jest.Mock).mockResolvedValue({
			data: [
				{ provider: "openai", model_id: "gpt-5.5", input: 5, output: 30, cache_read: 0.5, cache_write: 0, cache_write_1h: 0, lc_threshold: 272000, lc_input: 10, lc_output: 45, lc_cache_read: 1, lc_cache_write: 0, price_source: "seed" },
				{ provider: "anthropic", model_id: "claude-opus-5-5", input: 4, output: 20, cache_read: 0.2, cache_write: 5, cache_write_1h: 8, lc_threshold: 0, price_source: "seed" },
			],
		});
		const [gpt, opus] = await loadModelPrices("db-1");
		expect(gpt.longContext).toEqual({ threshold: 272000, input: 10, output: 45, cacheRead: 1, cacheWrite: 0 });
		expect(opus.cacheWrite1h).toBe(8);
		expect(opus.longContext).toBeUndefined();
		expect((connectorDataCollector as jest.Mock).mock.calls[0][0].query).toContain("cache_creation_1h_price_per_m_token");
	});

	it("still prices at the base rates when the tiered columns are not there yet", async () => {
		(connectorDataCollector as jest.Mock)
			.mockResolvedValueOnce({ err: "Missing columns: cache_creation_1h_price_per_m_token" })
			.mockResolvedValueOnce({ data: [{ provider: "openai", model_id: "gpt-5.5", input: 5, output: 30, cache_read: 0.5, cache_write: 0 }] });
		const prices = await loadModelPrices("db-1");
		expect(prices).toHaveLength(1);
		expect(prices[0]).toMatchObject({ input: 5, cacheWrite1h: 0 });
		const second = (connectorDataCollector as jest.Mock).mock.calls[1][0].query as string;
		expect(second).not.toContain("cache_creation_1h_price_per_m_token");
	});

	it("refuses to load prices without a tenant", async () => {
		await expect(loadModelPrices("")).rejects.toThrow(/tenant/);
	});
});
