import "server-only";


import prisma from "@/lib/prisma";
import migrations from "@/clickhouse/migrations";
import { sealDatabaseConfigPassword } from "@/lib/tenancy/db-config-password";
import { isCloudEdition } from "@/lib/edition";
import { consoleLog } from "@/utils/log";
import { tenantDatabaseName, tenantUserName } from "@/lib/tenancy/provision-names";
import { isGeneratedClickHousePassword, newClickHousePassword } from "@/lib/tenancy/clickhouse-password";
// SHIELD: plans — the server is chosen by plan (paid INIT_DB_*, free FREE_DB_*).
import {
	provisioningAdmin,
	withClickHouseAdmin,
	type ClickHouseAdminConnection,
	type TenantTier,
} from "@/lib/tenancy/clickhouse-admin";
// SHIELD: tenant logins run under settings profiles and a quota, and get a
// SELECT-only twin for reads (clickhouse-guardrails, read-credentials).
import {
	applyTenantLimits,
	assertSafeIdentifier,
	ensureTenantProfiles,
	tenantClickHouseLimits,
	TENANT_PROFILE,
} from "@/lib/tenancy/clickhouse-guardrails";
import { ensureTenantReadLogin, readUsersMode } from "@/lib/tenancy/read-credentials";

/**
 * Giving a new tenant its own ClickHouse database.
 *
 * In the cloud edition nobody is asked to connect a database: they signed up
 * for a hosted product, and a connection form is an operator's job leaking
 * into a customer's first five minutes. An installed deployment is the
 * opposite — it owns its own ClickHouse and must be told where it is — so this
 * does nothing outside the cloud edition and the form remains the way in.
 *
 * One database per tenant, all on the one server. The database is the
 * isolation boundary: a query is scoped by the connection it runs on rather
 * than by a predicate somebody has to remember, so a forgotten filter returns
 * nothing instead of somebody else's telemetry. Each tenant also gets its own
 * ClickHouse user, granted on its own database alone, so one leaked row does
 * not open the rest.
 */

/**
 * The signals a tenant's own ClickHouse serves, matching what the seed binds
 * for the seeded project.
 */
const TENANT_SIGNALS = ["traces", "logs", "metrics", "intelligence"] as const;

/** Whether this deployment provisions tenants for itself. */
export function autoProvisionsTenants(): boolean {
	return isCloudEdition() && Boolean(process.env.INIT_DB_PASSWORD);
}

// SHIELD: the names live in provision-names so deletion can recognise them.
export { tenantDatabaseName };

/** Identifiers are interpolated into DDL, so nothing else may ever reach it. */
export { assertSafeIdentifier };

/**
 * SHIELD: plans — the tenant's database and login on one server. Target-
 * agnostic: initial provisioning and an upgrade's move to the paid server
 * both come through here, so whatever a login must carry (settings profile,
 * quota, read login) is added in one place.
 */
export async function createTenantDatabaseOn(
	admin: ClickHouseAdminConnection,
	tenant: { database: string; username: string; password: string }
): Promise<void> {
	assertSafeIdentifier(tenant.database);
	assertSafeIdentifier(tenant.username);
	if (!isGeneratedClickHousePassword(tenant.password)) throw new Error("Refusing a tenant password not generated here");
	await withClickHouseAdmin(admin, async (run) => {
		await run(`CREATE DATABASE IF NOT EXISTS ${tenant.database}`);
		// SHIELD: the profile has to exist on this server before a user can name it.
		await ensureTenantProfiles(run);
		// CREATE OR REPLACE rather than CREATE IF NOT EXISTS: a retry after a
		// half-finished attempt must end with a password we know, not one that
		// was generated and lost on the previous pass.
		// SHIELD: created under the tenant profile, never without it.
		await run(
			`CREATE USER OR REPLACE ${tenant.username} IDENTIFIED WITH sha256_password BY '${tenant.password}' SETTINGS PROFILE '${TENANT_PROFILE}'`
		);
		await run(
			`GRANT SELECT, INSERT, ALTER, CREATE, DROP, TRUNCATE, OPTIMIZE, SHOW ON ${tenant.database}.* TO ${tenant.username}`
		);
	});
}

