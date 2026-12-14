import getMessage from "@/constants/messages";
import { isBrowserKey, looksLikeSecretKey } from "@/lib/platform/browser-rum/keys";
import { originAllowed } from "@/lib/platform/browser-rum/origins";
import { findActiveKey, type ActiveKey } from "@/lib/platform/browser-rum/store";
import { clientAddress } from "@/lib/ratelimit/client-ip";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { NO_STORE, rateLimited } from "./device-api";

// SHIELD: trusted device keys — the kiosk's side of pairing, which has no
// secret: it names the environment with the app's public browser key in the
// query string (?key=s360_web_…), as the Web SDK does. A secret API key or
// any Authorization header is refused, so a secret never ends up on a kiosk.
// A browser kiosk must send from an origin on the key's allow-list; a native
// or Node kiosk sends no Origin. Limited per address before any lookup, then
// per browser key.

export type KioskCaller = { key: ActiveKey; cors: Record<string, string> };

export function pairingCors(origin: string | null, methods: string): Record<string, string> {
	if (!origin) return {};
	return { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Methods": methods, "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "600", Vary: "Origin" };
}

function refuse(err: string, status: number, headers: Record<string, string> = {}): { response: Response } {
	return { response: Response.json({ err }, { status, headers: { ...NO_STORE, ...headers } }) };
}

/** The checks every kiosk request shares. `perAddress` and `perKey` are per minute. */
export async function kioskCaller(request: Request, bucket: string, perAddress: number, perKey: number, methods: string): Promise<KioskCaller | { response: Response }> {
	const m = getMessage();
	const address = clientAddress(request.headers) || "unknown";
	const byAddress = await getLimiter().consume(`devices:${bucket}:addr:${address}`, perAddress, 60_000);
	if (!byAddress.allowed) return { response: rateLimited(byAddress.resetMs) };

	const keyParam = new URL(request.url).searchParams.get("key");
	const authorization = request.headers.get("authorization");
	if (looksLikeSecretKey(keyParam) || (authorization && looksLikeSecretKey(authorization.replace(/^Bearer\s+/i, "")))) return refuse(m.DEVICE_PAIRING_SECRET_KEY, 401);
	if (authorization) return refuse(m.DEVICE_PAIRING_NO_AUTHORIZATION, 401);
	if (!isBrowserKey(keyParam)) return refuse(m.DEVICE_PAIRING_KEY_INVALID, 401);
	const key = await findActiveKey(keyParam);
	if (!key) return refuse(m.DEVICE_PAIRING_KEY_INVALID, 401);
	const origin = request.headers.get("origin");
	if (origin !== null && !originAllowed(origin, key.origins)) return refuse(m.DEVICE_PAIRING_ORIGIN, 403);
	const cors = pairingCors(origin, methods);
	const byKey = await getLimiter().consume(`devices:${bucket}:key:${key.id}`, perKey, 60_000);
	if (!byKey.allowed) return { response: rateLimited(byKey.resetMs, cors) };
	return { key, cors };
}
