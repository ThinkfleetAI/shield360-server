import getMessage from "@/constants/messages";
import { getVerifiedApiKey } from "@/helpers/server/api-key-binding";
import { recordAuditEvent } from "@/lib/audit/route";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { consoleLog } from "@/utils/log";
import { userRefDigest } from "./device-keys";
import type { RegistrationError } from "./device-registry";

// SHIELD: trusted device keys — what the app-facing device routes share.
//
// The app's server calls /api/devices with the environment's Shield360 API
// key (Bearer), the same key its SDK already uses. Middleware verifies the key
// and binds its database config; the key's own environment is the tenant and
// nothing in the request can name another. A session is never accepted.
// Audit records name the device and a keyed hash of the user id, never the
// user id itself and never a key.

export const NO_STORE = { "Cache-Control": "no-store" };
export const MAX_DEVICE_BODY = 8192;

export type DeviceApiContext = { tenantId: string; apiKeyId: string };

export async function deviceApiAuth(request: Request, bucket: string, perMinute: number): Promise<{ denied: Response } | ({ denied?: undefined } & DeviceApiContext)> {
	const m = getMessage();
	const key = await getVerifiedApiKey(request);
	if (!key?.id || !isValidTenantId(key.databaseConfigId)) {
		return { denied: Response.json({ err: m.NO_API_KEY }, { status: 401, headers: NO_STORE }) };
	}
	const limit = await getLimiter().consume(`devices:${bucket}:${key.id}`, perMinute, 60_000);
	if (!limit.allowed) return { denied: rateLimited(limit.resetMs) };
	return { tenantId: key.databaseConfigId, apiKeyId: key.id };
}

export function rateLimited(resetMs: number, headers: Record<string, string> = {}): Response {
	return Response.json(
		{ err: getMessage().DEVICE_RATE_LIMITED },
		{ status: 429, headers: { ...NO_STORE, ...headers, "Retry-After": String(Math.max(1, Math.ceil(resetMs / 1000))) } }
	);
}

export const badRequest = (err: string, headers: Record<string, string> = {}, code?: string) => Response.json(code ? { err, code } : { err }, { status: 400, headers: { ...NO_STORE, ...headers } });

/** The JSON body, at most MAX_DEVICE_BODY bytes; a 400 response when it is not one. */
export async function readDeviceBody(request: Request, headers: Record<string, string> = {}): Promise<[Response, null] | [null, unknown]> {
	const m = getMessage();
	try {
		const text = await request.text();
		if (text.length > MAX_DEVICE_BODY) return [badRequest(m.MALFORMED_INPUTS, headers), null];
		const body: unknown = JSON.parse(text);
		if (!body || typeof body !== "object" || Array.isArray(body)) return [badRequest(m.MALFORMED_INPUTS, headers), null];
		return [null, body];
	} catch {
		return [badRequest(m.MALFORMED_INPUTS, headers), null];
	}
}

export function registrationError(error: RegistrationError): Response {
	return badRequest(getMessage().DEVICE_REGISTRATION_ERRORS[error], {}, error);
}

/** A failure the caller cannot fix: logged without the request, answered 503. */
export function deviceStoreFailed(what: string, err: unknown): Response {
	consoleLog(`Trusted devices: ${what} failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	return Response.json({ err: getMessage().DEVICE_STORE_FAILED }, { status: 503, headers: NO_STORE });
}

/** One audit record for a device change. The user id goes in only as a keyed hash. */
export async function auditDevice(
	action: "register" | "revoke" | "revoke_user" | "pairing.create" | "pairing.confirm",
	tenantId: string,
	detail: { apiKeyId?: string; kid?: string; userRef?: string; trust?: string; count?: number; created?: boolean; outcome?: "denied" | "error"; reason?: string } = {}
): Promise<void> {
	await recordAuditEvent({
		action: `edge.device.${action}`,
		targetType: "edge_device",
		targetId: detail.kid,
		metadata: {
			tenantId,
			apiKeyId: detail.apiKeyId,
			userRefHash: detail.userRef ? userRefDigest(detail.userRef) : undefined,
			trust: detail.trust,
			count: detail.count,
			created: detail.created,
			outcome: detail.outcome,
			reason: detail.reason,
		},
	}).catch(() => undefined);
}
