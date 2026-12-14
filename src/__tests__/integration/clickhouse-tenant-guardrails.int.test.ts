/**
 * SHIELD: tenant ClickHouse limits against a real ClickHouse and PostgreSQL.
 *
 * Skipped unless SHIELD360_CH_INTEGRATION=1. To run it (docs/runbooks/clickhouse-hardening.md):
 *
 *   ClickHouse 24.4 with deploy/k8s/shield360-qa/clickhouse.yaml's two
 *   ConfigMaps mounted (config.d/custom-config.xml, users.d/shield360-profiles.xml),
 *   CLICKHOUSE_USER=shield360, CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT=1;
 *   PostgreSQL with `prisma migrate deploy` applied; then
 *
 *   SHIELD360_CH_INTEGRATION=1 DATABASE_URL=postgresql://... \
 *   INIT_DB_HOST=localhost INIT_DB_PORT=18123 INIT_DB_USERNAME=shield360 INIT_DB_PASSWORD=... \
 *   npx jest src/__tests__/integration/clickhouse-tenant-guardrails.int.test.ts
 *
 * It provisions one tenant the new way and makes one the old way (a login with
 * no profile), runs the deploy-time reconcile twice, the app's real ClickHouse
 * migrations as each tenant, and checks what each login may and may not do.
 *
 * SHIELD: plans — with a second server (deploy/k8s/shield360-qa/clickhouse-free.yaml's
 * ConfigMaps) and FREE_DB_HOST/FREE_DB_PORT/FREE_DB_USERNAME/FREE_DB_PASSWORD
 * set, it also provisions a free tenant there, moves it to the paid server as
 * an upgrade does, and drops the retired database with its read login and quota.
 */
import { createClient, type ClickHouseClient } from "@clickhouse/client";

jest.mock("server-only", () => ({}));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn(async () => null) }));

const enabled = process.env.SHIELD360_CH_INTEGRATION === "1";
const describeIf = enabled ? describe : describe.skip;

jest.setTimeout(300_000);

