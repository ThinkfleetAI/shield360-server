/**
 * @jest-environment node
 */
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn() }));

import { dataCollector } from "@/lib/platform/common";
import {
	classifyChange,
	importCatalog,
	refreshUpdateQuery,
	refreshable,
} from "@/lib/platform/providers/import-catalog";
import type { ModelRow } from "@/lib/platform/providers/litellm";

const row = (over: Partial<ModelRow> = {}): ModelRow => ({
	provider: "anthropic",
	model_id: "claude-opus-4-6",
	display_name: "claude-opus-4-6",
	model_type: "chat",
	context_window: 1_000_000,
	input_price_per_m_token: 5,
	output_price_per_m_token: 25,
	cache_read_price_per_m_token: 0.5,
	cache_creation_price_per_m_token: 6.25,
	capabilities: [],
	is_default: false,
	price_source: "litellm",
	...over,
});

const existing = (over: Record<string, unknown> = {}) => ({
	provider: "anthropic",
	model_id: "claude-opus-4-6",
	price_source: "litellm",
	overridden_at: null,
	input_price_per_m_token: 5,
	output_price_per_m_token: 25,
	cache_read_price_per_m_token: 0.5,
	cache_creation_price_per_m_token: 6.25,
	context_window: 1_000_000,
	...over,
});

/** The calls importCatalog makes, in order: read existing, then inserts/updates. */
function collectorAnswering(existingRows: unknown[]) {
	(dataCollector as jest.Mock).mockImplementation(async (params: { query?: string; table?: string }) => {
		if (params.query && /SELECT provider, model_id, price_source/.test(params.query)) {
			return { data: existingRows };
		}
		return { data: [] };
	});
}

const calls = () => (dataCollector as jest.Mock).mock.calls as Array<[{ query?: string; table?: string; values?: unknown[] }, string, string]>;
const inserts = () => calls().filter(([, type]) => type === "insert");
const updates = () => calls().filter(([params, type]) => type === "exec" && /ALTER TABLE/.test(params.query || ""));

beforeEach(() => {
	jest.resetAllMocks();
});

describe("importCatalog", () => {
	it("adds what is missing and, without refresh, leaves what exists alone", async () => {
		collectorAnswering([existing()]);
		const result = await importCatalog("db-1", {
			models: [row(), row({ model_id: "claude-sonnet-5", input_price_per_m_token: 2, output_price_per_m_token: 10 })],
		});
		expect(result).toMatchObject({ imported: 1, skipped: 1, updated: 0, protected: 0 });
		expect(inserts()).toHaveLength(1);
		expect((inserts()[0][0].values as ModelRow[])[0].model_id).toBe("claude-sonnet-5");
		expect(updates()).toHaveLength(0);
	});

	it("brings an imported row up to date on refresh", async () => {
		collectorAnswering([existing({ output_price_per_m_token: 15 })]);
		const result = await importCatalog("db-1", { models: [row()] }, { refresh: true });
		expect(result).toMatchObject({ imported: 0, updated: 1, protected: 0 });
		expect(updates()).toHaveLength(1);
		const query = updates()[0][0].query || "";
		expect(query).toContain("overridden_at IS NULL");
		expect(query).toContain("output_price_per_m_token = multiIf(");
	});

	it("never touches a row a person overrode, and counts it as protected", async () => {
		collectorAnswering([existing({ overridden_at: "2026-09-01 10:00:00", output_price_per_m_token: 12 })]);
		const result = await importCatalog("db-1", { models: [row()] }, { refresh: true });
		expect(result).toMatchObject({ updated: 0, protected: 1 });
		expect(updates()).toHaveLength(0);
	});

	it("never touches a row a person created, whatever its price", async () => {
		collectorAnswering([existing({ price_source: "manual", output_price_per_m_token: 1 })]);
		const result = await importCatalog("db-1", { models: [row()] }, { refresh: true });
		expect(result).toMatchObject({ updated: 0, protected: 1 });
		expect(updates()).toHaveLength(0);
	});

	it("skips an imported row whose price has not moved", async () => {
		collectorAnswering([existing()]);
		const result = await importCatalog("db-1", { models: [row()] }, { refresh: true });
		expect(result).toMatchObject({ updated: 0, skipped: 1, protected: 0 });
		expect(updates()).toHaveLength(0);
	});

	it("holds a price that moved more than fivefold for a person to look at", async () => {
		collectorAnswering([existing({ input_price_per_m_token: 0.5 })]);
		const result = await importCatalog("db-1", { models: [row({ input_price_per_m_token: 5 })] }, { refresh: true });
		expect(result).toMatchObject({ updated: 0 });
		expect("held" in result && result.held).toEqual([
			{ provider: "anthropic", model_id: "claude-opus-4-6", field: "input", current: 0.5, incoming: 5 },
		]);
		expect(updates()).toHaveLength(0);
	});

	it("relabels a seeded row when the list now prices it, so later refreshes own it", async () => {
		collectorAnswering([existing({ price_source: "seed" })]);
		const result = await importCatalog("db-1", { models: [row()] }, { refresh: true });
		expect(result).toMatchObject({ updated: 1 });
		expect(updates()[0][0].query).toContain("'litellm'");
	});

	it("reports a failed read instead of guessing", async () => {
		(dataCollector as jest.Mock).mockResolvedValue({ err: "boom" });
		const result = await importCatalog("db-1", { models: [row()] }, { refresh: true });
		expect(result).toEqual({ error: "boom" });
	});
});

describe("refreshable and classifyChange", () => {
	it("allows list, gateway and seed rows nobody overrode", () => {
		expect(refreshable(existing())).toBe(true);
		expect(refreshable(existing({ price_source: "gateway" }))).toBe(true);
		expect(refreshable(existing({ price_source: "seed" }))).toBe(true);
		expect(refreshable(existing({ price_source: "manual" }))).toBe(false);
		expect(refreshable(existing({ overridden_at: "2026-09-01 00:00:00" }))).toBe(false);
	});

	it("names the field that looks wrong", () => {
		expect(classifyChange(existing({ output_price_per_m_token: 200 }), row())).toMatchObject({ field: "output", current: 200, incoming: 25 });
		expect(classifyChange(existing(), row())).toBeNull();
	});
});

describe("refreshUpdateQuery", () => {
	it("keys every column on the row and repeats the guard in the WHERE clause", () => {
		const query = refreshUpdateQuery([row(), row({ model_id: "claude-sonnet-5", input_price_per_m_token: 2, output_price_per_m_token: 10 })]);
		expect(query).toContain("(provider = 'anthropic' AND model_id = 'claude-opus-4-6'), 5");
		expect(query).toContain("(provider = 'anthropic' AND model_id = 'claude-sonnet-5'), 2");
		expect(query).toContain("WHERE (provider, model_id) IN (('anthropic', 'claude-opus-4-6'), ('anthropic', 'claude-sonnet-5'))");
		expect(query).toContain("AND overridden_at IS NULL");
		expect(query).toContain("AND price_source IN ('litellm', 'gateway', 'seed')");
		expect(query).not.toContain("'manual'");
	});

	it("escapes a model id with a quote in it", () => {
		const query = refreshUpdateQuery([row({ model_id: "odd'name" })]);
		expect(query).toContain("odd\\'name");
	});
});
