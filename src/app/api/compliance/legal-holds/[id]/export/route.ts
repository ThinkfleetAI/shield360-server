import { withAccessLog } from "@/lib/audit/route";
import { exportHold, holdAdmin } from "@/lib/platform/compliance/legal-holds";
import { withModuleAccess } from "@/lib/modules/enforcement";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// POST /api/compliance/legal-holds/[id]/export — everything a hold keeps, as
// JSON Lines with a manifest first. Recorded in the audit log.

async function POSTHandler(_request: Request, context: { params: { id: string } }) {
	const admin = await holdAdmin("compliance.legalhold.export");
	if (!admin) return Response.json({ err: "Only organization owners and admins can manage legal holds." }, { status: 403 });
	const exported = await exportHold(admin.tenantId, context.params.id, admin.email).catch(() => null);
	if (!exported) return Response.json({ err: "No such hold, or its records could not be read." }, { status: 404 });
	return new Response(exported.body, {
		headers: {
			"Content-Type": "application/x-ndjson; charset=utf-8",
			"Content-Disposition": `attachment; filename="shield360-legal-hold_${context.params.id}.jsonl"`,
			"Cache-Control": "no-store",
			"X-Truncated": exported.truncated ? "true" : "false",
		},
	});
}

// SHIELD: product modules — the module gate (lib/modules/enforcement.ts).
export const POST = withResolvedParams(withModuleAccess(withAccessLog("compliance.legal-hold.export", POSTHandler, (_body, context) => ({
	targetType: "legal-hold",
	targetId: context?.params?.id,
}))));
