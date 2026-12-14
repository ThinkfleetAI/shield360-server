/**
 * @jest-environment node
 *
 * Copying a tenant database between ClickHouse servers: what is copied, how,
 * and what is left for the materialized views to rebuild.
 */
jest.mock("server-only", () => ({}));

type Server = { host: string; port: string; username: string; password: string };
const mockStatements: { host: string; sql: string }[] = [];
const mockAnswers: ((host: string, sql: string, params: Record<string, unknown>) => unknown[] | undefined)[] = [];
jest.mock("@/lib/tenancy/clickhouse-admin", () => ({
	withClickHouseAdmin: async (server: Server, work: (run: (s: string) => Promise<void>) => Promise<unknown>) =>
		work(async (sql) => {
			mockStatements.push({ host: server.host, sql });
		}),
	queryClickHouseAdmin: async (server: Server, sql: string, params: Record<string, unknown> = {}) => {
		for (const answer of mockAnswers) {
			const rows = answer(server.host, sql, params);
			if (rows) return rows;
		}
		return [];
	},
}));

import {
	copyMode,
	pullStatement,
	copyTenantDatabase,
	nativeEndpointFor,
	pushStatement,
	quoteIdentifier,
	viewTargets,
} from "@/lib/tenancy/tenant-data-copy";

const SOURCE: Server = { host: "clickhouse", port: "8123", username: "default", password: "old" };
const TARGET: Server = { host: "https://abc.us-east-2.aws.clickhouse.cloud", port: "8443", username: "default", password: "p'w\\d" };

beforeEach(() => {
	mockStatements.length = 0;
	mockAnswers.length = 0;
});

describe("nativeEndpointFor", () => {
	it("uses TLS on 9440 for a target reached over HTTPS, plain 9000 otherwise", () => {
		expect(nativeEndpointFor(TARGET, {})).toEqual({ host: "abc.us-east-2.aws.clickhouse.cloud", port: 9440, secure: true });
		expect(nativeEndpointFor(SOURCE, {})).toEqual({ host: "clickhouse", port: 9000, secure: false });
		expect(nativeEndpointFor(TARGET, { SHIELD360_CLICKHOUSE_MOVE_NATIVE_PORT: "9441" }).port).toBe(9441);
	});
});

describe("viewTargets", () => {
	it("reads the TO table of each view, in this database only", () => {
		const targets = viewTargets(
			[
				{ create_table_query: "CREATE MATERIALIZED VIEW db.mv1 TO db.otel_traces_trace_id_ts AS SELECT 1" },
				{ create_table_query: "CREATE MATERIALIZED VIEW db.mv2 TO `attribute_keys` AS SELECT 1" },
				{ create_table_query: "CREATE MATERIALIZED VIEW db.mv3 TO other.elsewhere AS SELECT 1" },
				{ create_table_query: "CREATE MATERIALIZED VIEW db.mv4 ENGINE = MergeTree AS SELECT 1" },
			],
			"db"
		);
		expect([...targets].sort()).toEqual(["attribute_keys", "otel_traces_trace_id_ts"]);
	});
});

