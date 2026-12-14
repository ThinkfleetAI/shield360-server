import {
	TENANT_PROFILE,
	TENANT_READ_PROFILE,
	applyTenantLimits,
	assertSafeIdentifier,
	ensureTenantProfiles,
	tenantClickHouseLimits,
	tenantGuardrailDropStatements,
	backgroundClickHouseLimits,
	backgroundLoginStatements,
	backgroundProfileStatements,
	tenantLoginStatements,
	tenantProfileStatements,
	tenantQuotaName,
} from "@/lib/tenancy/clickhouse-guardrails";
import { adminConnectionForHost, platformClickHouseAdmin } from "@/lib/tenancy/clickhouse-admin";
import { connectionCacheKey, isReadLogin, markReadLogin } from "@/lib/tenancy/read-login-marker";

describe("tenantClickHouseLimits", () => {
	it("has defaults sized for dashboards, ingest and exports", () => {
		expect(tenantClickHouseLimits({})).toEqual({
			maxMemoryBytes: 3_000_000_000,
			maxConcurrentQueries: 64,
			readWrite: { maxExecutionSeconds: 1800, maxRowsToRead: 20_000_000_000 },
			read: { maxExecutionSeconds: 300, maxRowsToRead: 1_000_000_000, maxResultRows: 10_000_000 },
			quota: { selects: 6000, executionSeconds: 1800, readRows: 10_000_000_000, resultRows: 500_000_000 },
		});
	});

	it("takes every limit from the environment", () => {
		const limits = tenantClickHouseLimits({
			SHIELD360_CH_TENANT_MAX_MEMORY_BYTES: "5000000000",
			SHIELD360_CH_TENANT_MAX_CONCURRENT_QUERIES: "10",
			SHIELD360_CH_TENANT_MAX_EXECUTION_SECONDS: "900",
			SHIELD360_CH_TENANT_MAX_ROWS_TO_READ: "50000000000",
			SHIELD360_CH_TENANT_READ_MAX_EXECUTION_SECONDS: "120",
			SHIELD360_CH_TENANT_READ_MAX_ROWS_TO_READ: "200000000",
			SHIELD360_CH_TENANT_READ_MAX_RESULT_ROWS: "500000",
			SHIELD360_CH_TENANT_QUOTA_SELECTS_PER_MINUTE: "100",
			SHIELD360_CH_TENANT_QUOTA_EXECUTION_SECONDS_PER_MINUTE: "60",
			SHIELD360_CH_TENANT_QUOTA_READ_ROWS_PER_MINUTE: "1000",
			SHIELD360_CH_TENANT_QUOTA_RESULT_ROWS_PER_MINUTE: "10",
		});
		expect(limits).toEqual({
			maxMemoryBytes: 5_000_000_000,
			maxConcurrentQueries: 10,
			readWrite: { maxExecutionSeconds: 900, maxRowsToRead: 50_000_000_000 },
			read: { maxExecutionSeconds: 120, maxRowsToRead: 200_000_000, maxResultRows: 500_000 },
			quota: { selects: 100, executionSeconds: 60, readRows: 1000, resultRows: 10 },
		});
	});

	// A constraint below what the app itself sends would make ClickHouse
	// refuse every one of those queries.
	it("never caps below what the app's own queries ask for", () => {
		const limits = tenantClickHouseLimits({
			SHIELD360_CH_TENANT_MAX_MEMORY_BYTES: "1000",
			SHIELD360_CH_TENANT_READ_MAX_EXECUTION_SECONDS: "5",
			SHIELD360_CH_TENANT_READ_MAX_ROWS_TO_READ: "10",
			SHIELD360_CH_TENANT_READ_MAX_RESULT_ROWS: "10",
			SHIELD360_CH_TENANT_MAX_EXECUTION_SECONDS: "5",
			OPENPLAIT_CLICKHOUSE_QUERY_TIMEOUT_MS: "90000",
			OPENPLAIT_CLICKHOUSE_MAX_ROWS_TO_READ: "20000000",
			OPENPLAIT_CLICKHOUSE_MAX_RESULT_ROWS: "200000",
			SHIELD360_WIDGET_QUERY_MAX_MEMORY_BYTES: "2500000000",
		});
		expect(limits.maxMemoryBytes).toBe(2_500_000_000);
		expect(limits.read).toEqual({ maxExecutionSeconds: 90, maxRowsToRead: 20_000_000, maxResultRows: 200_000 });
		expect(limits.readWrite.maxExecutionSeconds).toBe(90);
	});

	it("ignores values that are not positive whole numbers", () => {
		const limits = tenantClickHouseLimits({
			SHIELD360_CH_TENANT_MAX_CONCURRENT_QUERIES: "-1",
			SHIELD360_CH_TENANT_MAX_EXECUTION_SECONDS: "0",
			SHIELD360_CH_TENANT_READ_MAX_RESULT_ROWS: "lots",
			SHIELD360_CH_TENANT_QUOTA_SELECTS_PER_MINUTE: "1.5",
		});
		expect(limits.maxConcurrentQueries).toBe(64);
		expect(limits.readWrite.maxExecutionSeconds).toBe(1800);
		expect(limits.read.maxResultRows).toBe(10_000_000);
		expect(limits.quota.selects).toBe(6000);
	});

	it("lets a quota counter be switched off with 0", () => {
		expect(tenantClickHouseLimits({ SHIELD360_CH_TENANT_QUOTA_READ_ROWS_PER_MINUTE: "0" }).quota.readRows).toBe(0);
	});
});

