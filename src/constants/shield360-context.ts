export const SHIELD360_CONTEXT_HEADERS = {
	organisationId: "x-shield360-organisation-id",
	projectId: "x-shield360-project-id",
	databaseConfigId: "x-shield360-database-config-id",
	environment: "x-shield360-environment",
} as const;

/** Middleware injects this after a successful Bearer API key verification. */
export const MIDDLEWARE_DATABASE_CONFIG_HEADER = "x-database-config-id";

/**
 * SHIELD: auditor access — middleware writes the request's path and method
 * here (after removing anything the client sent under these names), so code
 * that only has the session, such as getCurrentUser, can tell which route an
 * Auditor is asking for (src/lib/auditor/access.ts).
 */
export const MIDDLEWARE_REQUEST_PATH_HEADER = "x-shield360-request-path";
export const MIDDLEWARE_REQUEST_METHOD_HEADER = "x-shield360-request-method";

export function getRequestEnvironment(request: Request): string | undefined {
	return request.headers.get(SHIELD360_CONTEXT_HEADERS.environment) || undefined;
}
