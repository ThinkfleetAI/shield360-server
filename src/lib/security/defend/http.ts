import getMessage from "@/constants/messages";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { getLimiter } from "@/lib/ratelimit/limiter";

// SHIELD: Defend — what every SDK route does first. Bearer project API key
// only (the same key the RASP config and the telemetry use): the key's own
// environment is the tenant, and nothing in the request can name another. A
// session is never accepted on these routes. Rate limited per environment and
// route; nothing about the key or the request headers is logged.

export const NO_STORE = { "Cache-Control": "no-store" };

export type DefendKey = { tenantId: string };

export async function defendKey(request: Request, bucket: "policy" | "decisions" | "decide" | "report", perMinute: number): Promise<{ denied: Response } | ({ denied?: undefined } & DefendKey)> {
	const m = getMessage();
	const [authErr, auth] = await resolveRequestAuth(request);
	const tenantId = auth?.databaseConfigId;
	if (authErr || !auth || auth.via !== "apiKey" || !isValidTenantId(tenantId)) {
		return { denied: Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401, headers: NO_STORE }) };
	}
	const limit = await getLimiter().consume(`defend:${bucket}:${tenantId}`, perMinute, 60_000);
	if (!limit.allowed) {
		return {
			denied: Response.json({ err: m.DEFEND_RATE_LIMITED }, { status: 429, headers: { ...NO_STORE, "Retry-After": String(Math.max(1, Math.ceil(limit.resetMs / 1000))) } }),
		};
	}
	return { tenantId: tenantId as string };
}

/** The body as JSON, refusing anything over `maxBytes`. */
export async function readCappedJson(request: Request, maxBytes: number): Promise<{ ok: true; body: unknown } | { ok: false; status: 400 | 413 }> {
	try {
		const text = await request.text();
		if (text.length > maxBytes) return { ok: false, status: 413 };
		return { ok: true, body: JSON.parse(text) };
	} catch {
		return { ok: false, status: 400 };
	}
}