/**
 * SHIELD: the tenant's read login and quota, on the server `admin` names (the
 * one the tenant was just created on). Not fatal: the read-write login already
 * runs under its profile from CREATE USER, and the migrate step's reconcile
 * (clickhouse-reconcile.ts) finishes whatever this could not.
 */
export async function applyTenantReadLoginAndQuota(
	admin: ClickHouseAdminConnection,
	tenant: { databaseConfigId: string; database: string; username: string }
): Promise<void> {
	const { databaseConfigId, database, username } = tenant;
	try {
		await withClickHouseAdmin(admin, async (run) => {
			const limits = tenantClickHouseLimits();
			let readUsername: string | null = null;
			if (readUsersMode() !== "off") {
				readUsername = (await ensureTenantReadLogin(run, { databaseConfigId, database, username })).readUsername;
			}
			await applyTenantLimits(run, { username, readUsername }, limits);
		});
	} catch (error) {
		consoleLog(
			`Tenant ${databaseConfigId}: read login or quota not set yet (the migrate step retries): ${
				error instanceof Error ? error.message : String(error)
			}`
		);
	}
}

/** Never guessed, free of quoting problems, and accepted by ClickHouse Cloud (clickhouse-password.ts). */
export function newTenantPassword(): string {
	return newClickHousePassword();
}

/** SHIELD: plans — which server a project's tenant belongs on: free for a Personal organisation. */
export async function tenantTierForProject(projectId: string): Promise<TenantTier> {
	const project = await prisma.project.findUnique({ where: { id: projectId }, select: { organisationId: true } });
	if (!project) return "paid";
	const { provisionsAtCreation } = await import("@/lib/tenancy/provision-policy");
	return (await provisionsAtCreation(project.organisationId)) ? "paid" : "free";
}

/**
 * Point every signal at this tenant's own ClickHouse.
 *
 * Source resolution fails closed when a caller names an environment and
 * nothing is bound for that signal — and every page names one. So a tenant
 * with a database but no bindings is told no connector is configured, while
 * its perfectly good ClickHouse goes unread. The seed does this for the seeded
 * project; provisioning has to do it for everybody else.
 */
export async function ensureSignalBindings(
	projectId: string,
	databaseConfigId: string,
	environment: string
): Promise<void> {
	for (const signal of TENANT_SIGNALS) {
		await prisma.telemetrySourceBinding.upsert({
			where: {
				projectId_signal_environment: { projectId, signal, environment },
			},
			create: { projectId, signal, environment, databaseConfigId },
			// Only ever rebind to the tenant's own database if nothing else is
			// routed: somebody who has pointed a signal at their own connector
			// must not have it taken back.
			update: {},
		});
	}
}

/**
 * Check the tenant can actually be used, not merely that nothing threw.
 *
 * Provisioning has been wrong three times in ways that each looked like
 * success: a database with no schema, a config with no routing, a project
 * whose onboarding could never complete. Every one of them was found by a
 * customer looking at a broken page rather than by this code, because "no
 * exception" is not the same as "works".
 *
 * So the postconditions are stated here and checked on the way out. A tenant
 * that is not usable is a failed provision, and saying so loudly beats handing
 * somebody an account that half exists.
 */
export async function assertTenantUsable(
	projectId: string,
	databaseConfigId: string,
	environment: string
): Promise<void> {
	const missing: string[] = [];

	const config = await prisma.databaseConfig.findUnique({
		where: { id: databaseConfigId },
	});
	if (!config) missing.push("database config");

	const owner = await prisma.databaseConfigUser.findFirst({
		where: { databaseConfigId },
	});
	if (!owner) missing.push("database config owner");

	const bindings = await prisma.telemetrySourceBinding.findMany({
		where: { projectId, environment },
		select: { signal: true },
	});
	const bound = new Set(bindings.map((b) => b.signal));
	for (const signal of TENANT_SIGNALS) {
		if (!bound.has(signal)) missing.push(`${signal} routing`);
	}

	// The tables the platform writes a tenant's telemetry into, checked on
	// the tenant's own connection. A migration that "ran" without creating
	// them would otherwise be found by the customer's first span going
	// nowhere.
	const { missingOtelTables } = await import("@/lib/platform/otlp/tables");
	for (const table of await missingOtelTables(databaseConfigId)) {
		missing.push(`${table} table`);
	}

	if (missing.length) {
		throw new Error(
			`Tenant ${projectId} was provisioned without: ${missing.join(", ")}`
		);
	}
}

