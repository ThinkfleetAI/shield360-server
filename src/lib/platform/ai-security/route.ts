import getMessage from "@/constants/messages";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { customerCaller, CustomerRouteError, type CustomerCaller } from "@/lib/platform/end-customers/route";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { isAppName } from "@/lib/platform/ai-security/policy";
import { consoleLog } from "@/utils/log";

// SHIELD: AI app security — what every AI security route does around its work.
//
// SDK routes (config, events, limits sync, MCP observe) authenticate with the
// environment's API key; the key's own database config is the tenant and
// nothing in the request can name another. Settings routes place the caller
// from the session (organisation, project, environment) exactly as the
// customer-cost routes do; authorisation is each route's withRouteAccess.
// Bodies are parsed strictly (400 when not a JSON object of bounded size) and
// an unexpected error's text never reaches the response.

export const NO_STORE = { "Cache-Control": "private, no-store" };
export const MAX_BODY_BYTES = 1024 * 1024;

export class AiSecurityRouteError extends Error {
	constructor(
		message: string,
		readonly status: number
	) {
		super(message);
	}
}

/** The API key's tenant, rate limited per tenant and route. */
export async function sdkTenant(request: Request, route: string, perMinute: number): Promise<string> {
	const m = getMessage();
	const { resolveRequestAuth } = await import("@/helpers/server/auth");
	const [authErr, auth] = await resolveRequestAuth(request);
	const tenantId = auth?.databaseConfigId;
	if (authErr || !auth || auth.via !== "apiKey" || !isValidTenantId(tenantId)) throw new AiSecurityRouteError(m.UNAUTHORIZED_USER, 401);
	const limit = await getLimiter().consume(`aisec:${route}:${tenantId}`, perMinute, 60_000);
	if (!limit.allowed) throw new AiSecurityRouteError(m.AI_SECURITY_TOO_MANY_REQUESTS, 429);
	return tenantId as string;
}

/** A JSON object body of bounded size, or a 400/413. */
export async function readBody(request: Request): Promise<Record<string, unknown>> {
	const m = getMessage();
	let text: string;
	try {
		text = await request.text();
	} catch {
		throw new AiSecurityRouteError(m.AI_SECURITY_INVALID_JSON, 400);
	}
	if (text.length > MAX_BODY_BYTES) throw new AiSecurityRouteError(m.AI_SECURITY_TOO_LARGE, 413);
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		throw new AiSecurityRouteError(m.AI_SECURITY_INVALID_JSON, 400);
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new AiSecurityRouteError(m.AI_SECURITY_INVALID_JSON, 400);
	return body as Record<string, unknown>;
}

/** The app named in a route or body, or a 400. */
export function appName(value: unknown): string {
	const raw = typeof value === "string" ? safeDecode(value) : value;
	if (!isAppName(raw)) throw new AiSecurityRouteError(getMessage().AI_SECURITY_INVALID_APP, 400);
	return raw;
}

function safeDecode(v: string): string {
	try {
		return decodeURIComponent(v);
	} catch {
		return v;
	}
}

export function aiSecurityError(err: unknown): Response {
	if (err instanceof AiSecurityRouteError || err instanceof CustomerRouteError) {
		const headers: Record<string, string> = { ...NO_STORE };
		if (err.status === 429) headers["Retry-After"] = "60";
		return Response.json({ err: err.message }, { status: err.status, headers });
	}
	consoleLog(`AI security request failed: ${err instanceof Error ? err.message.slice(0, 300) : "error"}`);
	return Response.json({ err: getMessage().AI_SECURITY_REQUEST_FAILED }, { status: 500, headers: NO_STORE });
}

/** Runs a settings route's work for the caller placed from the session. */
export async function withAiSecurityCaller(request: Request, work: (caller: CustomerCaller) => Promise<unknown>): Promise<Response> {
	try {
		const caller = await customerCaller(request);
		return Response.json({ data: await work(caller) }, { headers: NO_STORE });
	} catch (err) {
		return aiSecurityError(err);
	}
}
