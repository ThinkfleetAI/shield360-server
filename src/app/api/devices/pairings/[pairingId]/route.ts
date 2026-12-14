import getMessage from "@/constants/messages";
import { withResolvedParams } from "@/lib/next/route-params";
import { badRequest, deviceStoreFailed, NO_STORE } from "@/lib/platform/edge/device-api";
import { isPairingId, pairingState } from "@/lib/platform/edge/device-pairing";
import { kioskCaller, pairingCors } from "@/lib/platform/edge/device-pairing-http";

export const dynamic = "force-dynamic";

// SHIELD: trusted device keys — GET /api/devices/pairings/<pairingId>?key=<public browser key>
// The kiosk polls: { status: pending | confirmed | expired, kid?, expiresAt }.
// The pairing id is 128 random bits only the kiosk knows; it must also belong
// to the browser key's environment. Limited per address and per key.

const METHODS = "GET, OPTIONS";
const PER_ADDRESS = Number(process.env.SHIELD360_DEVICE_PAIRING_POLLS_PER_ADDRESS) || 120;
const PER_KEY = Number(process.env.SHIELD360_DEVICE_PAIRING_POLLS_PER_KEY) || 3000;

async function GETHandler(request: Request, context: { params: { pairingId?: string } }) {
	const m = getMessage();
	const caller = await kioskCaller(request, "poll", PER_ADDRESS, PER_KEY, METHODS);
	if ("response" in caller) return caller.response;
	const { key, cors } = caller;
	const id = context?.params?.pairingId;
	if (!isPairingId(id)) return badRequest(m.DEVICE_PAIRING_NOT_FOUND, cors);
	try {
		const state = await pairingState(id, key.databaseConfigId);
		if (!state) return Response.json({ err: m.DEVICE_PAIRING_NOT_FOUND }, { status: 404, headers: { ...NO_STORE, ...cors } });
		return Response.json(state, { headers: { ...NO_STORE, ...cors } });
	} catch (err) {
		const response = deviceStoreFailed("reading a pairing", err);
		for (const [k, v] of Object.entries(cors)) response.headers.set(k, v);
		return response;
	}
}

async function OPTIONSHandler(request: Request) {
	const caller = await kioskCaller(request, "poll-preflight", 60, 600, METHODS);
	if ("response" in caller) return caller.response;
	return new Response(null, { status: 204, headers: pairingCors(request.headers.get("origin"), METHODS) });
}

export const GET = withResolvedParams(GETHandler);
export const OPTIONS = withResolvedParams(OPTIONSHandler);
