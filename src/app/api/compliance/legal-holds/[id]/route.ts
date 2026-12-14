import { getHold, heldCounts, holdAdmin } from "@/lib/platform/compliance/legal-holds";
import { withModuleAccess } from "@/lib/modules/enforcement";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// GET /api/compliance/legal-holds/[id] — one hold, with what it keeps now.

async function moduleGatedGET(_request: Request, context: { params: { id: string } }) {
	const admin = await holdAdmin("compliance.legalhold.view");
	if (!admin) return Response.json({ err: "Only organization owners and admins can manage legal holds." }, { status: 403 });
	const hold = await getHold(admin.tenantId, context.params.id);
	if (!hold) return Response.json({ err: "No such hold." }, { status: 404 });
	const counts = hold.status === "active" ? await heldCounts(admin.tenantId, hold.id).catch(() => null) : null;
	return Response.json({ data: { ...hold, preservedCounts: counts ?? hold.preservedCounts } });
}

// SHIELD: product modules — the module gate (lib/modules/enforcement.ts).
export const GET = withResolvedParams(withModuleAccess(moduleGatedGET));
