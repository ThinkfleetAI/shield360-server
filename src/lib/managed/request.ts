// SHIELD: managed services — the permission a request's route asked for.
//
// A route wrapped in a permission check (requireRouteAccess, which every
// keyed wrapper goes through) records the key here before it resolves who is
// asking. The provider request guard (access.ts) reads it: a POST that only
// queries — dashboards and reports are POSTs — is let through for a
// provider when the route asked for one of their read permissions, and any
// other POST, including every route that checks no permission, is refused.
//
// Kept per request on the object Next.js gives every `headers()` call in one
// request, as the auditor guard does. Outside a request (jobs, unit tests)
// nothing is recorded and nothing is found, so the guard fails closed.

const declared = new WeakMap<object, string>();

async function requestHeaders(): Promise<object | null> {
	try {
		const { headers } = await import("next/headers");
		const value = await headers();
		return value && typeof value === "object" ? (value as object) : null;
	} catch {
		return null;
	}
}

/** Records the permission this request's route needs. The first one wins: an inner check cannot widen it. */
export async function declareRouteAccess(key: string): Promise<void> {
	const headers = await requestHeaders();
	if (headers && !declared.has(headers)) declared.set(headers, key);
}

/** The permission this request's route said it needs, if a wrapper said. */
export async function declaredRouteAccess(): Promise<string | null> {
	const headers = await requestHeaders();
	return headers ? declared.get(headers) ?? null : null;
}
