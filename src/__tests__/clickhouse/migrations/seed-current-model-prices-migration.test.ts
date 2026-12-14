/**
 * @jest-environment node
 *
 * SHIELD: a tenant's first run of seed-current-model-prices must report
 * success in the shape the migration orchestrator accepts. It returned
 * `{ inserted, updated }`, which the orchestrator read as a failure, so on a
 * fresh install every migration after it (guard events, vendor spend, …) was
 * skipped until the next start.
 */
const mockCreate = jest.fn(async () => ({ id: "m1" }));
const mockFindFirst = jest.fn(async () => null);
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: { clickhouseMigrations: { findFirst: (...a: unknown[]) => mockFindFirst(...(a as [])), create: (...a: unknown[]) => mockCreate(...(a as [])) } },
}));
jest.mock("@/lib/db-config", () => ({
	getDBConfigByIdInternal: jest.fn(async () => ({ id: "cfg_1" })),
	getDBConfigByUser: jest.fn(async () => ({ id: "cfg_1" })),
}));
const mockCollector = jest.fn();
jest.mock("@/lib/platform/common", () => ({ dataCollector: (...a: unknown[]) => mockCollector(...a) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import SeedCurrentModelPricesMigration from "@/clickhouse/migrations/seed-current-model-prices-migration";

beforeEach(() => {
	jest.clearAllMocks();
	mockCollector.mockImplementation(async (_q: unknown, kind: string) => (kind === "query" ? { data: [], err: null } : { err: null }));
});

describe("seed-current-model-prices", () => {
	it("reports success on a tenant's first run, in the shape the orchestrator accepts", async () => {
		const result = (await SeedCurrentModelPricesMigration("cfg_1")) as Record<string, unknown>;
		expect(result.err).toBeUndefined();
		expect(result.queriesRun).toBe(true);
		expect(result.data).toEqual(expect.objectContaining({ inserted: expect.any(Number), updated: expect.any(Number) }));
		expect(mockCreate).toHaveBeenCalledTimes(1);
	});

	it("reports an earlier run as already done", async () => {
		mockFindFirst.mockResolvedValueOnce({ id: "m1" } as never);
		expect(await SeedCurrentModelPricesMigration("cfg_1")).toEqual({ migrationExist: true });
		expect(mockCollector).not.toHaveBeenCalled();
	});

	it("reports a ClickHouse failure as an error", async () => {
		mockCollector.mockResolvedValueOnce({ data: null, err: "boom" });
		expect(((await SeedCurrentModelPricesMigration("cfg_1")) as Record<string, unknown>).err).toBeTruthy();
	});
});
