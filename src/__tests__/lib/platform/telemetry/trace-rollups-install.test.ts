/**
 * @jest-environment node
 *
 * SHIELD: putting the rollup views on otel_traces, and taking them off. Only on
 * databases the platform manages, only when turned on, only on the schema they
 * were written for; a changed definition replaces the view and resets what it
 * covered; nothing here ever fails the migrations; and only managed databases'
 * inserts carry materialized_views_ignore_errors.
 */
const mockConfig = jest.fn();
jest.mock("@/lib/db-config", () => ({
	getDBConfigByIdInternal: (...a: unknown[]) => mockConfig(...a),
	getDBConfigByUser: jest.fn(async () => null),
}));
const mockFindConfig = jest.fn();
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { databaseConfig: { findUnique: (...a: unknown[]) => mockFindConfig(...a) } } }));
const mockCollector = jest.fn();
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: (...a: unknown[]) => mockCollector(...a) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import {
	installOnDatabase,
	installTraceRollups,
	insertsIgnoreViewErrors,
	platformManagedKind,
	rollupViewsEnabled,
} from "@/lib/platform/telemetry/trace-rollups/install";
import { addDimensionColumnsStatement, CANONICAL_TRACE_COLUMNS, DIMENSIONS, viewName } from "@/lib/platform/telemetry/trace-rollups/schema";
import { releaseViewName } from "@/lib/platform/telemetry/trace-rollups/release-rollup";
import CreateTraceRollupsMigration from "@/clickhouse/migrations/create-trace-rollups-migration";

const ENV = { INIT_DB_HOST: "clickhouse", INIT_DB_PORT: "8123", INIT_DB_PASSWORD: "pw", INIT_DB_DATABASE: "shield360" };
const tenant = { id: "cfg-t", projectId: "projA", host: "clickhouse", port: "8123", database: "shield360_t_proja", username: "t_proja" };
const platform = { id: "cfg-p", projectId: "projP", host: "clickhouse", port: "8123", database: "shield360", username: "default" };
const customer = { id: "cfg-c", projectId: "projC", host: "ch.customer.example", port: "8443", database: "telemetry", username: "app" };

const describeRows = Object.entries(CANONICAL_TRACE_COLUMNS).map(([name, type]) => ({ name, type }));

// SHIELD: the rollup tables and the index as this code makes them today (every dimension).
const currentTableRows = (time: string) => [{ name: time }, ...DIMENSIONS.map((d) => ({ name: d.column }))];

function fakeDatabase(
	opts: {
		views?: string[];
		describe?: { name: string; type: string }[];
		state?: boolean;
		/** Columns DESCRIBE gives for the rollup tables and the index; default: every current dimension. */
		rollupColumns?: (table: string) => { name: string }[];
	} = {}
) {
	const sent: string[] = [];
	const run = jest.fn(async (query: string) => {
		sent.push(query);
		if (query.startsWith("SELECT name FROM system.tables")) return { err: null, data: (opts.views || []).map((name) => ({ name })) };
		const described = /^DESCRIBE TABLE (\S+)$/.exec(query)?.[1];
		if (described && described !== "otel_traces") {
			return { err: null, data: opts.rollupColumns ? opts.rollupColumns(described) : currentTableRows(described.endsWith("_1d") ? "day" : described.endsWith("_1h") ? "hour" : "Timestamp") };
		}
		if (query.startsWith("DESCRIBE TABLE")) return { err: null, data: opts.describe || describeRows };
		if (query.startsWith("EXISTS TABLE")) return { err: null, data: [{ result: opts.state === false ? 0 : 1 }] };
		return { err: null, data: {} };
	});
	return { run, sent };
}

const ORIGINAL = { ...process.env };
beforeEach(() => {
	jest.clearAllMocks();
	process.env = { ...ORIGINAL, ...ENV };
});
afterAll(() => {
	process.env = ORIGINAL;
});

