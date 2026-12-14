import getMessage from "@/constants/messages";
import { isKeyId } from "@/lib/platform/agent-authorization/signing";
import { CORS, publicRateLimit } from "@/lib/security/badges/http";
import { publishedBadgeKey } from "@/lib/security/badges/public";

export const dynamic = "force-dynamic";

// SHIELD: "Secured by Shield360" badge — GET /api/badges/keys?kid=<key id>,
// public, no session.
//
// The public key a badge statement names in its header, as a JWK
// ({ keys: [jwk] }, OKP Ed25519), so anyone verifies a statement offline. One
// key by its id, current or rotated out; keys are never listed. An unknown id
// is 404 with { keys: [] }.

export async function GET(request: Request) {
	const m = getMessage();
	const kid = new URL(request.url).searchParams.get("kid") || "";
	if (!isKeyId(kid)) return Response.json({ err: m.APP_BADGE_KEY_REQUIRED }, { status: 400, headers: CORS });
	const limited = await publicRateLimit(request, "keys");
	if (limited) return limited;
	const jwk = await publishedBadgeKey(kid);
	if (!jwk) return Response.json({ err: m.APP_BADGE_KEY_NOT_FOUND, keys: [] }, { status: 404, headers: { "Cache-Control": "no-store", ...CORS } });
	return Response.json({ keys: [jwk] }, { headers: { "Cache-Control": "public, max-age=3600", ...CORS } });
}
