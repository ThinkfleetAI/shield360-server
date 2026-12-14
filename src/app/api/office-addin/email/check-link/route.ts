import getMessage from "@/constants/messages";
import { recordAuditEvent } from "@/lib/audit/route";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import { withAddinAccess, type AddinCaller } from "@/lib/platform/office-addin/access";
import { parseLinkInput } from "@/lib/security/email-safety/input";
import { checkLinkForAddin, organisationOf } from "@/lib/security/email-safety/service";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: email safety — "Check a link" from the Outlook add-in.
//
// POST /api/office-addin/email/check-link { url }
//   The same checks as a link inside an email. Lookups see the host, or the
//   address with its query and fragment stripped. The audit log records the
//   status only.

const PER_WINDOW = 60;
const WINDOW_MS = 10 * 60_000;

async function POSTHandler(request: Request, caller: AddinCaller) {
	const m = getMessage();
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const url = parseLinkInput(parsed.data);
	if (!url) return Response.json({ err: m.EMAIL_SAFETY_LINK_INVALID }, { status: 400 });
	const limit = await getLimiter().consume(`email-safety.link:${caller.userId}`, PER_WINDOW, WINDOW_MS);
	if (!limit.allowed) return Response.json({ err: m.EMAIL_SAFETY_BUSY }, { status: 429, headers: { "retry-after": String(Math.ceil(limit.resetMs / 1000)) } });
	const organisationId = await organisationOf(caller.databaseConfigId);
	if (!organisationId) return Response.json({ err: m.DATABASE_CONFIG_NOT_FOUND }, { status: 403 });
	try {
		const result = await checkLinkForAddin({ organisationId, databaseConfigId: caller.databaseConfigId, userId: caller.userId }, url);
		if (!result) return Response.json({ err: m.EMAIL_SAFETY_LINK_INVALID }, { status: 400 });
		await recordAuditEvent({
			action: "email_safety.check_link",
			category: "access",
			targetType: "link",
			metadata: { tenantId: caller.databaseConfigId, userId: caller.userId, via: caller.via, status: result.link.status, signals: result.signals.length },
		}).catch(() => undefined);
		return Response.json({ data: result }, { headers: { "Cache-Control": "no-store" } });
	} catch (err) {
		consoleLog(`Link check failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.EMAIL_SAFETY_FAILED }, { status: 500 });
	}
}

// Writes a record (and, for analyze, may call the AI): refused in the read-only demo.
export const POST = withDemoReadOnly(withAddinAccess("organisation.read", POSTHandler));
