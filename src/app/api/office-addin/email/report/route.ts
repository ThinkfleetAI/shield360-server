import getMessage from "@/constants/messages";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import { withAddinAccess, type AddinCaller } from "@/lib/platform/office-addin/access";
import { parseEmailInput } from "@/lib/security/email-safety/input";
import { organisationOf, reportForAddin } from "@/lib/security/email-safety/service";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: email safety — "Report this email" from the Outlook add-in.
//
// POST /api/office-addin/email/report  (same body as analyze)
//   Runs the deterministic checks (no AI call) and keeps the email as
//   reported, with the same minimal record as a detection: no body, hashed
//   people, the subject and sender only encrypted and only when the
//   organization opted in.

const PER_WINDOW = 30;
const WINDOW_MS = 10 * 60_000;

async function POSTHandler(request: Request, caller: AddinCaller) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const email = parseEmailInput(parsed.data);
	if (!email) return Response.json({ err: m.EMAIL_SAFETY_INVALID }, { status: 400 });
	const limit = await getLimiter().consume(`email-safety.report:${caller.userId}`, PER_WINDOW, WINDOW_MS);
	if (!limit.allowed) return Response.json({ err: m.EMAIL_SAFETY_BUSY }, { status: 429, headers: { "retry-after": String(Math.ceil(limit.resetMs / 1000)) } });
	const organisationId = await organisationOf(caller.databaseConfigId);
	if (!organisationId) return Response.json({ err: m.DATABASE_CONFIG_NOT_FOUND }, { status: 403 });
	try {
		const { analysis, threatId } = await reportForAddin({ organisationId, databaseConfigId: caller.databaseConfigId, userId: caller.userId }, email, null);
		if (!threatId) return Response.json({ err: m.EMAIL_SAFETY_FAILED }, { status: 500 });
		await recordAuditEvent({
			action: "email_safety.report",
			category: "change",
			targetType: "email_threat",
			targetId: threatId,
			metadata: { tenantId: caller.databaseConfigId, userId: caller.userId, via: caller.via, verdict: analysis.verdict, score: analysis.score },
		}).catch(() => undefined);
		return Response.json({ data: { threatId, verdict: analysis.verdict, headline: analysis.headline, message: m.EMAIL_SAFETY_REPORTED } }, { status: 201 });
	} catch (err) {
		consoleLog(`Email report failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.EMAIL_SAFETY_FAILED }, { status: 500 });
	}
}

// Writes a record (and, for analyze, may call the AI): refused in the read-only demo.
export const POST = withDemoReadOnly(withAddinAccess("organisation.read", POSTHandler));
