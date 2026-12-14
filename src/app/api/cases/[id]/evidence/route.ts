import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { allowedFeedCategories } from "@/lib/platform/compliance/violations-feed";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { isCaseId, parseEvidenceList } from "@/lib/platform/cases/input";
import { addEvidence } from "@/lib/platform/cases/records";
import { auditCase, failed } from "@/lib/platform/cases/routes";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/cases/<id>/evidence { evidence: [{ kind, ref, … }] } —
// links more violations, data-protection events, detections or stories to a
// case. Evidence already linked is skipped.

type Context = { params?: { id?: string } };

async function POSTHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isCaseId(id)) return Response.json({ err: m.CASE_INVALID_ID }, { status: 400 });
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody<{ evidence?: unknown }>(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, evidence] = parseEvidenceList(parsed.data?.evidence, true);
	if (parseErr || !evidence) return Response.json({ err: parseErr }, { status: 400 });
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const principal = await currentPrincipal(request);
		const [refusal, added] = await addEvidence(session.databaseConfigId, id, evidence, session.userId, allowedFeedCategories(principal?.permissions ?? []));
		if (refusal) return Response.json({ err: refusal.err }, { status: refusal.status });
		await auditCase("cases.evidence", "security_case", id, { tenantId: session.databaseConfigId, added, kinds: Array.from(new Set(evidence.map((e) => e.kind))).join(",") });
		return Response.json({ data: { added } }, { status: 201 });
	} catch (err) {
		return failed(m.CASE_SAVE_FAILED, err);
	}
}

export const POST = withResolvedParams(withRouteAccess("cases.manage", POSTHandler, { requireDbConfig: true }));
