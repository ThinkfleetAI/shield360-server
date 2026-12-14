import getMessage from "@/constants/messages";
import { publishedProofKey } from "@/lib/platform/agent-authorization/mandates/verify";
import { clientAddress } from "@/lib/ratelimit/client-ip";
import { getLimiter } from "@/lib/ratelimit/limiter";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/agent-mandates/keys?kid=<key id> — public, no session.
//
// The public key a proof of authority names in its header, as SPKI PEM and
// as a JWK ({ keys: [jwk] }, for JOSE libraries), so a merchant verifies the
// proof offline. One key by its id: keys are never listed.

const KID = /^[A-Za-z0-9_-]{1,64}$/;

export async function GET(request: Request) {
	const m = getMessage();
	const kid = new URL(request.url).searchParams.get("kid") || "";
	if (!KID.test(kid)) return Response.json({ err: m.AGENT_MANDATE_KEY_REQUIRED }, { status: 400 });
	const limit = await getLimiter().consume(`agent-mandates:keys:${clientAddress(request.headers) ?? "unknown"}`, 300, 60_000);
	if (!limit.allowed) return Response.json({ err: m.AGENT_MANDATE_KEY_REQUIRED }, { status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil(limit.resetMs / 1000))) } });
	const key = await publishedProofKey(kid);
	if (!key) return Response.json({ err: m.AGENT_MANDATE_KEY_NOT_FOUND }, { status: 404 });
	return Response.json({ data: key, keys: [key.jwk] }, { headers: { "Cache-Control": "public, max-age=300" } });
}
