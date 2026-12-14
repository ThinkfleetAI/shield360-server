jest.mock("@/clickhouse/migrations/migration-helper", () => ({
	__esModule: true,
	default: jest.fn(async (args: unknown) => args),
}));

import CreateVendorCostsV2Migration from "@/clickhouse/migrations/create-vendor-costs-v2-migration";
import { LEGACY_VENDOR_COSTS_TABLE, VENDOR_COSTS_TABLE } from "@/lib/platform/spend/table-details";
import { cost, mergeCostRows } from "@/lib/platform/spend/types";

// SHIELD: vendor cost rows that share the table's key are summed, not lost.

describe("mergeCostRows", () => {
	it("sums rows that share day, product, project, item, person, key and currency", () => {
		const rows = [
			cost({ day: "2026-09-19", product: "Anthropic API", item: "claude-opus-5", keyId: "k1", amount: 22.030625 }),
			cost({ day: "2026-09-19", product: "Anthropic API", item: "claude-opus-5", keyId: "k1", amount: 5.787675 }),
			cost({ day: "2026-09-19", product: "Anthropic API", item: "claude-opus-5", keyId: "k2", amount: 1 }),
		];
		const merged = mergeCostRows(rows);
		expect(merged).toHaveLength(2);
		expect(merged.find((c) => c.keyId === "k1")?.amount).toBeCloseTo(27.8183, 6);
		expect(merged.reduce((sum, c) => sum + c.amount, 0)).toBeCloseTo(28.8183, 6);
	});

	it("keeps rows apart when any part of the key differs, and never mutates its input", () => {
		const a = cost({ day: "2026-09-19", product: "OpenAI API", project: "p", item: "gpt-5, input", keyId: "k", amount: 1 });
		const rows = [
			a,
			{ ...a, day: "2026-09-20" },
			{ ...a, project: "q" },
			{ ...a, item: "gpt-5, output" },
			{ ...a, user: "ada" },
			{ ...a, currency: "EUR" },
		];
		expect(mergeCostRows(rows)).toHaveLength(6);
		mergeCostRows([a, { ...a }]);
		expect(a.amount).toBe(1);
	});

	it("adds quantities of one unit and drops a quantity that mixes units", () => {
		const a = cost({ day: "2026-09-19", product: "Azure OpenAI", item: "gpt-5", amount: 1, quantity: 10, unit: "1K tokens" });
		expect(mergeCostRows([a, { ...a, quantity: 5 }])[0]).toMatchObject({ amount: 2, quantity: 15, unit: "1K tokens" });
		expect(mergeCostRows([a, { ...a, unit: "hours" }])[0]).toMatchObject({ amount: 2, quantity: 0, unit: "" });
	});
});

describe("vendor costs v2 table", () => {
	it("deduplicates on the key as well, and copies the old rows across", async () => {
		const { queries } = (await CreateVendorCostsV2Migration("db-1")) as unknown as { queries: string[] };
		expect(VENDOR_COSTS_TABLE).not.toBe(LEGACY_VENDOR_COSTS_TABLE);
		expect(queries[0]).toContain(`CREATE TABLE IF NOT EXISTS ${VENDOR_COSTS_TABLE}`);
		expect(queries[0]).toMatch(/ORDER BY \(database_config_id, connector_id, day, product, project, item, user, key_id, currency\)/);
		expect(queries[1]).toContain(`INSERT INTO ${VENDOR_COSTS_TABLE}`);
		expect(queries[1]).toContain(`FROM ${LEGACY_VENDOR_COSTS_TABLE} FINAL`);
	});
});
