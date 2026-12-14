import { withAudit } from "@/lib/audit/route";
import { getHold, holdAdmin, preserveHold } from "@/lib/platform/compliance/legal-holds";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// POST /api/compliance/legal-holds/[id]/preserve — copy what the hold covers
// now rather than at the next hourly run.

async function POSTHandler(_request: Request, context: { params: { id: string } }) {
	const admin = await holdAdmin("compliance.legalhold.create");
	if (!admin) return Response.json({ err: "Only organization owners and admins can manage legal holds." }, { status: 403 });
	const hold = await getHold(admin.tenantId, context.params.id);
	if (!hold || hold.status !== "active") return Response.json({ err: "No active hold with that id." }, { status: 404 });
	return Response.json({ data: await preserveHold(hold.id) });
}

export const POST = withResolvedParams(withAudit(POSTHandler));