describe("tenantProfileStatements", () => {
	const statements = tenantProfileStatements(tenantClickHouseLimits({}));

	it("creates each profile if missing, then sets it, never replacing it", () => {
		expect(statements.map((s) => s.replace(/ SETTINGS max_.*$/, ""))).toEqual([
			`CREATE SETTINGS PROFILE IF NOT EXISTS ${TENANT_PROFILE}`,
			`ALTER SETTINGS PROFILE ${TENANT_PROFILE}`,
			`CREATE SETTINGS PROFILE IF NOT EXISTS ${TENANT_READ_PROFILE}`,
			`ALTER SETTINGS PROFILE ${TENANT_READ_PROFILE}`,
		]);
		expect(statements.join("\n")).not.toMatch(/OR REPLACE/);
	});

	// 0 means unlimited to ClickHouse, so MAX alone would let a query lift a cap.
	it("constrains every cap to MIN 1 and MAX its value", () => {
		expect(statements[1]).toBe(
			"ALTER SETTINGS PROFILE shield360_tenant SETTINGS max_memory_usage = 3000000000 MIN 1 MAX 3000000000, " +
				"max_concurrent_queries_for_user = 64 MIN 1 MAX 64, cancel_http_readonly_queries_on_client_close = 1, max_execution_time = 1800 MIN 1 MAX 1800, " +
				"max_rows_to_read = 20000000000 MIN 1 MAX 20000000000"
		);
		expect(statements[3]).toBe(
			"ALTER SETTINGS PROFILE shield360_tenant_read SETTINGS max_memory_usage = 3000000000 MIN 1 MAX 3000000000, " +
				"max_concurrent_queries_for_user = 64 MIN 1 MAX 64, cancel_http_readonly_queries_on_client_close = 1, max_execution_time = 300 MIN 1 MAX 300, " +
				"max_rows_to_read = 1000000000 MIN 1 MAX 1000000000, max_result_rows = 10000000 MIN 1 MAX 10000000"
		);
	});

	// The app sends readonly=1 on every read; a profile with readonly set refuses it.
	it("does not set readonly on the read profile", () => {
		expect(statements[3]).not.toMatch(/(^|[ ,])readonly\s*=/);
	});

	// SHIELD: tenant logins do not inherit the default profile, where this was set alone.
	it("stops a read on the server once its client has gone, on every tenant profile", () => {
		for (const statement of [...statements, ...backgroundProfileStatements(backgroundClickHouseLimits({}))]) {
			expect(statement).toContain("cancel_http_readonly_queries_on_client_close = 1");
		}
	});

	it("leaves no row cap off the read-write profile that would break exports", () => {
		expect(statements[1]).not.toMatch(/max_result_rows/);
	});
});

describe("tenantLoginStatements", () => {
	const limits = tenantClickHouseLimits({});

	it("puts both logins under their profiles and one shared per-minute quota", () => {
		expect(tenantLoginStatements({ username: "t_abc", readUsername: "t_abc_ro" }, limits)).toEqual([
			"ALTER USER t_abc SETTINGS PROFILE 'shield360_tenant'",
			"ALTER USER t_abc_ro SETTINGS PROFILE 'shield360_tenant_read'",
			"CREATE QUOTA IF NOT EXISTS t_abc_quota FOR INTERVAL 1 minute MAX query_selects = 6000, execution_time = 1800, read_rows = 10000000000, result_rows = 500000000 TO t_abc, t_abc_ro",
			"ALTER QUOTA t_abc_quota FOR INTERVAL 1 minute MAX query_selects = 6000, execution_time = 1800, read_rows = 10000000000, result_rows = 500000000 TO t_abc, t_abc_ro",
		]);
	});

	it("covers the read-write login alone when there is no read login", () => {
		const statements = tenantLoginStatements({ username: "t_abc" }, limits);
		expect(statements).toHaveLength(3);
		expect(statements[2]).toMatch(/TO t_abc$/);
	});

	it("leaves a switched-off counter out, and drops the quota when every counter is off", () => {
		const some = tenantLoginStatements({ username: "t_abc" }, { ...limits, quota: { ...limits.quota, readRows: 0 } });
		expect(some[1]).not.toMatch(/read_rows/);
		const none = tenantLoginStatements({ username: "t_abc" }, { ...limits, quota: { selects: 0, executionSeconds: 0, readRows: 0, resultRows: 0 } });
		expect(none).toEqual(["ALTER USER t_abc SETTINGS PROFILE 'shield360_tenant'", "DROP QUOTA IF EXISTS t_abc_quota"]);
	});

	it("refuses anything that is not a plain identifier", () => {
		expect(() => tenantLoginStatements({ username: "t_abc; DROP USER x" }, limits)).toThrow(/identifier/);
		expect(() => tenantLoginStatements({ username: "t_abc", readUsername: "Robert'); --" }, limits)).toThrow(/identifier/);
		expect(() => assertSafeIdentifier("")).toThrow();
		expect(() => assertSafeIdentifier("a".repeat(64))).toThrow();
	});
});

