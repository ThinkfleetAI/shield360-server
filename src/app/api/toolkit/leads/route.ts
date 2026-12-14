import getMessage from "@/constants/messages";
import { foreignOrigin, preflight, reply } from "@/lib/demo/public-api";
import { sendToolkitLeadNotice } from "@/lib/mail/toolkit-leads";
import { clientAddress } from "@/lib/ratelimit/client-ip";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { signedToolkits, toolkitEnabled } from "@/lib/toolkit/files";
import { createToolkitLead, parseToolkitLead, toolkitLeadsPerHour } from "@/lib/toolkit/leads";

// SHIELD: compliance toolkit — POST /api/toolkit/leads, the download form on
// shield360.ai.
//
// Public: no session, called from the marketing site's browser (CORS for the
// origins in SHIELD360_DEMO_LEAD_ORIGINS, shared with the demo form). Keeps the
// lead, emails the sales inbox, and answers with signed links to the kits asked
// for (lib/toolkit/files.ts). 404 where no toolkit bucket is configured (every
// self-hosted install). Limited per address (SHIELD360_TOOLKIT_LEADS_PER_IP_PER_HOUR, default 5).

export const dynamic = "force-dynamic";

const HOUR_MS = 60 * 60 * 1000;

export async function OPTIONS(request: Request) {
	return preflight(request);
}

export async function POST(request: Request) {
	const m = getMessage();
	if (!toolkitEnabled()) return reply(request, { err: m.TOOLKIT_LEAD_UNAVAILABLE }, 404);
	if (foreignOrigin(request)) return reply(request, { err: m.TOOLKIT_LEAD_UNAVAILABLE }, 403);

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return reply(request, { err: m.TOOLKIT_LEAD_INVALID, code: "invalid" }, 400);
	}

	const parsed = parseToolkitLead(body);
	if (!parsed.ok) {
		// A bot that filled the hidden field is told it worked, and nothing is kept.
		if (parsed.reason === "spam") return reply(request, { ok: true }, 202);
		const err =
			parsed.reason === "work-email" ? m.TOOLKIT_LEAD_WORK_EMAIL : parsed.reason === "consent" ? m.TOOLKIT_LEAD_CONSENT : m.TOOLKIT_LEAD_INVALID;
		return reply(request, { err, code: parsed.reason }, parsed.reason === "invalid" ? 400 : 422);
	}

	try {
		const limit = await getLimiter().consume(`toolkit:leads:${clientAddress(request.headers) ?? "unknown"}`, toolkitLeadsPerHour(), HOUR_MS);
		if (!limit.allowed) {
			return reply(request, { err: m.TOOLKIT_LEAD_TOO_MANY, code: "rate-limited" }, 429, {
				"retry-after": String(Math.ceil(limit.resetMs / 1000)),
			});
		}
	} catch {
		// A limiter fault must not lose a lead.
	}

	await createToolkitLead(parsed.value);
	await sendToolkitLeadNotice(parsed.value);

	// The lead is kept either way; a signing fault only means the page asks again.
	const downloads = await signedToolkits(parsed.value.kits).catch(() => null);
	return reply(request, { downloads: downloads ?? [] }, 201);
}
