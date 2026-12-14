import getMessage from "@/constants/messages";
import { auditDevice, badRequest, deviceStoreFailed, NO_STORE, readDeviceBody, registrationError } from "@/lib/platform/edge/device-api";
import { deviceSigningMessage, isPrivateJwk, normalizeDevicePublicKey, verifyDeviceSignature } from "@/lib/platform/edge/device-keys";
import { createPairing, MAX_PENDING } from "@/lib/platform/edge/device-pairing";
import { kioskCaller, pairingCors } from "@/lib/platform/edge/device-pairing-http";
import { parseLabel } from "@/lib/platform/edge/device-registry";

export const dynamic = "force-dynamic";

// SHIELD: trusted device keys — POST /api/devices/pairings?key=<public browser key>
// A kiosk asks to be paired:
//   { publicKey, label?, ts: <unix seconds>, sig: <base64url> }
// sig is the kiosk's own signature, in Edge's device format, over
// "<ts>\nPOST\n/api/devices/pairings": proof that it holds the private key of
// the public key it sends. Answers { pairingId, code, expiresAt } (10 minutes).
// The kiosk shows the code and polls GET /api/devices/pairings/<pairingId>.
// No secret key: see lib/platform/edge/device-pairing-http.ts. 400 for a bad
// body, key or proof; 409 when too many pairings wait in the environment.

const PATH = "/api/devices/pairings";
const SKEW_S = 120;
const METHODS = "POST, OPTIONS";
const PER_ADDRESS = Number(process.env.SHIELD360_DEVICE_PAIRINGS_PER_ADDRESS) || 10;
const PER_KEY = Number(process.env.SHIELD360_DEVICE_PAIRINGS_PER_KEY) || 30;

export async function POST(request: Request) {
	const m = getMessage();
	const caller = await kioskCaller(request, "pair", PER_ADDRESS, PER_KEY, METHODS);
	if ("response" in caller) return caller.response;
	const { key, cors } = caller;
	const [bad, body] = await readDeviceBody(request, cors);
	if (bad) return bad;
	const b = body as Record<string, unknown>;
	if (isPrivateJwk(b.publicKey)) return withCors(registrationError("private_key"), cors);
	const publicKey = normalizeDevicePublicKey(b.publicKey);
	if (!publicKey) return withCors(registrationError("public_key"), cors);
	const label = parseLabel(b.label);
	if (label === null) return withCors(registrationError("label"), cors);
	const ts = b.ts;
	if (typeof ts !== "number" || !Number.isInteger(ts) || Math.abs(Math.floor(Date.now() / 1000) - ts) > SKEW_S) return badRequest(m.DEVICE_PAIRING_PROOF_INVALID, cors, "proof");
	if (!verifyDeviceSignature(publicKey, deviceSigningMessage(ts, "POST", PATH), b.sig)) return badRequest(m.DEVICE_PAIRING_PROOF_INVALID, cors, "proof");
	try {
		const result = await createPairing({ databaseConfigId: key.databaseConfigId, browserKeyId: key.id, publicKey, label });
		if (!result.ok) return Response.json({ err: m.DEVICE_PAIRING_TOO_MANY(MAX_PENDING), code: result.error }, { status: 409, headers: { ...NO_STORE, ...cors } });
		await auditDevice("pairing.create", key.databaseConfigId, {});
		return Response.json({ pairingId: result.pairingId, code: result.code, expiresAt: result.expiresAt.toISOString() }, { status: 201, headers: { ...NO_STORE, ...cors } });
	} catch (err) {
		return withCors(deviceStoreFailed("starting a pairing", err), cors);
	}
}

export async function OPTIONS(request: Request) {
	const caller = await kioskCaller(request, "pair-preflight", 60, 600, METHODS);
	if ("response" in caller) return caller.response;
	return new Response(null, { status: 204, headers: pairingCors(request.headers.get("origin"), METHODS) });
}

function withCors(response: Response, cors: Record<string, string>): Response {
	for (const [k, v] of Object.entries(cors)) response.headers.set(k, v);
	return response;
}
