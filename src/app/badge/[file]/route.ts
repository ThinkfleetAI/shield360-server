import { consoleLog } from "@/utils/log";
import { etagOf, notModified, publicRateLimit } from "@/lib/security/badges/http";
import { badgeImage } from "@/lib/security/badges/image";
import { isPublicBadgeId } from "@/lib/security/badges/model";
import { UNAVAILABLE, publicBadge, publicBaseUrl } from "@/lib/security/badges/public";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: "Secured by Shield360" badge — GET /badge/<public id>.svg, public,
// no session (outside the middleware matcher, like the verification page).
//
// The image site owners embed: verified while the badge's checks pass, else a
// neutral "verification unavailable" (lib/security/badges/image.ts). Short
// public caching (at most 5 minutes) and an ETag, so revocation shows within
// minutes; rate limited per address.

type Context = { params: Promise<Record<string, string>> | Record<string, string> };

const FILE = /^([A-Za-z0-9_-]{24})\.svg$/;

async function GETRoute(request: Request, context: Context) {
	const limited = await publicRateLimit(request, "image");
	if (limited) return limited;
	const file = (await context?.params)?.file || "";
	const id = FILE.exec(file)?.[1];
	let badge = UNAVAILABLE;
	if (isPublicBadgeId(id)) {
		try {
			badge = await publicBadge(id);
		} catch (err) {
			consoleLog(`Badge image lookup failed: ${err instanceof Error ? err.name : "error"}`);
		}
	}
	const image = badgeImage(badge, request.headers, publicBaseUrl());
	const etag = etagOf(image.svg);
	const headers = { ...image.headers, ETag: etag };
	if (notModified(request, etag)) return new Response(null, { status: 304, headers });
	return new Response(image.svg, { status: 200, headers });
}

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const GET = withResolvedParams(GETRoute);