describe("which databases", () => {
	it("knows a provisioned tenant and the platform's own database from a customer's ClickHouse", () => {
		expect(platformManagedKind(tenant, ENV)).toBe("tenant");
		expect(platformManagedKind(platform, ENV)).toBe("platform");
		expect(platformManagedKind(customer, ENV)).toBeNull();
		// The platform's server, but not a database it provisioned.
		expect(platformManagedKind({ ...tenant, database: "someone_else" }, ENV)).toBeNull();
		expect(platformManagedKind(tenant, {})).toBeNull();
	});

	it("never sends anything to a customer's own ClickHouse", async () => {
		process.env.SHIELD360_TRACE_ROLLUP_VIEWS = "on";
		mockConfig.mockResolvedValue(customer);
		expect(await installTraceRollups("cfg-c")).toEqual({ status: "skipped", reason: "customer-owned" });
		expect(mockCollector).not.toHaveBeenCalled();
	});

	it("never fails the migrations, whatever happens", async () => {
		process.env.SHIELD360_TRACE_ROLLUP_VIEWS = "on";
		mockConfig.mockResolvedValue(tenant);
		mockCollector.mockRejectedValue(new Error("connection refused"));
		await expect(CreateTraceRollupsMigration("cfg-t")).resolves.toMatchObject({ queriesRun: true });
		mockConfig.mockRejectedValue(new Error("postgres down"));
		await expect(CreateTraceRollupsMigration("cfg-t")).resolves.toMatchObject({ queriesRun: true });
	});

	it("puts materialized_views_ignore_errors only on managed databases' inserts", async () => {
		mockFindConfig.mockImplementation(async ({ where }: { where: { id: string } }) => ({ "cfg-t": tenant, "cfg-c": customer })[where.id] ?? null);
		expect(await insertsIgnoreViewErrors("cfg-t")).toBe(true);
		expect(await insertsIgnoreViewErrors("cfg-c")).toBe(false);
		expect(await insertsIgnoreViewErrors("cfg-missing")).toBe(false);
	});
});

