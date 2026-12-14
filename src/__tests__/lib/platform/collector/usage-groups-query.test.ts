const mockRead = jest.fn();

jest.mock("@/lib/platform/collector/queries", () => {
	const actual = jest.requireActual("@/lib/platform/collector/queries");
	return { ...actual, readCollector: (query: string) => mockRead(query) };
});
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import { loadUsageGroups, longContextColumnNames } from "@/lib/platform/collector/cost";

const RAW_COLUMNS = ["input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "cache_write_1h_tokens"];

describe("loadUsageGroups SQL", () => {
	let sql = "";

	beforeAll(async () => {
		mockRead.mockResolvedValue([]);
		await loadUsageGroups({ start: new Date("2026-10-01T00:00:00Z"), end: new Date("2026-10-02T00:00:00Z") } as never, "tenant-a");
		sql = String(mockRead.mock.calls[0][0]);
	});

	// ClickHouse resolves a name inside an aggregate to a same-level alias
	// first, so `sum(input_tokens) AS input_tokens` next to
	// `sumIf(input_tokens, …)` is an aggregate inside an aggregate and the
	// whole spend report fails (ILLEGAL_AGGREGATION, 2026-10-13).
	it("never aliases an aggregate to a raw column name at the aggregating level", () => {
		const inner = sql.slice(sql.indexOf("FROM ("));
		for (const column of RAW_COLUMNS) {
			expect(inner).not.toMatch(new RegExp(`\\bAS ${column}\\b`));
			expect(inner).toContain(`sum(${column}) AS sum_${column}`);
		}
	});

	it("still returns the field names priceGroup reads", () => {
		const outer = sql.slice(0, sql.indexOf("FROM ("));
		for (const column of RAW_COLUMNS) expect(outer).toContain(`sum_${column} AS ${column}`);
		for (const name of longContextColumnNames()) expect(outer).toContain(name);
	});
});
