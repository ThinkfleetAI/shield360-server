// The names the cloud edition gives a tenant's ClickHouse database and user.
//
// Its own module so code that must recognise a tenant database — deleting a
// closed organisation's, for one — can do so without loading provisioning.

/**
 * Derived from the project id, never from the name somebody typed.
 *
 * A display name can collide, change, or carry characters an identifier may
 * not; the id does none of those. Lower-cased because ClickHouse identifiers
 * are case-sensitive and a mixed-case name has to be quoted everywhere.
 */
export function tenantDatabaseName(projectId: string): string {
	const suffix = projectId.replace(/[^A-Za-z0-9]/g, "").toLowerCase();
	return `shield360_t_${suffix}`;
}

export function tenantUserName(projectId: string): string {
	const suffix = projectId.replace(/[^A-Za-z0-9]/g, "").toLowerCase();
	return `t_${suffix}`;
}

/** SHIELD: the tenant's SELECT-only login, beside its read-write one. */
export function tenantReadUserName(username: string): string {
	return `${username}_ro`;
}
