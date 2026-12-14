import { isCloudEdition } from "@/lib/edition";

// SHIELD: plans — when a tenant's ClickHouse database is made.
//
// Paid organisations get theirs when the organisation or project is created,
// as before. A free (Personal) one gets it on first need instead: the first
// page that reads telemetry asks /api/tenancy/provision (through
// useProjectDatabaseSetup, which shows "setting up" meanwhile), and a device
// cannot enrol before then because an install key or connection code needs
// the database's config. A sign-up that never comes back costs no database,
// and creating the organisation does not wait on 70-odd migrations.

/** Whether to provision the tenant database as the organisation or project is created. */
export async function provisionsAtCreation(organisationId: string): Promise<boolean> {
	if (!isCloudEdition()) return true;
	const { usesBase316 } = await import("@/lib/base316/config");
	if (!usesBase316()) return true;
	const { effectivePlanOf, getPlanRecord } = await import("@/lib/base316/plan-record");
	const record = await getPlanRecord(organisationId).catch(() => null);
	return !record || effectivePlanOf(record) !== "personal";
}
