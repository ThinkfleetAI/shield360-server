import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog, withAudit } from "@/lib/audit/route";
import { caseDetail, changeCase, parseCaseChange } from "@/lib/platform/compliance/ediscovery/cases";
import { failed, refusal, resolveCase, type CaseContext } from "@/lib/platform/compliance/ediscovery/route";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: eDiscovery — one case.
//
// GET   — the case, its legal holds, members, review sets with their review
//   progress and its recent searches. Recorded as an access.
// PATCH — { name?, matter?, description?, customTags?, status?, reason? }:
//   change the case, close it (a reason is required) or reopen it.

async function GETHandler(request: Request, context: CaseContext) {
	const [denied, actor, c] = await resolveCase(request, context);
	if (denied) return denied;
	try {
		return Response.json({ data: await caseDetail(actor, c) });
	} catch (err) {
		return failed("reading a case", err);
	}
}

async function PATCHHandler(request: Request, context: CaseContext) {
	const parsed = await parseJsonBody(request, getMessage().MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [changeErr, change] = parseCaseChange(parsed.data);
	if (changeErr || !change) return refusal(changeErr!);
	const [denied, actor, c] = await resolveCase(request, context);
	if (denied) return denied;
	try {
		const [err, saved] = await changeCase(actor, c, change);
		if (err || !saved) return refusal(err!);
		return Response.json({ data: saved });
	} catch (err) {
		return failed("changing a case", err);
	}
}

export const GET = withResolvedParams(withRouteAccess(
	"ediscovery.view",
	withAccessLog("compliance.ediscovery.case.view", GETHandler, (_body, context) => ({ targetType: "ediscovery_case", targetId: context?.params?.id })),
	{ requireDbConfig: true }
));
export const PATCH = withResolvedParams(withRouteAccess("ediscovery.manage", withAudit(PATCHHandler), { requireDbConfig: true }));
