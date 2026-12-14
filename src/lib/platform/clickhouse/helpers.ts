import migrations from "@/clickhouse/migrations";
import { dataCollector } from "../common";
import prisma from "@/lib/prisma";
import { withLease } from "@/lib/scheduler/lease";
import { consoleLog } from "@/utils/log";
import {
	reconcileTenantClickHouseLimits,
	type TenantGuardrailSummary,
} from "@/lib/tenancy/clickhouse-reconcile";

/**
 * Whether ClickHouse answers. Nothing else.
 *
 * This used to run the migrations too, and every page load pings — so every
 * page, in every browser tab, on every pod, walked all 41 migrations checking
 * each was already applied. Migrations now run once per deploy, on the worker;
 * see `migrateAllTenants`.
 */
export async function pingClickhouse() {
	const pingResponse = await dataCollector({}, "ping");
	if (pingResponse.data) {
		return { err: null, data: true };
	}
	return pingResponse;
}

export type TenantMigrationSummary = {
	/** False when another pod held the lease and is doing this already. */
	ran: boolean;
	migrated: number;
	failed: { databaseConfigId: string; error: string }[];
	heldBy?: string | null;
	/** SHIELD: tenant logins brought under the ClickHouse limits before migrating. */
	guardrails?: TenantGuardrailSummary;
};

const LEASE = "clickhouse-migrations";
/** Long enough to cover one tenant's migrations; renewed while work continues. */
const LEASE_TTL_MS = 5 * 60_000;

/**
 * Brings every tenant's ClickHouse schema up to date, once across the fleet.
 *
 * Every tenant, not just the first. At startup this used to migrate only
 * `getFirstDBConfig()` — so a schema change in a new release reached the first
 * customer and never any other; new tenants were migrated when created, and
 * then never again.
 *
 * One tenant failing does not stop the rest: a customer whose own ClickHouse is
 * unreachable should not hold back everyone else's upgrade. Each tenant's
 * migrations are recorded as they are applied, so a later run picks up exactly
 * where a failure left off.
 */
export async function migrateAllTenants(): Promise<TenantMigrationSummary> {
	const outcome = await withLease(LEASE, LEASE_TTL_MS, async () => {
		// SHIELD: limits first, so a tenant created before them is capped
		// before anything else runs as it. Never throws, never blocks the
		// migrations: a tenant it could not reach is reported in the summary.
		const guardrails = await reconcileTenantClickHouseLimits().catch(
			(err): TenantGuardrailSummary => ({
				ran: true,
				tenants: 0,
				readLoginsCreated: 0,
				failed: [{ databaseConfigId: "*", error: (err instanceof Error ? err.message : String(err)).slice(0, 500) }],
			})
		);

		const configs = await prisma.databaseConfig.findMany({
			select: { id: true },
			orderBy: { createdAt: "asc" },
		});

		const failed: TenantMigrationSummary["failed"] = [];
		let migrated = 0;
		for (const { id } of configs) {
			// try/catch rather than asaw, which hands back an already-stringified
			// "Error: …" and doubles the prefix in the recorded failure.
			try {
				await migrations(id);
				migrated += 1;
			} catch (err) {
				const error = err instanceof Error ? err.message : String(err);
				failed.push({ databaseConfigId: id, error: error.slice(0, 500) });
				consoleLog(`ClickHouse migrations failed for ${id}: ${error}`);
			}
		}
		return { migrated, failed, guardrails };
	});

	if (!outcome.ran) {
		return { ran: false, migrated: 0, failed: [], heldBy: outcome.heldBy };
	}
	return { ran: true, ...outcome.result };
}

/** @deprecated The old name, kept for the admin route; migrates every tenant. */
export const runClickhouseMigrations = migrateAllTenants;
