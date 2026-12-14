import getMessage from "@/constants/messages";

// SHIELD: customer portal — small helpers every portal and portal-admin route
// shares: never-cached JSON answers, safe JSON parsing, id checks.

export const PORTAL_NO_STORE = { "Cache-Control": "private, no-store" };

/** A record id (cuid). Anything else is refused before a query runs. */
export const PORTAL_ID = /^[A-Za-z0-9_-]{1,64}$/;

export const isPortalId = (value: unknown): value is string => typeof value === "string" && PORTAL_ID.test(value);

export function portalJson(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
	return Response.json(body, { status, headers: { ...PORTAL_NO_STORE, ...headers } });
}

export const portalError = (err: string, status: number) => portalJson({ err }, status);

export const portalNotFound = () => portalError(getMessage().PORTAL_NOT_FOUND, 404);

/** The request's JSON object, or the 400 to answer. Arrays and scalars are not bodies. */
export async function readJsonObject(request: Request): Promise<[Response, null] | [null, Record<string, unknown>]> {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return [portalError(getMessage().PORTAL_INVALID_JSON, 400), null];
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) return [portalError(getMessage().PORTAL_INVALID_JSON, 400), null];
	return [null, body as Record<string, unknown>];
}

/** A trimmed string of at most `max` characters, or null. */
export function text(value: unknown, max: number, { required = true } = {}): string | null {
	if (typeof value !== "string") return required ? null : "";
	const trimmed = value.trim();
	if (required && !trimmed) return null;
	return trimmed.length <= max ? trimmed : null;
}

export const EMAIL = /^[^\s@<>()",;:]{1,64}@[^\s@<>()",;:]{1,190}\.[^\s@<>()",;:]{2,}$/;

/** A lowercased email address, or null. */
export function emailOf(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const email = value.trim().toLowerCase();
	return email.length <= 254 && EMAIL.test(email) ? email : null;
}

/** The context's params, awaited (Next 14 passes an object, later versions a promise). */
export async function paramsOf<T extends Record<string, string>>(context: { params: T | Promise<T> }): Promise<T> {
	return await context.params;
}