describeIf("tenant ClickHouse limits (integration)", () => {
	const suffix = Date.now().toString(36);
	const env = process.env;
	let admin: ClickHouseClient;
	let prisma: typeof import("@/lib/prisma").default;
	const created: { userId?: string; orgId?: string; projectIds: string[] } = { projectIds: [] };

	const url = () => `http://${env.INIT_DB_HOST}:${env.INIT_DB_PORT}`;
	async function rows<T>(client: ClickHouseClient, query: string): Promise<T[]> {
		const result = await client.query({ query, format: "JSONEachRow" });
		return (await result.json()) as T[];
	}
	function login(username: string, password: string) {
		return createClient({ url: url(), username, password });
	}

	beforeAll(async () => {
		env.SHIELD360_EDITION = "cloud";
		env.SHIELD360_CLICKHOUSE_READ_USERS = "on";
		env.NEXTAUTH_SECRET = env.NEXTAUTH_SECRET || "integration-secret";
		prisma = (await import("@/lib/prisma")).default;
		admin = createClient({ url: url(), username: env.INIT_DB_USERNAME, password: env.INIT_DB_PASSWORD });

		const user = await prisma.user.create({ data: { email: `ch-guardrails-${suffix}@example.test` } });
		created.userId = user.id;
		const org = await prisma.organisation.create({ data: { name: `chg ${suffix}`, slug: `chg-${suffix}`, createdByUserId: user.id } });
		created.orgId = org.id;
	});

	afterAll(async () => {
		const { tenantDatabaseName, tenantUserName, tenantReadUserName } = await import("@/lib/tenancy/provision-names");
		const free = env.FREE_DB_PASSWORD
			? createClient({ url: `http://${env.FREE_DB_HOST}:${env.FREE_DB_PORT}`, username: env.FREE_DB_USERNAME, password: env.FREE_DB_PASSWORD })
			: null;
		for (const projectId of created.projectIds) {
			const username = tenantUserName(projectId);
			for (const statement of [
				`DROP QUOTA IF EXISTS ${username}_quota`,
				`DROP USER IF EXISTS ${tenantReadUserName(username)}`,
				`DROP USER IF EXISTS ${username}`,
				`DROP DATABASE IF EXISTS ${tenantDatabaseName(projectId)} SYNC`,
			]) {
				await free?.command({ query: statement }).catch(() => undefined);
			}
		}
		await free?.close();
		await prisma.retiredTenantDatabase.deleteMany({ where: { projectId: { in: created.projectIds } } }).catch(() => undefined);
		for (const projectId of created.projectIds) {
			const username = tenantUserName(projectId);
			for (const statement of [
				`DROP QUOTA IF EXISTS ${username}_quota`,
				`DROP USER IF EXISTS ${tenantReadUserName(username)}`,
				`DROP USER IF EXISTS ${username}`,
				`DROP DATABASE IF EXISTS ${tenantDatabaseName(projectId)} SYNC`,
			]) {
				await admin.command({ query: statement }).catch(() => undefined);
			}
		}
		if (created.orgId) await prisma.organisation.delete({ where: { id: created.orgId } }).catch(() => undefined);
		if (created.userId) await prisma.user.delete({ where: { id: created.userId } }).catch(() => undefined);
		const { closeClickhousePools } = await import("@/lib/platform/clickhouse/clickhouse-client");
		const { closeOpenPlaitRuntimes } = await import("@/lib/platform/openplait");
		await closeClickhousePools();
		await closeOpenPlaitRuntimes();
		await admin.close();
		await prisma.$disconnect();
	});

	async function newProject(name: string) {
		const project = await prisma.project.create({
			data: { name, slug: `${name}-${suffix}`, organisationId: created.orgId! },
		});
		created.projectIds.push(project.id);
		return project;
	}

	async function legacyTenant() {
		// What provisioning made before the limits: a login with no profile.
		const project = await newProject("legacy");
		const { tenantDatabaseName, tenantUserName } = await import("@/lib/tenancy/provision-names");
		const database = tenantDatabaseName(project.id);
		const username = tenantUserName(project.id);
		const password = `legacy${suffix}pw`;
		await admin.command({ query: `CREATE DATABASE IF NOT EXISTS ${database}` });
		await admin.command({ query: `CREATE USER OR REPLACE ${username} IDENTIFIED WITH sha256_password BY '${password}'` });
		await admin.command({ query: `GRANT SELECT, INSERT, ALTER, CREATE, DROP, TRUNCATE, OPTIMIZE, SHOW ON ${database}.* TO ${username}` });
		await prisma.projectEnvironment.upsert({
			where: { projectId_name: { projectId: project.id, name: "production" } },
			create: { projectId: project.id, name: "production" },
			update: {},
		});
		const config = await prisma.databaseConfig.create({
			data: {
				name: "Default DB", environment: "production", host: env.INIT_DB_HOST!, port: String(env.INIT_DB_PORT),
				database, username, password, projectId: project.id, createdByUserId: created.userId!,
			},
		});
		return { config, database, username, password };
	}

	async function settingsOf(client: ClickHouseClient) {
		const result = await rows<{ name: string; value: string }>(
			client,
			"SELECT name, value FROM system.settings WHERE name IN ('max_memory_usage','max_execution_time','max_rows_to_read','max_result_rows','max_concurrent_queries_for_user')"
		);
		return Object.fromEntries(result.map((r) => [r.name, r.value]));
	}

	it("puts a login made before the limits under them, idempotently, and migrates as it", async () => {
		const legacy = await legacyTenant();
		const before = login(legacy.username, legacy.password);
		expect((await settingsOf(before)).max_execution_time).toBe("0");

		const { reconcileTenantClickHouseLimits } = await import("@/lib/tenancy/clickhouse-reconcile");
		const first = await reconcileTenantClickHouseLimits();
		const second = await reconcileTenantClickHouseLimits();
		const mine = (s: typeof first) => s.failed.filter((f) => f.databaseConfigId === legacy.config.id);
		expect(mine(first)).toEqual([]);
		expect(mine(second)).toEqual([]);

		const settings = await settingsOf(before);
		expect(settings).toMatchObject({ max_execution_time: "1800", max_memory_usage: "3000000000", max_concurrent_queries_for_user: "64" });
		await before.close();

		// The app's real migrations, as the tenant's own login, under its profile and quota.
		const migrations = (await import("@/clickhouse/migrations")).default;
		await migrations(legacy.config.id);
		const tables = await rows<{ name: string }>(admin, `SELECT name FROM system.tables WHERE database = '${legacy.database}'`);
		expect(tables.length).toBeGreaterThan(20);

		const quota = await rows<{ apply_to_list: string[] }>(admin, `SELECT apply_to_list FROM system.quotas WHERE name = '${legacy.username}_quota'`);
		expect(quota[0]?.apply_to_list.sort()).toEqual([legacy.username, `${legacy.username}_ro`].sort());
	});

	it("provisions a new tenant with its profile, read login and quota, and reads run as the read login", async () => {
		const project = await newProject("fresh");
		const { provisionTenantDatabase } = await import("@/lib/tenancy/provision");
		const result = await provisionTenantDatabase({ projectId: project.id, userId: created.userId! });
		expect(result.provisioned).toBe(true);
		if (!result.provisioned) return;

		const credential = await prisma.databaseConfigReadCredential.findUnique({ where: { databaseConfigId: result.databaseConfigId } });
		expect(credential?.passwordEncrypted.startsWith("enc:v1:")).toBe(true);

		const { dataCollector } = await import("@/lib/platform/common");
		const { queryConnectorTraces } = await import("@/lib/platform/connectors/datasource/clickhouse/direct-read");
		const { widgetQuerySettings } = await import("@/lib/platform/manage-dashboard/widget-sql-safety");
		const { clearReadCredentialCache } = await import("@/lib/tenancy/read-credentials");
		clearReadCredentialCache();

		// OpenPlait sends readonly=1 and its own caps; the read profile must accept them.
		const viaOpenPlait = await dataCollector({ query: "SELECT currentUser() AS u" }, "query", result.databaseConfigId);
		expect(viaOpenPlait.err).toBeFalsy();
		expect((viaOpenPlait.data as { u: string }[])[0].u).toBe(credential!.username);

		// Dashboard SQL on the direct client, with the dashboard's own settings.
		const viaDirect = await queryConnectorTraces("SELECT currentUser() AS u", result.databaseConfigId, {
			clickhouse_settings: widgetQuerySettings(),
		});
		expect(viaDirect.err).toBeFalsy();
		expect((viaDirect.data as { u: string }[])[0].u).toBe(credential!.username);

		// A statement that slipped past every SQL check still cannot write.
		const write = await queryConnectorTraces(`CREATE TABLE ${result.database}.planted (a UInt8) ENGINE = Memory`, result.databaseConfigId);
		expect(String(write.err)).toMatch(/Not enough privileges|ACCESS_DENIED/);

		// Writes keep the read-write login.
		const insert = await dataCollector({ query: `SELECT currentUser() AS u` }, "exec", result.databaseConfigId);
		expect(insert.err).toBeFalsy();
	});

	it("keeps tenant logins out of other tenants' query text and the user list", async () => {
		const legacy = await prisma.databaseConfig.findFirst({ where: { projectId: created.projectIds[0] } });
		const client = login(legacy!.username, legacy!.password!);
		await expect(rows(client, "SELECT count() FROM system.query_log")).rejects.toThrow(/Not enough privileges/);
		await expect(rows(client, "SELECT count() FROM system.users")).rejects.toThrow(/Not enough privileges/);
		await expect(rows(client, "SELECT count() FROM system.processes")).rejects.toThrow(/Not enough privileges/);
		await expect(rows(client, "SELECT count() FROM information_schema.tables")).rejects.toThrow(/Not enough privileges/);
		// What the app reads: only its own database shows.
		const dbs = await rows<{ name: string }>(client, "SELECT name FROM system.databases WHERE name NOT IN ('system', 'INFORMATION_SCHEMA', 'information_schema')");
		expect(dbs.map((d) => d.name)).toEqual([legacy!.database]);
		const tables = await rows<{ database: string }>(client, "SELECT DISTINCT database FROM system.tables WHERE database NOT IN ('system', 'INFORMATION_SCHEMA', 'information_schema')");
		expect(tables.map((t) => t.database)).toEqual([legacy!.database]);
		// And a query cannot lift its caps, or set them to 0 (unlimited).
		await expect(rows(client, "SELECT 1 SETTINGS max_execution_time = 0")).rejects.toThrow(/shouldn't be less than 1/);
		await expect(rows(client, "SELECT 1 SETTINGS max_memory_usage = 100000000000")).rejects.toThrow(/shouldn't be greater than/);
		await client.close();
	});

	const itWithFree = process.env.FREE_DB_PASSWORD ? it : it.skip;

	itWithFree("gives a free tenant its guardrails on the free server, and again on the paid server when it upgrades", async () => {
		const freeAdmin = createClient({ url: `http://${env.FREE_DB_HOST}:${env.FREE_DB_PORT}`, username: env.FREE_DB_USERNAME, password: env.FREE_DB_PASSWORD });
		try {
			const project = await newProject("freeplan");
			const { provisionTenantDatabase } = await import("@/lib/tenancy/provision");
			const { tenantUserName } = await import("@/lib/tenancy/provision-names");
			const { openDatabaseConfigPassword } = await import("@/lib/tenancy/db-config-password");
			const { clearReadCredentialCache } = await import("@/lib/tenancy/read-credentials");
			const { dataCollector } = await import("@/lib/platform/common");
			const username = tenantUserName(project.id);

			const result = await provisionTenantDatabase({ projectId: project.id, userId: created.userId!, tier: "free" });
			expect(result.provisioned).toBe(true);
			if (!result.provisioned) return;
			const config = await prisma.databaseConfig.findUniqueOrThrow({ where: { id: result.databaseConfigId } });
			expect(config.host).toBe(env.FREE_DB_HOST);
			expect(String(config.port)).toBe(String(env.FREE_DB_PORT));
			expect(config.password?.startsWith("enc:v1:")).toBe(true);

			// On the free server: the profile on the login, the read login and the quota.
			const freeUsers = await rows<{ name: string }>(freeAdmin, `SELECT name FROM system.users WHERE name IN ('${username}', '${username}_ro')`);
			expect(freeUsers.map((u) => u.name).sort()).toEqual([username, `${username}_ro`]);
			const freeQuota = await rows<{ apply_to_list: string[] }>(freeAdmin, `SELECT apply_to_list FROM system.quotas WHERE name = '${username}_quota'`);
			expect(freeQuota[0]?.apply_to_list.sort()).toEqual([username, `${username}_ro`].sort());
			const own = createClient({ url: `http://${config.host}:${config.port}`, username, password: openDatabaseConfigPassword(config.password) });
			expect((await settingsOf(own)).max_execution_time).toBe("1800");
			await own.close();
			const firstCredential = await prisma.databaseConfigReadCredential.findUniqueOrThrow({ where: { databaseConfigId: config.id } });
			clearReadCredentialCache();
			const freeRead = await dataCollector({ query: "SELECT currentUser() AS u" }, "query", config.id);
			expect(freeRead.err).toBeFalsy();
			expect((freeRead.data as { u: string }[])[0].u).toBe(`${username}_ro`);

			// Upgrade: the same config moves to the paid server with fresh logins under the same limits.
			const { dropRetiredDatabases, retargetDatabaseConfig } = await import("@/lib/tenancy/retarget");
			expect(await retargetDatabaseConfig(config.id, "paid", 0)).toEqual({ databaseConfigId: config.id, from: "free", to: "paid" });
			const moved = await prisma.databaseConfig.findUniqueOrThrow({ where: { id: config.id } });
			expect(moved.host).toBe(env.INIT_DB_HOST);
			expect(String(moved.port)).toBe(String(env.INIT_DB_PORT));
			expect(moved.password?.startsWith("enc:v1:")).toBe(true);
			const paidQuota = await rows<{ apply_to_list: string[] }>(admin, `SELECT apply_to_list FROM system.quotas WHERE name = '${username}_quota'`);
			expect(paidQuota[0]?.apply_to_list.sort()).toEqual([username, `${username}_ro`].sort());
			const secondCredential = await prisma.databaseConfigReadCredential.findUniqueOrThrow({ where: { databaseConfigId: config.id } });
			expect(secondCredential.passwordEncrypted).not.toBe(firstCredential.passwordEncrypted);
			clearReadCredentialCache();
			const paidRead = await dataCollector({ query: "SELECT currentUser() AS u" }, "query", config.id);
			expect(paidRead.err).toBeFalsy();
			expect((paidRead.data as { u: string }[])[0].u).toBe(`${username}_ro`);
			const paidWrite = await dataCollector({ query: "SELECT currentUser() AS u" }, "exec", config.id);
			expect(paidWrite.err).toBeFalsy();
			const paidOwn = login(username, openDatabaseConfigPassword(moved.password));
			expect((await settingsOf(paidOwn)).max_execution_time).toBe("1800");
			await paidOwn.close();

			// The retired database on the free server goes with its read login and quota.
			const dropped = await dropRetiredDatabases(new Date(Date.now() + 60_000));
			expect(dropped.errors).toBe(0);
			expect(dropped.dropped).toBeGreaterThanOrEqual(1);
			const left = await rows<{ name: string }>(freeAdmin, `SELECT name FROM system.users WHERE name IN ('${username}', '${username}_ro')`);
			expect(left).toEqual([]);
			expect(await rows(freeAdmin, `SELECT name FROM system.quotas WHERE name = '${username}_quota'`)).toEqual([]);
			expect(await rows(freeAdmin, `SELECT name FROM system.databases WHERE name = '${config.database}'`)).toEqual([]);
		} finally {
			await freeAdmin.close();
		}
	});
});
