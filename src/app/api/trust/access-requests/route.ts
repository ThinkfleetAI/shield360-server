import getMessage from "@/constants/messages";
import { notifyTrustAccessRequest } from "@/lib/mail/trust-access-requests";
import { clientAddress } from "@/lib/ratelimit/client-ip";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { ACCESS_REQUEST_LIMITS, parseAccessRequest } from "@/lib/trust/access-requests";
import { verifyTrustBotCheck } from "@/lib/trust/bot-check";
import { trustCenterEnabled, trustRequestsPerHour } from "@/lib/trust/config";
import { requestablePolicies } from "@/lib/trust/public";
import { createAccessRequest } from "@/lib/trust/store";

// SHIELD: trust center — POST /api/trust/access-requests, the form on the
// public trust page asking to read a request-only policy.
//
// Public: no session is read (constants/route.ts lists it), so the handler
// does what the middleware would: it accepts only a same-origin browser
// request, limits each address (SHIELD360_TRUST_REQUESTS_PER_IP_PER_HOUR,
// default 5), and needs a Shield360 Bot Check pass from the trust site
// (lib/trust/bot-check.ts); without a configured site the form is off (503).
// It keeps only the form's fields and the NDA acknowledgement time, tells the
// platform administrators, and never echoes what was sent. 404 outside the
// cloud edition.

export const dynamic = "force-dynamic";

const HOUR_MS = 60 * 60 * 1000;
const NO_STORE = { "Cache-Control": "no-store" };

const reply = (body: unknown, status: number, headers: Record<string, string> = {}) =>
	Response.json(body, { status, headers: { ...NO_STORE, ...headers } });

/** The Origin names this host: a browser on the trust page itself. */
function sameOrigin(request: Request): boolean {
	const origin = request.headers.get("origin");
	// As middleware/check-csrf.ts compares it: the Host header the load balancer keeps.
	const host = request.headers.get("host");
	if (!origin || !host) return false;
	try {
		return new URL(origin).host.toLowerCase() === host.toLowerCase();
	} catch {
		return false;
	}
}

export async function POST(request: Request) {
	const m = getMessage();
	if (!trustCenterEnabled()) return reply({ err: m.TRUST_REQUEST_UNAVAILABLE }, 404);
	if (!sameOrigin(request)) return reply({ err: m.TRUST_REQUEST_FORBIDDEN }, 403);

	const address = clientAddress(request.headers);
	try {
		const limit = await getLimiter().consume(`trust:access:${address ?? "unknown"}`, trustRequestsPerHour(), HOUR_MS);
		if (!limit.allowed) {
			return reply({ err: m.TRUST_REQUEST_TOO_MANY, code: "rate-limited" }, 429, { "retry-after": String(Math.ceil(limit.resetMs / 1000)) });
		}
	} catch {
		// A limiter fault does not open the form wider: the Bot Check still decides.
	}

	let body: unknown;
	try {
		const text = await request.text();
		if (text.length > ACCESS_REQUEST_LIMITS.bodyBytes) return reply({ err: m.TRUST_REQUEST_INVALID, code: "invalid" }, 400);
		body = JSON.parse(text);
	} catch {
		return reply({ err: m.TRUST_REQUEST_INVALID, code: "invalid" }, 400);
	}

	const parsed = parseAccessRequest(body, await requestablePolicies());
	if (!parsed.ok) {
		// A bot that filled the hidden field is told it worked, and nothing is kept.
		if (parsed.reason === "spam") return reply({ ok: true }, 202);
		const err = parsed.reason === "work-email" ? m.TRUST_REQUEST_WORK_EMAIL : parsed.reason === "nda" ? m.TRUST_REQUEST_NDA_REQUIRED : m.TRUST_REQUEST_INVALID;
		return reply({ err, code: parsed.reason }, parsed.reason === "invalid" ? 400 : 422);
	}

	const check = await verifyTrustBotCheck(parsed.botCheck, address).catch(() => "unavailable" as const);
	if (check === "unavailable") return reply({ err: m.TRUST_REQUEST_UNAVAILABLE, code: "unavailable" }, 503);
	if (check === "fail") return reply({ err: m.TRUST_REQUEST_BOT_CHECK, code: "bot-check" }, 422);

	await createAccessRequest(parsed.value);
	await notifyTrustAccessRequest(parsed.value);
	return reply({ ok: true }, 201);
}
