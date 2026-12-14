import getMessage from "@/constants/messages";
import { recordAuditEvent } from "@/lib/audit/route";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import { withAddinAccess, type AddinCaller } from "@/lib/platform/office-addin/access";
import { parseEmailInput } from "@/lib/security/email-safety/input";
import { analyzeForAddin, organisationOf } from "@/lib/security/email-safety/service";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: email safety — "Is this email safe?" from the Outlook add-in.
//
// POST /api/office-addin/email/analyze
//   { from, replyTo, returnPath, authenticationResults, subject, body, links,
//     attachments, internetMessageId, isCalendarInvite, imageCount }
//   Subject and body arrive already masked by the add-in and are processed
//   in memory only. Answers with the verdict, the most dangerous finding as
//   a headline, every finding with its one action, and each link's status.
//   The audit log records counts and the verdict, never content or addresses.
//   Every signed-in member may check their own mail; per-person rate limit.

const PER_WINDOW = 60;
const WINDOW_MS = 10 * 60_000;

async function POSTHandler(request: Request, caller: AddinCaller) {
	const m = getMessage();
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const email = parseEmailInput(parsed.data);
	if (!email) return Response.json({ err: m.EMAIL_SAFETY_INVALID }, { status: 400 });
	const limit = await getLimiter().consume(`email-safety.analyze:${caller.userId}`, PER_WINDOW, WINDOW_MS);
	if (!limit.allowed) return Response.json({ err: m.EMAIL_SAFETY_BUSY }, { status: 429, headers: { "retry-after": String(Math.ceil(limit.resetMs / 1000)) } });
	const organisationId = await organisationOf(caller.databaseConfigId);
	if (!organisationId) return Response.json({ err: m.DATABASE_CONFIG_NOT_FOUND }, { status: 403 });
	try {
		const { analysis, threatId } = await analyzeForAddin({ organisationId, databaseConfigId: caller.databaseConfigId, userId: caller.userId }, email, null);
		await recordAuditEvent({
			action: "email_safety.analyze",
			category: "access",
			targetType: "email",
			...(threatId ? { targetId: threatId } : {}),
			metadata: { tenantId: caller.databaseConfigId, userId: caller.userId, via: caller.via, verdict: analysis.verdict, score: analysis.score, signals: analysis.signals.length, links: analysis.links.length, ai: analysis.ai.status, aiRaised: analysis.aiRaised },
		}).catch(() => undefined);
		return Response.json({ data: { ...analysis, threatId } }, { headers: { "Cache-Control": "no-store" } });
	} catch (err) {
		consoleLog(`Email check failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.EMAIL_SAFETY_FAILED }, { status: 500 });
	}
}

// Writes a record (and, for analyze, may call the AI): refused in the read-only demo.
export const POST = withDemoReadOnly(withAddinAccess("organisation.read", POSTHandler), { ai: true });
