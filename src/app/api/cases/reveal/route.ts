import getMessage from "@/constants/messages";
import { withAccessLog } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { parseRevealTarget } from "@/lib/platform/cases/input";
import { revealCaseSubject } from "@/lib/platform/cases/records";
import { revealItemSubject } from "@/lib/platform/cases/review";
import { failed } from "@/lib/platform/cases/routes";
import { entitled } from "@/lib/rbac/entitlements";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: security cases — the audited reveal.
//
// POST /api/cases/reveal  { type: "case" | "review_item", id }
//
// Who a case or a review item is about: the name behind its pseudonym.
// Requires "Reveal who a case is about" and the plan that includes revealing
// sensitive values. Every call is recorded in the audit log with the case or
// item id — never the name — whatever its outcome; a case's timeline records
// it too.

const NO_STORE = { "Cache-Control": "no-store" };

async function POSTHandler(request: Request) {
	const m = getMessage();
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, target] = parseRevealTarget(parsed.data);
	if (parseErr || !target) return Response.json({ err: parseErr }, { status: 400 });
	const notEntitled = await entitled("sensitive_value_reveal", request);
	if (notEntitled) return notEntitled;
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const [refusal, found] =
			target.type === "case" ? await revealCaseSubject(session.databaseConfigId, target.id, session.userId) : await revealItemSubject(session.databaseConfigId, target.id);
		if (refusal || !found) return Response.json({ err: refusal?.err || m.OPERATION_FAILED }, { status: refusal?.status ?? 400 });
		return Response.json({ data: { id: target.id, name: found.name, subjectType: found.subjectType } }, { headers: NO_STORE });
	} catch (err) {
		return failed(m.CASE_REVEAL_FAILED, err);
	}
}

export const POST = withAccessLog(
	"cases.subject.reveal",
	withRouteAccess("cases.reveal", POSTHandler, { requireDbConfig: true }),
	(body) => ({ targetType: body.type === "review_item" ? "review_item" : "security_case", targetId: typeof body.id === "string" ? body.id.slice(0, 64) : undefined })
);