export type ProvisionResult =
	| { provisioned: true; databaseConfigId: string; database: string }
	| { provisioned: false; reason: string };

/**
 * Create the tenant's database, its user, and the config pointing at them.
 *
 * Idempotent: re-running finds the existing config and returns it rather than
 * issuing a second database. That matters because this runs on a path a person
 * can retry — a failed sign-up, a refreshed onboarding page.
 */
export async function provisionTenantDatabase({
	projectId,
	userId,
	environment = "production",
	tier,
}: {
	projectId: string;
	userId: string;
	environment?: string;
	/** SHIELD: plans — which server; resolved from the organisation's plan when omitted. */
	tier?: TenantTier;
}): Promise<ProvisionResult> {
	if (!autoProvisionsTenants()) {
		return { provisioned: false, reason: "not-cloud-edition" };
	}

	const existing = await prisma.databaseConfig.findFirst({
		where: { projectId, environment },
		select: { id: true, database: true },
	});

	if (existing) {
		// Repair on the way past. A tenant provisioned before bindings existed
		// has a database and no routing, which reads to them as "no connector
		// is configured" — with its own ClickHouse sitting right there.
		await ensureSignalBindings(projectId, existing.id, environment);
		return {
			provisioned: true,
			databaseConfigId: existing.id,
			database: existing.database,
		};
	}

	const database = tenantDatabaseName(projectId);
	const username = tenantUserName(projectId);
	const password = newTenantPassword();
	// SHIELD: plans — a free organisation's tenant goes to the free server.
	const { admin } = provisioningAdmin(tier ?? (await tenantTierForProject(projectId)));

	await createTenantDatabaseOn(admin, { database, username, password });

	// The environment has to exist before a config can name it.
	if (prisma.projectEnvironment?.upsert) {
		await prisma.projectEnvironment.upsert({
			where: { projectId_name: { projectId, name: environment } },
			create: { projectId, name: environment },
			update: {},
		});
	}

	const config = await prisma.databaseConfig.create({
		data: {
			name: "Default DB",
			environment,
			host: admin.host,
			port: String(admin.port),
			database,
			username,
			// SHIELD: stored encrypted (db-config-password.ts).
			password: sealDatabaseConfigPassword(password),
			projectId,
			createdByUserId: userId,
		},
	});

	await ensureSignalBindings(projectId, config.id, environment);

	// SHIELD: needs the config's id, so after it exists.
	await applyTenantReadLoginAndQuota(admin, { databaseConfigId: config.id, database, username });

	await prisma.databaseConfigUser.create({
		data: {
			databaseConfigId: config.id,
			userId,
			isCurrent: true,
			canEdit: true,
			canDelete: true,
			canShare: true,
		},
	});

	// Before returning, not after: the first page the tenant sees reads these
	// tables, and a dashboard that 500s because its schema is still being
	// built is indistinguishable from a broken product.
	await migrations(config.id);

	await assertTenantUsable(projectId, config.id, environment);

	return { provisioned: true, databaseConfigId: config.id, database };
}

/**
 * Provision, but never fail the caller.
 *
 * Sign-up and organisation creation must not break because ClickHouse was
 * briefly unreachable. The tenant lands on the onboarding screen instead,
 * which is a worse first impression but a recoverable one — and the next call
 * provisions them, because this is idempotent.
 */
export async function tryProvisionTenantDatabase(
	args: Parameters<typeof provisionTenantDatabase>[0]
): Promise<ProvisionResult> {
	try {
		return await provisionTenantDatabase(args);
	} catch (error) {
		consoleLog(
			`Tenant provisioning failed for project ${args.projectId}: ${
				error instanceof Error ? error.message : String(error)
			}`
		);
		return { provisioned: false, reason: "error" };
	}
}
