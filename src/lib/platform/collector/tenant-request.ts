import { getDBConfigByUser } from "@/lib/db-config";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { DatabaseSelectionError } from "@/lib/tenancy/request-database";

// Resolving which tenant a request reads as.
//
// Kept apart from the tenant rules themselves so that the schema, the ingest
// mapping and the ClickHouse migration can use those without pulling a session
// stack in behind them.

/**
 * The database config this request reads as — a verified API-key binding, or
 * the session user's current config.
 *
 * Returns an error rather than undefined when nothing resolves: the caller
 * must fail closed, because an unscoped collector query would read every
 * tenant's rows that share the connection.
 */
export async function resolveCollectorTenant(
	request: Request
): Promise<[string | null, string | null]> {
	const [authErr, auth] = await resolveRequestAuth(request);
	if (authErr || !auth) return [authErr || "Unauthorized", null];

	if (auth.databaseConfigId) {
		return isValidTenantId(auth.databaseConfigId)
			? [null, auth.databaseConfigId]
			: ["Unauthorized", null];
	}

	// Session caller: the current config is resolved from their membership and
	// current project, so it is as trustworthy as the session itself.
	let resolveError: string | undefined;
	const config = (await getDBConfigByUser(true).catch((error: unknown) => {
		if (error instanceof DatabaseSelectionError) resolveError = error.message;
		return null;
	})) as { id?: string } | null;
	if (!isValidTenantId(config?.id)) {
		return [resolveError || "No database configuration is selected.", null];
	}
	return [null, config.id];
}
