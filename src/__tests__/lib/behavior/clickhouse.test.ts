/**
 * @jest-environment node
 *
 * How the job reaches a tenant's ClickHouse: on the background login when
 * there is one (else the reader login), every read readonly with a timeout
 * and a row cap that throws, a query budget per tenant, collector reads
 * refused without this tenant's filter, and driver errors reduced to their
 * kind.
 */
const query = jest.fn();
jest.mock("@/lib/db-config", () => ({ getDBConfigByIdForBackground: jest.fn(async ({ id }: { id: string }) => (id === "cfg_a" ? { id: "cfg_a", username: "tenant", password: "x" } : null)) }));
jest.mock("@/lib/tenancy/background-credentials", () => ({ backgroundConfigFor: jest.fn(async (c: Record<string, unknown>) => ({ ...c, username: "tenant_bg" })) }));
jest.mock("@/lib/tenancy/read-credentials", () => ({ readerConfigFor: jest.fn(async (c: Record<string, unknown>) => ({ ...c, username: "tenant_ro" })) }));
const pool = { acquire: jest.fn(async () => ({ query })), release: jest.fn() };
jest.mock("@/lib/platform/clickhouse/clickhouse-client", () => ({ __esModule: true, default: jest.fn(() => pool) }));
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(async () => ({ err: null })) }));

import createClickhousePool from "@/lib/platform/clickhouse/clickhouse-client";
import { backgroundConfigFor } from "@/lib/tenancy/background-credentials";
import { BEHAVIOR_READ_LIMITS, BudgetExceeded, isOverload, liveTenantIO } from "@/lib/behavior/clickhouse";
import { tenantPredicate } from "@/lib/platform/collector/tenant";

beforeEach(() => {
	jest.clearAllMocks();
	query.mockResolvedValue({ json: async () => [{ ok: 1 }] });
});

it("reads on the background login, readonly, with a timeout and a row cap that throws", async () => {
	const io = await liveTenantIO("cfg_a", new AbortController().signal);
	await io.read("SELECT 1", { a: 1 });
	expect(createClickhousePool).toHaveBeenCalledWith(expect.objectContaining({ username: "tenant_bg" }));
	expect(query).toHaveBeenCalledWith(
		expect.objectContaining({
			query_params: { a: 1 },
			clickhouse_settings: { readonly: "1", max_execution_time: BEHAVIOR_READ_LIMITS.queryTimeoutSeconds, max_rows_to_read: String(BEHAVIOR_READ_LIMITS.maxRowsToRead), read_overflow_mode: "throw" },
		})
	);
	expect(pool.release).toHaveBeenCalled();
});

it("falls back to the reader login when there is no background login", async () => {
	(backgroundConfigFor as jest.Mock).mockResolvedValueOnce(null);
	const io = await liveTenantIO("cfg_a", new AbortController().signal);
	await io.read("SELECT 1");
	expect(createClickhousePool).toHaveBeenCalledWith(expect.objectContaining({ username: "tenant_ro" }));
});

it("stops at the query budget", async () => {
	const io = await liveTenantIO("cfg_a", new AbortController().signal, 2);
	await io.read("SELECT 1");
	await io.read("SELECT 2");
	await expect(io.read("SELECT 3")).rejects.toBeInstanceOf(BudgetExceeded);
	expect(io.queries()).toBe(2);
	expect(isOverload(new BudgetExceeded())).toBe(true);
});

it("refuses a collector read without this tenant's filter", async () => {
	const io = await liveTenantIO("cfg_a", new AbortController().signal);
	await expect(io.readCollector(`SELECT 1 FROM t WHERE ${tenantPredicate("cfg_b")}`)).rejects.toThrow(/tenant filter/);
	await expect(io.readCollector(`SELECT 1 FROM t WHERE ${tenantPredicate("cfg_a")}`)).resolves.toEqual([{ ok: 1 }]);
});

it("reduces driver errors to their kind, and tells overload apart", async () => {
	const io = await liveTenantIO("cfg_a", new AbortController().signal);
	query.mockRejectedValueOnce(new Error("Code: 158. DB::Exception: Limit for rows (TOO_MANY_ROWS) exceeded at host secret-host:9000 query SELECT ..."));
	const overload = await io.read("SELECT 1").catch((e) => e);
	expect(overload.message).toBe("overload: TOO_MANY_ROWS");
	expect(isOverload(overload)).toBe(true);
	query.mockRejectedValueOnce(new Error("connect ECONNREFUSED secret-host:8123"));
	const failed = await io.read("SELECT 1").catch((e) => e);
	expect(failed.message).toBe("ClickHouse read failed");
	expect(isOverload(failed)).toBe(false);
});

it("treats a missing table as empty", async () => {
	const io = await liveTenantIO("cfg_a", new AbortController().signal);
	query.mockRejectedValueOnce(Object.assign(new Error("Table tenant.shield360_behavior_series does not exist. (UNKNOWN_TABLE)"), { code: "60" }));
	await expect(io.read("SELECT 1")).resolves.toEqual([]);
});

it("says when the engine's table is missing, and throws on other write failures", async () => {
	const { connectorDataCollector } = jest.requireMock("@/lib/platform/common");
	const io = await liveTenantIO("cfg_a", new AbortController().signal);
	await expect(io.insert("t", [])).resolves.toBe("ok");
	await expect(io.insert("t", [{ a: 1 }])).resolves.toBe("ok");
	connectorDataCollector.mockResolvedValueOnce({ err: "Table tenant.t does not exist. (UNKNOWN_TABLE)" });
	await expect(io.insert("t", [{ a: 1 }])).resolves.toBe("missing");
	connectorDataCollector.mockResolvedValueOnce({ err: "connection reset" });
	await expect(io.insert("t", [{ a: 1 }])).rejects.toThrow("ClickHouse write failed");
});

it("refuses a config that does not exist", async () => {
	await expect(liveTenantIO("cfg_x", new AbortController().signal)).rejects.toThrow();
});
