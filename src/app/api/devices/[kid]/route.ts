import getMessage from "@/constants/messages";
import { withResolvedParams } from "@/lib/next/route-params";
import { auditDevice, badRequest, deviceApiAuth, deviceStoreFailed, NO_STORE } from "@/lib/platform/edge/device-api";
import { isDeviceKid, revokeDevice } from "@/lib/platform/edge/device-registry";

export const dynamic = "force-dynamic";

// SHIELD: trusted device keys — DELETE /api/devices/<kid>: the app's server
// revokes one device (its user signed out, or removed it in the app's
// settings), with the environment's API key. Edge refuses the device within
// one sync, its pass included. Revoking twice is fine; another environment's
// device is not found. Audited.

const PER_MINUTE = Number(process.env.SHIELD360_DEVICES_PER_MINUTE) || 600;

async function DELETEHandler(request: Request, context: { params: { kid?: string } }) {
	const m = getMessage();
	const ctx = await deviceApiAuth(request, "revoke", PER_MINUTE);
	if (ctx.denied) return ctx.denied;
	const kid = context?.params?.kid;
	if (!isDeviceKid(kid)) return badRequest(m.DEVICE_KID_INVALID);
	try {
		if (!(await revokeDevice(ctx.tenantId, kid))) return Response.json({ err: m.DEVICE_NOT_FOUND }, { status: 404, headers: NO_STORE });
		await auditDevice("revoke", ctx.tenantId, { apiKeyId: ctx.apiKeyId, kid });
		return Response.json({ revoked: true }, { headers: NO_STORE });
	} catch (err) {
		return deviceStoreFailed("revoking a device", err);
	}
}

export const DELETE = withResolvedParams(DELETEHandler);
