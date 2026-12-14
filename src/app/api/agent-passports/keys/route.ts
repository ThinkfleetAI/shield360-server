import getMessage from "@/constants/messages";
import { isKeyId } from "@/lib/platform/agent-authorization/signing";
import { publishedPassportKey } from "@/lib/platform/agent-authorization/passports/verify";
import { clientAddress } from "@/lib/ratelimit/client-ip";
import { getLimiter } from "@/lib/ratelimit/limiter";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/agent-passports/keys?kid=<key id> — public, no session.
//
// The public key an agent passport names in its header, as a JWK
// ({ keys: [jwk] }, OKP Ed25519), so a receiver verifies passports offline.
// One key by its id, current or rotated out: keys are never listed. An
// unknown id is 404 with { keys: [] }.

const PER_MINUTE = 300;

export async function GET(request: Request) {
	const m = getMessage();
	const kid = new URL(request.url).searchParams.get("kid") || "";
	if (!isKeyId(kid)) return Response.json({ err: m.AGENT_PASSPORT_KEY_REQUIRED }, { status: 400 });
	const limit = await getLimiter().consume(`agent-passports:keys:${clientAddress(request.headers) ?? "unknown"}`, PER_MINUTE, 60_000);
	if (!limit.allowed) return Response.json({ err: m.AGENT_PASSPORT_RATE_LIMITED }, { status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil(limit.resetMs / 1000))) } });
	const jwk = await publishedPassportKey(kid);
	if (!jwk) return Response.json({ err: m.AGENT_PASSPORT_KEY_NOT_FOUND, keys: [] }, { status: 404, headers: { "Cache-Control": "no-store" } });
	return Response.json({ keys: [jwk] }, { headers: { "Cache-Control": "public, max-age=3600" } });
}
