import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { redTeamContext } from "@/lib/red-team/context";
import { errorResponse, NO_STORE, readBody } from "@/lib/red-team/http";
import { addTarget } from "@/lib/red-team/store";
// SHIELD: red team — Business and up (lib/red-team/plan-gate.ts).
import { redTeamPlanRefusal } from "@/lib/red-team/plan-gate";

export const dynamic = "force-dynamic";

// SHIELD: red team — POST /api/red-team/targets { host }: a host to prove
// ownership of. Answers its verification token; nothing can be run against
// it until a check passes (targets/:id/verify).

async function POSTHandler(request: Request) {
	const parsed = await readBody(request);
	if ("error" in parsed) return parsed.error;
	const c = await redTeamContext(request);
	if (c.denied) return c.denied;
	const unpaid = await redTeamPlanRefusal(request);
	if (unpaid) return unpaid;
	try {
		return Response.json({ target: await addTarget(c, parsed.body.host) }, { status: 201, headers: NO_STORE });
	} catch (err) {
		return errorResponse(err);
	}
}

export const POST = withAudit(withRouteAccess("red_team.manage", POSTHandler));
