// Tenant isolation for collector data.
//
// A DatabaseConfig is the tenant: install keys, devices and policies all hang
// off one, and reads resolve one. Every collector row therefore carries the
// database config it was written for, and every read is filtered by the one
// the caller resolved to.
//
// Two rules make that safe, and both are enforced here rather than remembered
// at each call site:
//
//   1. On write, the tenant comes from the authenticated collector token and
//      never from the payload — a machine cannot write into another tenant.
//   2. On read, a query without a tenant is refused rather than run wide. A
//      caller who cannot be resolved to a database config sees nothing, not
//      everything.

/** Column every collector table carries, and the first column of its sort key. */
export const TENANT_COLUMN = "database_config_id";

// Prisma cuids, and the ids of any config we would ever be handed. Anything
// else is refused rather than escaped, so no caller-shaped value can reach a
// query even if one were ever passed in from outside.
const TENANT_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function isValidTenantId(id: unknown): id is string {
	return typeof id === "string" && TENANT_ID_PATTERN.test(id);
}

/**
 * SQL predicate scoping a collector table to one tenant.
 * Throws on anything that is not a well-formed id, so a missing tenant can
 * never silently widen a query.
 */
export function tenantPredicate(tenantId: string): string {
	if (!isValidTenantId(tenantId)) {
		throw new Error("A collector query was built without a valid tenant.");
	}
	return `${TENANT_COLUMN} = '${tenantId}'`;
}