describe("pushStatement", () => {
	it("pushes the shared columns through remoteSecure, quoting names and the password", () => {
		const sql = pushStatement({
			database: "shield360_t_x",
			table: "otel_traces",
			staging: "shield360_t_x__otel_traces",
			columns: ["Timestamp", "Events.Timestamp"],
			endpoint: { host: "abc.cloud", port: 9440, secure: true },
			target: TARGET,
		});
		expect(sql).toBe(
			"INSERT INTO FUNCTION remoteSecure('abc.cloud:9440', 'shield360_move', 'shield360_t_x__otel_traces', 'default', 'p\\'w\\\\d') " +
				"(`Timestamp`, `Events.Timestamp`) SELECT `Timestamp`, `Events.Timestamp` FROM shield360_t_x.`otel_traces` " +
				"SETTINGS insert_distributed_sync = 1, max_execution_time = 0"
		);
	});

	it("uses remote() for a target without TLS", () => {
		expect(
			pushStatement({ database: "d", table: "t", staging: "s", columns: ["a"], endpoint: { host: "h", port: 9000, secure: false }, target: SOURCE })
		).toMatch(/^INSERT INTO FUNCTION remote\('h:9000'/);
	});

	it("escapes backticks in identifiers", () => {
		expect(quoteIdentifier("a`b")).toBe("`a\\`b`");
	});
});

describe("copyMode", () => {
	it("pushes unless pull is asked for", () => {
		expect(copyMode({})).toBe("push");
		expect(copyMode({ SHIELD360_CLICKHOUSE_COPY_MODE: " Pull " })).toBe("pull");
		expect(copyMode({ SHIELD360_CLICKHOUSE_COPY_MODE: "other" })).toBe("push");
	});
	it("pulls through remoteSecure from a TLS source, quoting the password", () => {
		const sql = pullStatement({ database: "db", table: "t", staging: "db__t", columns: ["a"], endpoint: { host: "x.clickhouse.cloud", port: 9440, secure: true }, source: { host: "https://x.clickhouse.cloud", username: "default", password: "p'w" } as never });
		expect(sql).toBe("INSERT INTO shield360_move.`db__t` (`a`) SELECT `a` FROM remoteSecure('x.clickhouse.cloud:9440', 'db', 't', 'default', 'p\\'w') SETTINGS max_execution_time = 0");
	});
});

describe("copyTenantDatabase", () => {
	function scenario(opts: { stagedRows?: number; done?: string[] } = {}) {
		mockAnswers.push((host, sql, params) => {
			if (sql.includes("FROM shield360_move.ledger")) return (opts.done || []).map((table) => ({ table }));
			if (sql.includes("FROM system.tables") && host === SOURCE.host)
				return [{ name: "otel_traces" }, { name: "otel_traces_trace_id_ts" }, { name: "legacy_table" }, { name: "empty_table" }];
			if (sql.includes("FROM system.tables") && host === TARGET.host)
				return [
					{ name: "otel_traces", engine: "MergeTree", create_table_query: "" },
					{ name: "otel_traces_trace_id_ts", engine: "AggregatingMergeTree", create_table_query: "" },
					{ name: "empty_table", engine: "MergeTree", create_table_query: "" },
					{ name: "trace_id_ts_mv", engine: "MaterializedView", create_table_query: "CREATE MATERIALIZED VIEW x TO otel_traces_trace_id_ts AS SELECT 1" },
				];
			if (sql.includes("system.columns") && host === TARGET.host && params.table === "otel_traces")
				return [
					{ name: "Timestamp", type: "DateTime64(9)" },
					{ name: "TraceId", type: "String" },
					{ name: "NewOnTarget", type: "UInt8" },
				];
			if (sql.includes("system.columns") && host === SOURCE.host && params.table === "otel_traces")
				return [{ name: "Timestamp" }, { name: "TraceId" }, { name: "GoneFromTarget" }];
			if (sql.startsWith("SELECT count() AS n FROM shield360_t_x.`otel_traces`")) return [{ n: "42" }];
			if (sql.startsWith("SELECT count() AS n FROM shield360_t_x.`empty_table`")) return [{ n: "0" }];
			if (sql.startsWith("SELECT count() AS n FROM shield360_move.")) return [{ n: String(opts.stagedRows ?? 42) }];
			return undefined;
		});
	}

	it("stages, counts and inserts each table, and leaves view targets for the views to rebuild", async () => {
		scenario();
		const report = await copyTenantDatabase(SOURCE, TARGET, "shield360_t_x", {});

		expect(report).toEqual([
			{ table: "otel_traces", rows: 42 },
			{ table: "otel_traces_trace_id_ts", skipped: "rebuilt-by-view" },
			{ table: "legacy_table", skipped: "not-on-target" },
			{ table: "empty_table", rows: 0 },
		]);

		const onSource = mockStatements.filter((s) => s.host === SOURCE.host).map((s) => s.sql);
		expect(onSource).toHaveLength(1);
		expect(onSource[0]).toContain("remoteSecure('abc.us-east-2.aws.clickhouse.cloud:9440', 'shield360_move', 'shield360_t_x__otel_traces'");
		// Only columns both sides have, and that the target takes on insert.
		expect(onSource[0]).toContain("(`Timestamp`, `TraceId`) SELECT `Timestamp`, `TraceId` FROM shield360_t_x.`otel_traces`");

		const onTarget = mockStatements.filter((s) => s.host === TARGET.host).map((s) => s.sql);
		expect(onTarget).toContain("CREATE TABLE shield360_move.`shield360_t_x__otel_traces` (`Timestamp` DateTime64(9), `TraceId` String) ENGINE = MergeTree ORDER BY tuple()");
		expect(onTarget).toContain(
			"INSERT INTO shield360_t_x.`otel_traces` (`Timestamp`, `TraceId`) SELECT `Timestamp`, `TraceId` FROM shield360_move.`shield360_t_x__otel_traces` SETTINGS max_execution_time = 0"
		);
		expect(onTarget).toContain("INSERT INTO shield360_move.ledger (database, table, rows) VALUES ('shield360_t_x', 'otel_traces', 42)");
		expect(onTarget).toContain("INSERT INTO shield360_move.ledger (database, table, rows) VALUES ('shield360_t_x', 'empty_table', 0)");
		// Nothing is ever inserted into a view's target table.
		expect(onTarget.some((sql) => sql.startsWith("INSERT INTO shield360_t_x.`otel_traces_trace_id_ts`"))).toBe(false);
	});

	it("in pull mode, has the target read the source, so a target the source cannot reach is still filled", async () => {
		scenario();
		const report = await copyTenantDatabase(SOURCE, TARGET, "shield360_t_x", { SHIELD360_CLICKHOUSE_COPY_MODE: "pull" });
		expect(report).toContainEqual({ table: "otel_traces", rows: 42 });
		// Nothing runs on the source: it is only read, through remote().
		expect(mockStatements.filter((s) => s.host === SOURCE.host)).toHaveLength(0);
		const onTarget = mockStatements.filter((s) => s.host === TARGET.host).map((s) => s.sql);
		const pull = onTarget.find((sql) => sql.startsWith("INSERT INTO shield360_move.`shield360_t_x__otel_traces`"));
		expect(pull).toContain("(`Timestamp`, `TraceId`) SELECT `Timestamp`, `TraceId` FROM remote('clickhouse:9000', 'shield360_t_x', 'otel_traces'");
		expect(onTarget).toContain(
			"INSERT INTO shield360_t_x.`otel_traces` (`Timestamp`, `TraceId`) SELECT `Timestamp`, `TraceId` FROM shield360_move.`shield360_t_x__otel_traces` SETTINGS max_execution_time = 0"
		);
	});

	it("skips tables the ledger says are done", async () => {
		scenario({ done: ["otel_traces", "empty_table"] });
		const report = await copyTenantDatabase(SOURCE, TARGET, "shield360_t_x", {});
		expect(report).toContainEqual({ table: "otel_traces", skipped: "already-copied" });
		expect(mockStatements.filter((s) => s.host === SOURCE.host)).toHaveLength(0);
	});

	it("stops, and records nothing, when fewer rows reach the target than the source holds", async () => {
		scenario({ stagedRows: 41 });
		await expect(copyTenantDatabase(SOURCE, TARGET, "shield360_t_x", {})).rejects.toThrow(/41 rows reached the target of 42/);
		expect(mockStatements.some((s) => s.sql.startsWith("INSERT INTO shield360_t_x."))).toBe(false);
		expect(mockStatements.some((s) => s.sql.startsWith("INSERT INTO shield360_move.ledger"))).toBe(false);
	});

	it("refuses a database name that is not a plain identifier", async () => {
		await expect(copyTenantDatabase(SOURCE, TARGET, "x; DROP DATABASE y", {})).rejects.toThrow();
	});
});
