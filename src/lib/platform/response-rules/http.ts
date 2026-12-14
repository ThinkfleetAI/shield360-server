import getMessage from "@/constants/messages";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { environmentOf, type Environment } from "@/lib/platform/response-rules/store";
import { clientAddress } from "@/lib/ratelimit/client-ip";

// SHIELD: response rules — what every route does first. The environment is
// the caller's current one (requireCollectorSession), never named by the
// request, and it must belong to the organisation the caller's permission
// was checked in: a selection left over from another organisation is refused.

export const NO_STORE = { "Cache-Control": "private, no-store" };

export type ResponseCaller = { env: Environment; userId: string; organisationId: string; callerAddress: string | null };

export async function responseCaller(request: Request): Promise<[Response, null] | [null, ResponseCaller]> {
	const m = getMessage();
	const [denied, session] = await requireCollectorSession();
	if (denied) return [denied, null];
	const env = await environmentOf(session.databaseConfigId);
	if (!env) return [Response.json({ err: m.DATABASE_CONFIG_NOT_FOUND }, { status: 404, headers: NO_STORE }), null];
	const { currentPrincipal } = await import("@/lib/rbac/permissions");
	const principal = await currentPrincipal(request);
	if (!principal?.organisationId || principal.organisationId !== env.organisationId) {
		return [Response.json({ err: m.RESPONSE_WRONG_ORGANIZATION }, { status: 403, headers: NO_STORE }), null];
	}
	return [null, { env, userId: session.userId, organisationId: env.organisationId, callerAddress: clientAddress(request.headers) ?? null }];
}

export function invalid(field: string): Response {
	return Response.json({ err: getMessage().RESPONSE_INVALID_FIELD(field), field }, { status: 400, headers: NO_STORE });
}

export function malformed(): Response {
	return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
}

export async function readJson(request: Request): Promise<{ ok: true; body: unknown } | { ok: false }> {
	try {
		return { ok: true, body: await request.json() };
	} catch {
		return { ok: false };
	}
}

/** A route parameter, from either form Next.js passes. */
export async function paramOf(context: unknown, name: string): Promise<string | null> {
	const params = await (context as { params?: unknown } | undefined)?.params;
	const value = params && typeof params === "object" ? (params as Record<string, unknown>)[name] : undefined;
	return typeof value === "string" ? value : null;
}
