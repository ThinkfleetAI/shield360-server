import getMessage from "@/constants/messages";
import { auditDevice, badRequest, deviceApiAuth, deviceStoreFailed, NO_STORE, rateLimited, readDeviceBody, registrationError } from "@/lib/platform/edge/device-api";
import { confirmPairing, MAX_ATTEMPTS, PAIRING_CODE } from "@/lib/platform/edge/device-pairing";
import { DEVICE_LIMITS, parseExpiry, parseLabel, parseScope } from "@/lib/platform/edge/device-registry";
import { isPseudonymousUserRef } from "@/lib/platform/edge/devices";
import { getLimiter } from "@/lib/ratelimit/limiter";

export const dynamic = "force-dynamic";

// SHIELD: trusted device keys — POST /api/devices/pairings/confirm
// The app's server, with the environment's API key, confirms the code a
// signed-in user typed from a kiosk:
//   { code: "123456", userRef, label?, scope?, expiresInDays? } → { kid }
// The kiosk's key is registered for that user (trust software). A code works
// once; a wrong one counts against every pending pairing in the environment
// (see lib/platform/edge/device-pairing.ts), and confirms are limited per key
// and per environment. Audited without the code or the user id.

const PER_KEY = Number(process.env.SHIELD360_DEVICE_CONFIRMS_PER_KEY) || 60;
const PER_ENVIRONMENT = Number(process.env.SHIELD360_DEVICE_CONFIRMS_PER_ENVIRONMENT) || 30;

export async function POST(request: Request) {
	const m = getMessage();
	const ctx = await deviceApiAuth(request, "confirm", PER_KEY);
	if (ctx.denied) return ctx.denied;
	const [bad, body] = await readDeviceBody(request);
	if (bad) return bad;
	const b = body as Record<string, unknown>;
	const code = typeof b.code === "string" ? b.code.replace(/[\s-]/g, "") : "";
	if (!PAIRING_CODE.test(code)) return badRequest(m.DEVICE_PAIRING_CODE_INVALID, {}, "code");
	if (!isPseudonymousUserRef(b.userRef)) return registrationError("user_ref");
	const label = parseLabel(b.label);
	if (label === null) return registrationError("label");
	const scope = parseScope(b.scope);
	if (!scope) return registrationError("scope");
	const expiresAt = parseExpiry(b.expiresInDays, new Date());
	if (!expiresAt) return registrationError("expiry");

	const byEnvironment = await getLimiter().consume(`devices:confirm:env:${ctx.tenantId}`, PER_ENVIRONMENT, 60_000);
	if (!byEnvironment.allowed) return rateLimited(byEnvironment.resetMs);
	try {
		const result = await confirmPairing(ctx.tenantId, { code, userRef: b.userRef as string, label, scope, expiresAt });
		if (!result.ok) {
			await auditDevice("pairing.confirm", ctx.tenantId, { apiKeyId: ctx.apiKeyId, userRef: b.userRef as string, outcome: "denied", reason: result.error });
			if (result.error === "invalid") return badRequest(m.DEVICE_PAIRING_CODE_WRONG(MAX_ATTEMPTS), {}, "code");
			const err = result.error === "revoked" ? m.DEVICE_KEY_REVOKED : m.DEVICE_TOO_MANY(DEVICE_LIMITS.perUser);
			return Response.json({ err, code: result.error }, { status: 409, headers: NO_STORE });
		}
		await auditDevice("pairing.confirm", ctx.tenantId, { apiKeyId: ctx.apiKeyId, kid: result.kid, userRef: b.userRef as string, trust: "software", created: true });
		return Response.json({ kid: result.kid, label: result.label }, { status: 201, headers: NO_STORE });
	} catch (err) {
		return deviceStoreFailed("confirming a pairing", err);
	}
}