describe("installOnDatabase", () => {
	it("is off by default: drops views it made and forgets what they covered (the kill switch)", async () => {
		expect(rollupViewsEnabled({})).toBe(false);
		const { run, sent } = fakeDatabase({ views: [viewName("hourly"), viewName("index")] });
		const outcome = await installOnDatabase(run, {});
		expect(outcome).toEqual({ status: "removed", dropped: [viewName("hourly"), viewName("index")] });
		expect(sent).toContain(`DROP VIEW IF EXISTS ${viewName("hourly")} SYNC`);
		expect(sent.some((q) => q.startsWith("DELETE FROM shield360_trace_rollup_state WHERE target IN ('rollup_1h', 'rollup_1d', 'index')"))).toBe(true);
		expect(sent.some((q) => q.startsWith("CREATE"))).toBe(false);
	});

	it("creates tables, views and their live markers when on", async () => {
		const { run, sent } = fakeDatabase();
		const outcome = await installOnDatabase(run, { SHIELD360_TRACE_ROLLUP_VIEWS: "on" });
		expect(outcome).toEqual({ status: "installed", created: [viewName("hourly"), viewName("index"), releaseViewName()], replaced: [] });
		const view = sent.findIndex((q) => q.startsWith(`CREATE MATERIALIZED VIEW IF NOT EXISTS ${viewName("hourly")}`));
		expect(sent.slice(0, view).some((q) => q.startsWith("CREATE TABLE IF NOT EXISTS shield360_trace_rollup_1h"))).toBe(true);
		expect(sent[view + 1]).toContain("'rollup_1h', 'live'");
	});

	it("leaves views that are current alone", async () => {
		const { run, sent } = fakeDatabase({ views: [viewName("hourly"), viewName("index"), releaseViewName()] });
		expect(await installOnDatabase(run, { SHIELD360_TRACE_ROLLUP_VIEWS: "on" })).toEqual({ status: "installed", created: [], replaced: [] });
		expect(sent.some((q) => q.startsWith("CREATE MATERIALIZED VIEW") || q.startsWith("DROP VIEW") || q.startsWith("DELETE"))).toBe(false);
	});

	it("replaces a view whose definition changed and resets what that target covered", async () => {
		const { run, sent } = fakeDatabase({ views: ["shield360_trace_rollup_1h_mv_0000000000", viewName("index"), releaseViewName()] });
		const outcome = await installOnDatabase(run, { SHIELD360_TRACE_ROLLUP_VIEWS: "on" });
		expect(outcome).toEqual({ status: "installed", created: [viewName("hourly")], replaced: ["shield360_trace_rollup_1h_mv_0000000000"] });
		const drop = sent.indexOf("DROP VIEW IF EXISTS shield360_trace_rollup_1h_mv_0000000000 SYNC");
		const reset = sent.findIndex((q) => q.startsWith("DELETE FROM shield360_trace_rollup_state WHERE target IN ('rollup_1h', 'rollup_1d')"));
		const create = sent.findIndex((q) => q.startsWith(`CREATE MATERIALIZED VIEW IF NOT EXISTS ${viewName("hourly")}`));
		expect(drop).toBeGreaterThan(-1);
		expect(reset).toBeGreaterThan(drop);
		expect(create).toBeGreaterThan(reset);
		expect(sent.some((q) => q.includes("WHERE target IN ('index')"))).toBe(false);
	});

	// SHIELD: the customer dimension reaches tables made before it.
	it("adds a new trailing dimension to existing tables before the view that fills it, then replaces the view", async () => {
		const withoutCustomer = (table: string) =>
			currentTableRows(table.endsWith("_1d") ? "day" : table.endsWith("_1h") ? "hour" : "Timestamp").filter((r) => r.name !== "customer");
		const { run, sent } = fakeDatabase({ views: ["shield360_trace_rollup_1h_mv_0000000000", viewName("index"), releaseViewName()], rollupColumns: withoutCustomer });
		const outcome = await installOnDatabase(run, { SHIELD360_TRACE_ROLLUP_VIEWS: "on" });
		expect(outcome).toEqual({ status: "installed", created: [viewName("hourly")], replaced: ["shield360_trace_rollup_1h_mv_0000000000"] });
		const alters = sent.filter((q) => q.startsWith("ALTER TABLE"));
		expect(alters).toEqual([
			expect.stringMatching(/^ALTER TABLE shield360_trace_rollup_1h ADD COLUMN IF NOT EXISTS customer LowCardinality\(String\) AFTER has_cost, MODIFY ORDER BY \(hour, ServiceName, .*has_cost, customer\)$/),
			expect.stringMatching(/^ALTER TABLE shield360_trace_rollup_1d ADD COLUMN IF NOT EXISTS customer LowCardinality\(String\) AFTER has_cost, MODIFY ORDER BY \(day, ServiceName, .*has_cost, customer\)$/),
			"ALTER TABLE shield360_trace_index ADD COLUMN IF NOT EXISTS customer LowCardinality(String) AFTER has_cost",
		]);
		const lastAlter = sent.lastIndexOf(alters[2]);
		const create = sent.findIndex((q) => q.startsWith(`CREATE MATERIALIZED VIEW IF NOT EXISTS ${viewName("hourly")}`));
		expect(create).toBeGreaterThan(lastAlter);
	});

	// SHIELD: release tracking — its own table, view and target; the others' coverage is never reset for it.
	it("adds the release table and view without touching the other views or their coverage", async () => {
		const { run, sent } = fakeDatabase({ views: [viewName("hourly"), viewName("index")] });
		const outcome = await installOnDatabase(run, { SHIELD360_TRACE_ROLLUP_VIEWS: "on" });
		expect(outcome).toEqual({ status: "installed", created: [releaseViewName()], replaced: [] });
		const resets = sent.filter((q) => q.startsWith("DELETE FROM shield360_trace_rollup_state"));
		expect(resets).toEqual(["DELETE FROM shield360_trace_rollup_state WHERE target IN ('release_1h')"]);
		expect(sent.some((q) => q.startsWith("ALTER") || q.startsWith("DROP VIEW"))).toBe(false);
		const table = sent.findIndex((q) => q.startsWith("CREATE TABLE IF NOT EXISTS shield360_trace_release_1h"));
		const view = sent.findIndex((q) => q.startsWith(`CREATE MATERIALIZED VIEW IF NOT EXISTS ${releaseViewName()}`));
		expect(table).toBeGreaterThan(-1);
		expect(view).toBeGreaterThan(table);
		expect(sent.some((q) => q.includes("SELECT 'release_1h', 'live'"))).toBe(true);
	});

	it("SHIELD360_RELEASE_ROLLUP=off drops just the release view and forgets just its coverage", async () => {
		const { run, sent } = fakeDatabase({ views: [viewName("hourly"), viewName("index"), releaseViewName()] });
		const outcome = await installOnDatabase(run, { SHIELD360_TRACE_ROLLUP_VIEWS: "on", SHIELD360_RELEASE_ROLLUP: "off" });
		expect(outcome).toEqual({ status: "installed", created: [], replaced: [releaseViewName()] });
		expect(sent.filter((q) => q.startsWith("DROP VIEW"))).toEqual([`DROP VIEW IF EXISTS ${releaseViewName()} SYNC`]);
		expect(sent.filter((q) => q.startsWith("DELETE FROM"))).toEqual(["DELETE FROM shield360_trace_rollup_state WHERE target IN ('release_1h')"]);
	});

	it("alters nothing when the tables already have every dimension", async () => {
		const { run, sent } = fakeDatabase({ views: [viewName("hourly"), viewName("index")] });
		await installOnDatabase(run, { SHIELD360_TRACE_ROLLUP_VIEWS: "on" });
		expect(sent.some((q) => q.startsWith("ALTER"))).toBe(false);
	});

	it("fails, leaving the old view in place, when a table lacks a dimension that is not a trailing one", async () => {
		const missingMiddle = (table: string) => currentTableRows(table.endsWith("_1d") ? "day" : "hour").filter((r) => r.name !== "model");
		const { run, sent } = fakeDatabase({ views: ["shield360_trace_rollup_1h_mv_0000000000", viewName("index")], rollupColumns: missingMiddle });
		await expect(installOnDatabase(run, { SHIELD360_TRACE_ROLLUP_VIEWS: "on" })).rejects.toThrow(/model/);
		expect(sent.some((q) => q.startsWith("ALTER") || q.startsWith("DROP VIEW") || q.startsWith("CREATE MATERIALIZED VIEW"))).toBe(false);
	});

	it("keeps customer the last dimension, as appending is the only safe way to add one", () => {
		expect(DIMENSIONS[DIMENSIONS.length - 1].column).toBe("customer");
		expect(addDimensionColumnsStatement("t", ["hour", ...DIMENSIONS.map((d) => d.column)], "hour")).toBeNull();
	});

	it("skips, and removes any view, when otel_traces has other column types", async () => {
		const { run, sent } = fakeDatabase({
			views: [viewName("hourly")],
			describe: describeRows.map((r) => (r.name === "Duration" ? { ...r, type: "Int64" } : r)),
		});
		const outcome = await installOnDatabase(run, { SHIELD360_TRACE_ROLLUP_VIEWS: "on" });
		expect(outcome.status).toBe("skipped");
		expect((outcome as { reason: string }).reason).toContain("Duration is Int64, expected UInt64");
		expect(sent).toContain(`DROP VIEW IF EXISTS ${viewName("hourly")} SYNC`);
		expect(sent.some((q) => q.startsWith("CREATE"))).toBe(false);
	});
});
