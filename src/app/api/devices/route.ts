import getMessage from "@/constants/messages";
import { auditDevice, badRequest, deviceApiAuth, deviceStoreFailed, NO_STORE, readDeviceBody, registrationError } from "@/lib/platform/edge/device-api";
import { DEVICE_LIMITS, listUserDevices, parseDeviceRegistration, registerDevice, revokeUserDevices } from "@/lib/platform/edge/device-registry";
import { isPseudonymousUserRef } from "@/lib/platform/edge/devices";

export const dynamic = "force-dynamic";

// SHIELD: trusted device keys — the app's server, with the environment's
// Shield360 API key (Bearer), registers its users' devices so Shield360 Edge
// trusts the requests they sign. The key's own environment is the tenant.
//
// POST   { publicKey (SPKI base64, JWK P-256 or the uncompressed point),
//          userRef (pseudonymous; never an email), label?, trust?
//          (software | hardware), scope? { app?, routes?, paths? },
//          expiresInDays? (1-3650, default 365) }  → { kid }
//        201 when new, 200 when the device was already registered (same kid).
//        409 when the key was revoked (make a new key pair) or the user has too many devices.
// GET    ?userRef=  → { devices: [...] } the user's live devices (no public keys).
// DELETE ?userRef=  → { revoked: n } revokes every device of the user (sign-out everywhere).
//
// Every change is audited with the device id and a keyed hash of the user id.

const PER_MINUTE = Number(process.env.SHIELD360_DEVICES_PER_MINUTE) || 600;

function userRefParam(request: Request): string | null {
	const values = new URL(request.url).searchParams.getAll("userRef");
	return values.length === 1 && isPseudonymousUserRef(values[0]) ? values[0] : null;
}

export async function POST(request: Request) {
	const m = getMessage();
	const ctx = await deviceApiAuth(request, "register", PER_MINUTE);
	if (ctx.denied) return ctx.denied;
	const [bad, body] = await readDeviceBody(request);
	if (bad) return bad;
	const input = parseDeviceRegistration(body);
	if ("error" in input) return registrationError(input.error);
	try {
		const result = await registerDevice(ctx.tenantId, input);
		if (!result.ok) {
			await auditDevice("register", ctx.tenantId, { apiKeyId: ctx.apiKeyId, userRef: input.userRef, outcome: "denied", reason: result.error });
			const err = result.error === "revoked" ? m.DEVICE_KEY_REVOKED : m.DEVICE_TOO_MANY(DEVICE_LIMITS.perUser);
			return Response.json({ err, code: result.error }, { status: 409, headers: NO_STORE });
		}
		await auditDevice("register", ctx.tenantId, { apiKeyId: ctx.apiKeyId, kid: result.kid, userRef: input.userRef, trust: input.trust, created: result.created });
		return Response.json({ kid: result.kid, expiresAt: input.expiresAt.toISOString() }, { status: result.created ? 201 : 200, headers: NO_STORE });
	} catch (err) {
		return deviceStoreFailed("registering a device", err);
	}
}

export async function GET(request: Request) {
	const m = getMessage();
	const ctx = await deviceApiAuth(request, "read", PER_MINUTE);
	if (ctx.denied) return ctx.denied;
	const userRef = userRefParam(request);
	if (!userRef) return badRequest(m.DEVICE_REGISTRATION_ERRORS.user_ref);
	try {
		return Response.json({ devices: await listUserDevices(ctx.tenantId, userRef) }, { headers: NO_STORE });
	} catch (err) {
		return deviceStoreFailed("listing devices", err);
	}
}

export async function DELETE(request: Request) {
	const m = getMessage();
	const ctx = await deviceApiAuth(request, "revoke", PER_MINUTE);
	if (ctx.denied) return ctx.denied;
	const userRef = userRefParam(request);
	if (!userRef) return badRequest(m.DEVICE_REGISTRATION_ERRORS.user_ref);
	try {
		const revoked = await revokeUserDevices(ctx.tenantId, userRef);
		await auditDevice("revoke_user", ctx.tenantId, { apiKeyId: ctx.apiKeyId, userRef, count: revoked });
		return Response.json({ revoked }, { headers: NO_STORE });
	} catch (err) {
		return deviceStoreFailed("revoking a user's devices", err);
	}
}
