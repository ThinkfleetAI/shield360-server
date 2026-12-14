import getMessage from "@/constants/messages";
import { assessmentEmailAvailable, emailKey, sendAssessmentReport } from "@/lib/platform/assessment/leads";
import { assessmentCorsHeaders, assessmentEnabled, parseReportRequest } from "@/lib/platform/assessment/request";
import { clientAddress } from "@/lib/ratelimit/client-ip";
import { getLimiter } from "@/lib/ratelimit/limiter";

export const dynamic = "force-dynamic";

// POST /api/assessment/report
//
// SHIELD: the shield360.ai assessment page asks for a visitor's report by
// email. No session: the page is on another origin, so the route answers CORS
// for the origins in SHIELD360_ASSESSMENT_ORIGINS only, and 404 where none is
// set (every self-hosted install).
//
// Anyone can name any address, so the limits are what stop this being used to
// send mail at someone: a few per address per day, a few per caller per hour,
// and a ceiling across the deployment. The email's content is built from the
// validated result code, never from free text.

const PER_ADDRESS_PER_DAY = 3;
const PER_CALLER_PER_HOUR = 10;
const PER_DEPLOYMENT_PER_DAY = 500;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

function respond(request: Request, body: unknown, init: { status?: number; headers?: Record<string, string> } = {}) {
	return Response.json(body, { ...init, headers: { ...(init.headers || {}), ...(assessmentCorsHeaders(request) || {}) } });
}

export async function POST(request: Request) {
	const m = getMessage();
	if (!assessmentEnabled()) return Response.json({ err: m.ASSESSMENT_NOT_FOUND }, { status: 404 });
	if (!assessmentCorsHeaders(request)) return Response.json({ err: m.ASSESSMENT_FORBIDDEN }, { status: 403 });
	if (!assessmentEmailAvailable()) return respond(request, { err: m.ASSESSMENT_UNAVAILABLE }, { status: 503 });

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return respond(request, { err: m.ASSESSMENT_MALFORMED }, { status: 400 });
	}
	const parsed = parseReportRequest(body);
	if (!parsed) return respond(request, { err: m.ASSESSMENT_MALFORMED }, { status: 400 });
	// A filled honeypot gets the same answer as a real request, and nothing is sent.
	if (parsed.bot) return respond(request, { ok: true });

	const limiter = getLimiter();
	const caller = clientAddress(request.headers) || "unknown";
	const checks = [
		await limiter.consume(`assessment.report.caller:${caller}`, PER_CALLER_PER_HOUR, HOUR_MS),
		await limiter.consume(`assessment.report.address:${emailKey(parsed.request.email)}`, PER_ADDRESS_PER_DAY, DAY_MS),
		await limiter.consume("assessment.report.all", PER_DEPLOYMENT_PER_DAY, DAY_MS),
	];
	const refused = checks.find((c) => !c.allowed);
	if (refused) {
		return respond(request, { err: m.ASSESSMENT_BUSY }, { status: 429, headers: { "retry-after": String(Math.ceil(refused.resetMs / 1000)) } });
	}

	const sent = await sendAssessmentReport(parsed.request);
	if (!sent) return respond(request, { err: m.ASSESSMENT_SEND_FAILED }, { status: 502 });
	return respond(request, { ok: true });
}

export function OPTIONS(request: Request) {
	const cors = assessmentEnabled() ? assessmentCorsHeaders(request) : null;
	return new Response(null, { status: 204, headers: { Allow: "POST, OPTIONS", ...(cors || {}) } });
}
