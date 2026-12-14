// SHIELD: the agents cache is process-wide, so every key must name the
// database config it was read from. Without it, one project's agents, prompts
// and tools were served to another project that asked for the same key.

import { swr, type SWROptions, type SWRPolicy } from "./cache";

/**
 * The database config a cached agents read belongs to: the one passed in, or
 * the one this request would read (the same resolution the query layer uses).
 * Undefined when no config can be resolved for the request.
 */
export async function resolveAgentsCacheScope(
	dbConfigId?: string
): Promise<string | undefined> {
	if (dbConfigId) return dbConfigId;
	try {
		// Loaded lazily so importing the agents modules does not load auth.
		const { getDBConfigByUser } = await import("@/lib/db-config");
		const config = await getDBConfigByUser(true);
		const id = (config as { id?: unknown } | null | undefined)?.id;
		return typeof id === "string" && id ? id : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Cache `load` under `${prefix}:${dbConfigId}:${rest}`. The loader receives the
 * resolved config id so a background refresh reads the same database. When no
 * config resolves, nothing is cached and the loader runs uncached.
 */
export async function scopedSwr<T>(
	prefix: string,
	rest: string,
	policy: SWRPolicy,
	load: (dbConfigId: string | undefined) => Promise<T>,
	options?: SWROptions<T> & { dbConfigId?: string }
): Promise<T> {
	const scope = await resolveAgentsCacheScope(options?.dbConfigId);
	if (!scope) return load(undefined);
	return swr(`${prefix}:${scope}:${rest}`, policy, () => load(scope), options);
}
