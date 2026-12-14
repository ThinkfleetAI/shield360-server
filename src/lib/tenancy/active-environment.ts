// SHIELD: the database a browser request uses follows the environment in the header.
//
// The header switcher stores the chosen environment per project and sends it
// as `x-shield360-environment`. The database config a request, an API key or
// an install key uses is the current project's config for that environment,
// so the environment on screen and the database written to cannot disagree.
//
// Browser-safe: no server imports. The server side is request-database.ts.

export const DEFAULT_ENVIRONMENT = "production";

export const environmentStorageKey = (projectId: string) => `shield360:environment:${projectId}`;

export const databaseConfigEnvironment = (config: { environment?: string | null }) =>
	String(config.environment ?? "").trim().toLowerCase() || DEFAULT_ENVIRONMENT;

/** The environment stored by the header switcher for a project, if any. */
export function readStoredEnvironment(projectId?: string | null): string | undefined {
	if (!projectId || typeof window === "undefined") return undefined;
	try {
		return window.localStorage.getItem(environmentStorageKey(projectId))?.trim() || undefined;
	} catch {
		return undefined;
	}
}

/**
 * The environment the header shows: the store's choice, else the switcher's
 * stored choice for the project, else production. Undefined only when there
 * is neither a chosen environment nor a project to choose one for.
 */
export function selectedEnvironment(projectId?: string | null, currentEnvironment?: string | null): string | undefined {
	if (currentEnvironment) return currentEnvironment;
	if (!projectId) return undefined;
	return readStoredEnvironment(projectId) || DEFAULT_ENVIRONMENT;
}

/**
 * The config for an environment from the current project's list. Never a
 * config from another environment: no match means no database. Where an older
 * installation still has two configs in one environment, the one marked
 * current wins, then the first.
 */
export function selectDatabaseConfigForEnvironment<T extends { environment?: string | null; isCurrent?: boolean }>(
	list: T[] | null | undefined,
	environment: string | null | undefined
): T | undefined {
	if (!Array.isArray(list)) return undefined;
	const wanted = String(environment ?? "").trim().toLowerCase() || DEFAULT_ENVIRONMENT;
	const matches = list.filter((config) => databaseConfigEnvironment(config) === wanted);
	return matches.find((config) => config.isCurrent) ?? matches[0];
}
