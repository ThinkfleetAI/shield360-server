import getMessage from "@/constants/messages";
import { demoEnabled } from "@/lib/demo/config";
import { createDemoLead, demoLink, parseDemoLead } from "@/lib/demo/leads";
import { foreignOrigin, preflight, reply } from "@/lib/demo/public-api";
import { signedTour } from "@/lib/demo/videos";
import { appUrl } from "@/lib/mail/invitations";
import { sendDemoLeadNotice } from "@/lib/mail/demo-leads";
import { clientAddress } from "@/lib/ratelimit/client-ip";
import { getLimiter } from "@/lib/ratelimit/limiter";

// SHIELD: gated demo — POST /api/demo/leads, the form on shield360.ai.
//
// Public: no session, called from the marketing site's browser (CORS for the
// origins in SHIELD360_DEMO_LEAD_ORIGINS). Keeps the lead, emails the sales
// inbox, and answers with the visitor's demo link and signed links to the tour
// for their role (lib/demo/videos.ts).
// Limited per address (SHIELD360_DEMO_LEADS_PER_IP_PER_HOUR, default 5).

export const dynamic = "force-dynamic";

const HOUR_MS = 60 * 60 * 1000;

export async function OPTIONS(request: Request) {
	return preflight(request);
}

export async function POST(request: Request) {
	const m = getMessage();
	if (!demoEnabled()) return reply(request, { err: m.DEMO_LEAD_UNAVAILABLE }, 404);
	if (foreignOrigin(request)) return reply(request, { err: m.DEMO_LEAD_UNAVAILABLE }, 403);

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return reply(request, { err: m.DEMO_LEAD_INVALID, code: "invalid" }, 400);
	}

	const parsed = parseDemoLead(body);
	if (!parsed.ok) {
		// A bot that filled the hidden field is told it worked, and nothing is kept.
		if (parsed.reason === "spam") return reply(request, { ok: true }, 202);
		const err =
			parsed.reason === "work-email" ? m.DEMO_LEAD_WORK_EMAIL : parsed.reason === "consent" ? m.DEMO_LEAD_CONSENT : m.DEMO_LEAD_INVALID;
		return reply(request, { err, code: parsed.reason }, parsed.reason === "invalid" ? 400 : 422);
	}

	try {
		const perHour = Number(process.env.SHIELD360_DEMO_LEADS_PER_IP_PER_HOUR) || 5;
		const limit = await getLimiter().consume(`demo:leads:${clientAddress(request.headers) ?? "unknown"}`, perHour, HOUR_MS);
		if (!limit.allowed) {
			return reply(request, { err: m.DEMO_LEAD_TOO_MANY, code: "rate-limited" }, 429, {
				"retry-after": String(Math.ceil(limit.resetMs / 1000)),
			});
		}
	} catch {
		// A limiter fault must not lose a lead.
	}

	const lead = await createDemoLead(parsed.value);
	await sendDemoLeadNotice({ ...parsed.value, expiresAt: lead.expiresAt });

	const track = parsed.value.role === "other" ? "full" : parsed.value.role;
	// The lead is kept either way; a signing fault only means the page asks again.
	const tour = await signedTour(track).catch(() => null);
	return reply(
		request,
		{ demoUrl: demoLink(lead.pass, appUrl()), track, expiresAt: lead.expiresAt.toISOString(), tour },
		201
	);
}