describe("running the statements", () => {
	it("runs the profiles and a tenant's limits in order through the runner it is given", async () => {
		const run = jest.fn(async () => undefined);
		await ensureTenantProfiles(run, tenantClickHouseLimits({}));
		await applyTenantLimits(run, { username: "t_x" }, tenantClickHouseLimits({}));
		expect(run).toHaveBeenCalledTimes(7);
		expect((run.mock.calls as unknown as string[][])[4][0]).toBe("ALTER USER t_x SETTINGS PROFILE 'shield360_tenant'");
	});

	it("stops at the first statement ClickHouse refuses", async () => {
		const run = jest.fn().mockRejectedValueOnce(new Error("no access"));
		await expect(ensureTenantProfiles(run, tenantClickHouseLimits({}))).rejects.toThrow("no access");
		expect(run).toHaveBeenCalledTimes(1);
	});
});

describe("offboarding", () => {
	it("drops the tenant's quota and read login", () => {
		expect(tenantGuardrailDropStatements({ username: "t_abc", readUsername: "t_abc_ro" })).toEqual([
			"DROP QUOTA IF EXISTS t_abc_quota",
			"DROP USER IF EXISTS t_abc_ro",
			"DROP QUOTA IF EXISTS t_abc_bg_quota",
			"DROP USER IF EXISTS t_abc_bg",
		]);
		expect(tenantQuotaName("t_abc")).toBe("t_abc_quota");
	});
});

// SHIELD: the background login (span rollup backfill, background queries).
describe("background login", () => {
	it("has its own profile: two threads, a lower memory cap, two queries at a time", () => {
		const limits = backgroundClickHouseLimits({});
		const [create, alter] = backgroundProfileStatements(limits);
		expect(create).toContain("CREATE SETTINGS PROFILE IF NOT EXISTS shield360_tenant_background SETTINGS");
		expect(create).toContain("max_threads = 2 MIN 1 MAX 2");
		expect(create).toContain("max_memory_usage = 1500000000 MIN 1 MAX 1500000000");
		expect(create).toContain("max_concurrent_queries_for_user = 2 MIN 1 MAX 2");
		expect(alter).toMatch(/^ALTER SETTINGS PROFILE shield360_tenant_background/);
	});

	it("never allows more memory than the tenant itself", () => {
		expect(backgroundClickHouseLimits({ SHIELD360_CH_BACKGROUND_MAX_MEMORY_BYTES: "9000000000" }).maxMemoryBytes).toBe(3_000_000_000);
	});

	it("has its own quota, apart from the one ingest and the pages share", () => {
		const statements = backgroundLoginStatements("t_abc", backgroundClickHouseLimits({}));
		expect(statements[0]).toBe("ALTER USER t_abc_bg SETTINGS PROFILE 'shield360_tenant_background'");
		expect(statements[1]).toBe(
			"CREATE QUOTA IF NOT EXISTS t_abc_bg_quota FOR INTERVAL 1 minute MAX query_selects = 600, execution_time = 300, read_rows = 2000000000 TO t_abc_bg"
		);
		expect(statements.join("\n")).not.toContain("t_abc_quota");
		expect(() => backgroundLoginStatements("t_abc; DROP USER x", backgroundClickHouseLimits({}))).toThrow(/identifier/);
	});
});

describe("clickhouse-admin", () => {
	const env = { INIT_DB_HOST: "clickhouse", INIT_DB_PORT: "8123", INIT_DB_USERNAME: "shield360", INIT_DB_PASSWORD: "pw" };

	it("administers the server named by INIT_DB_* and nothing else", () => {
		expect(adminConnectionForHost("clickhouse", "8123", env)).toEqual(platformClickHouseAdmin(env));
		expect(adminConnectionForHost("clickhouse", 8123, env)).not.toBeNull();
		expect(adminConnectionForHost("customer.example.com", "8123", env)).toBeNull();
		expect(adminConnectionForHost("clickhouse", "9000", env)).toBeNull();
	});

	it("administers nothing without an administrator password", () => {
		expect(adminConnectionForHost("clickhouse", "8123", { ...env, INIT_DB_PASSWORD: "" })).toBeNull();
	});
});

describe("read-login-marker", () => {
	it("keeps a read login's connections apart from the config's own", () => {
		const config = { id: "c1", username: "t_a" };
		const reader = markReadLogin({ ...config, username: "t_a_ro" });
		expect(isReadLogin(reader)).toBe(true);
		expect(isReadLogin(config)).toBe(false);
		expect(connectionCacheKey("c1", config)).toBe("c1");
		expect(connectionCacheKey("c1", reader)).toBe("c1#read");
		// Not enumerable: never serialised along with the config.
		expect(Object.keys(reader)).toEqual(["id", "username"]);
	});
});
