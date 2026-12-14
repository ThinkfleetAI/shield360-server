import type { TenantMigrationSummary } from "./helpers";

// SHIELD: what the migrate role reports back to the deploy.
//
// Zero only when this process migrated every tenant. A lease held elsewhere
// is not success: the job did not do the work and should be run again once
// the other holder is done, which a Job's back-off does.
export function exitCodeForMigrateOnly(summary: TenantMigrationSummary): number {
	if (!summary.ran) return 2;
	return summary.failed.length ? 1 : 0;
}
