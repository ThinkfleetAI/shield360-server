import { consoleLog } from "@/utils/log";
import { CORS, publicRateLimit } from "@/lib/security/badges/http";
import { PUBLIC_MAX_AGE_SECONDS, isPublicBadgeId } from "@/lib/security/badges/model";
import { publicBadge, publicBaseUrl, publicView, signStatement } from "@/lib/security/badges/public";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: "Secured by Shield360" badge — GET /api/badges/<public id>, public,
// no session.
//
// While the badge verifies: what the public page shows (app display name,
// organisation when the owner opted in, the checks that passed, when, the
// registered sites) and the same as a signed statement — a compact JWS
// (EdDSA, typ shield360-badge+jwt) whose header names the key id published at
// /api/badges/keys?kid=. The statement expires within an hour, so a copy kept
// elsewhere stops verifying. Anything else — unknown, disabled, failing,
// stale, module lapsed — is the same { status: "unavailable" }, signed by
// nobody and saying nothing more.

type Context = { params: Promise<Record<string, string>> | Record<string, string> };

async function GETRoute(request: Request, context: Context) {
	const limited = await publicRateLimit(request, "statement");
	if (limited) return limited;
	const id = (await context?.params)?.id;
	const cache = `public, max-age=${PUBLIC_MAX_AGE_SECONDS}`;
	const unavailable = () => Response.json({ data: { status: "unavailable" } }, { headers: { "Cache-Control": cache, ...CORS } });
	if (!isPublicBadgeId(id)) return unavailable();
	try {
		const now = new Date();
		const badge = await publicBadge(id, now);
		if (badge.status !== "verified") return unavailable();
		const signed = await signStatement(badge, now);
		const maxAge = Math.max(0, Math.min(PUBLIC_MAX_AGE_SECONDS, signed.claims.exp - Math.floor(now.getTime() / 1000)));
		return Response.json(
			{
				data: {
					...publicView(badge),
					statement: signed.statement,
					kid: signed.kid,
					expiresAt: new Date(signed.claims.exp * 1000).toISOString(),
					keysUrl: `${publicBaseUrl()}/api/badges/keys?kid=${encodeURIComponent(signed.kid)}`,
				},
			},
			{ headers: { "Cache-Control": `public, max-age=${maxAge}`, ...CORS } }
		);
	} catch (err) {
		consoleLog(`Badge statement failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ data: { status: "unavailable" } }, { status: 503, headers: { "Cache-Control": "no-store", ...CORS } });
	}
}

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const GET = withResolvedParams(GETRoute);
