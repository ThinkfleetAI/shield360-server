import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { createReviewSet } from "@/lib/platform/compliance/ediscovery/review";
import { failed, refusal, resolveCase, type CaseContext } from "@/lib/platform/compliance/ediscovery/route";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: eDiscovery — POST { name }: start an empty review set in a case.

async function POSTHandler(request: Request, context: CaseContext) {
	const parsed = await parseJsonBody<{ name?: unknown }>(request, getMessage().MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [denied, actor, c] = await resolveCase(request, context);
	if (denied) return denied;
	try {
		const [err, set] = await createReviewSet(actor, c, parsed.data?.name);
		return err ? refusal(err) : Response.json({ data: set }, { status: 201 });
	} catch (err) {
		return failed("starting a review set", err);
	}
}

export const POST = withResolvedParams(withRouteAccess("ediscovery.manage", withAudit(POSTHandler), { requireDbConfig: true }));
