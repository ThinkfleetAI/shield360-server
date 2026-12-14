import getMessage from "@/constants/messages";
import { demoEnabled } from "@/lib/demo/config";
import { demoPassValid } from "@/lib/demo/leads";
import { foreignOrigin, preflight, reply } from "@/lib/demo/public-api";
import { isDemoTour, signedTour } from "@/lib/demo/videos";
import { clientAddress } from "@/lib/ratelimit/client-ip";
import { getLimiter } from "@/lib/ratelimit/limiter";

// SHIELD: gated demo — POST /api/demo/video { pass, tour }.
//
// A visitor who filled in the form on shield360.ai comes back, or their tour
// link expired mid-visit: their demo pass buys fresh signed links to a tour.
// No pass, no video. POST so the pass never lands in a URL or an access log.
// Limited per address (SHIELD360_DEMO_VIDEO_PER_IP_PER_HOUR, default 60).

export const dynamic = "force-dynamic";

const HOUR_MS = 60 * 60 * 1000;

export async function OPTIONS(request: Request) {
	return preflight(request);
}

export async function POST(request: Request) {
	const m = getMessage();
	if (!demoEnabled()) return reply(request, { err: m.DEMO_LEAD_UNAVAILABLE }, 404);
	if (foreignOrigin(request)) return reply(request, { err: m.DEMO_LEAD_UNAVAILABLE }, 403);

	let body: Record<string, unknown>;
	try {
		const parsed: unknown = await request.json();
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
		body = parsed as Record<string, unknown>;
	} catch {
		return reply(request, { err: m.DEMO_VIDEO_INVALID, code: "invalid" }, 400);
	}
	if (!isDemoTour(body.tour) || typeof body.pass !== "string") {
		return reply(request, { err: m.DEMO_VIDEO_INVALID, code: "invalid" }, 400);
	}

	try {
		const perHour = Number(process.env.SHIELD360_DEMO_VIDEO_PER_IP_PER_HOUR) || 60;
		const limit = await getLimiter().consume(`demo:video:${clientAddress(request.headers) ?? "unknown"}`, perHour, HOUR_MS);
		if (!limit.allowed) {
			return reply(request, { err: m.DEMO_LEAD_TOO_MANY, code: "rate-limited" }, 429, {
				"retry-after": String(Math.ceil(limit.resetMs / 1000)),
			});
		}
	} catch {
		// A limiter fault falls through to the pass check, which still guards the video.
	}

	if (!(await demoPassValid(body.pass))) return reply(request, { err: m.DEMO_VIDEO_PASS_INVALID, code: "pass" }, 403);

	const tour = await signedTour(body.tour).catch(() => null);
	if (!tour) return reply(request, { err: m.DEMO_VIDEO_UNAVAILABLE, code: "unavailable" }, 503);
	return reply(request, tour, 200);
}
