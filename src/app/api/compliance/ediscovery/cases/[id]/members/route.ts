import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { addMember, removeMember } from "@/lib/platform/compliance/ediscovery/cases";
import { failed, refusal, resolveCase, type CaseContext } from "@/lib/platform/compliance/ediscovery/route";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: eDiscovery — a case's members.
// POST { email, role: "manager" | "reviewer" } adds a member of the
// organisation (or changes their role); { action: "remove", userId } removes one.

async function POSTHandler(request: Request, context: CaseContext) {
	const parsed = await parseJsonBody<{ email?: unknown; role?: unknown; action?: unknown; userId?: unknown }>(request, getMessage().MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const body = parsed.data || {};
	const [denied, actor, c] = await resolveCase(request, context);
	if (denied) return denied;
	try {
		if (body.action === "remove") {
			const err = await removeMember(c, body.userId);
			return err ? refusal(err) : Response.json({ data: { ok: true } });
		}
		const [err, added] = await addMember(actor, c, body.email, body.role);
		return err ? refusal(err) : Response.json({ data: added });
	} catch (err) {
		return failed("changing case members", err);
	}
}

export const POST = withResolvedParams(withRouteAccess("ediscovery.manage", withAudit(POSTHandler), { requireDbConfig: true }));
