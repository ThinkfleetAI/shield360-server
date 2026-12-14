import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { setCaseHold } from "@/lib/platform/compliance/ediscovery/cases";
import { failed, refusal, resolveCase, type CaseContext } from "@/lib/platform/compliance/ediscovery/route";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: eDiscovery — POST { holdId, link: true | false }: give a case a legal
// hold from its environment, or take one away. A hold belongs to one case.

async function POSTHandler(request: Request, context: CaseContext) {
	const parsed = await parseJsonBody<{ holdId?: unknown; link?: unknown }>(request, getMessage().MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [denied, actor, c] = await resolveCase(request, context);
	if (denied) return denied;
	try {
		const err = await setCaseHold(actor, c, parsed.data?.holdId, parsed.data?.link !== false);
		if (err) return refusal(err);
		return Response.json({ data: { ok: true } });
	} catch (err) {
		return failed("linking a hold", err);
	}
}

export const POST = withResolvedParams(withRouteAccess("ediscovery.manage", withAudit(POSTHandler), { requireDbConfig: true }));
