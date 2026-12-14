import { withAudit } from "@/lib/audit/route";
import { holdAdmin, releaseHold } from "@/lib/platform/compliance/legal-holds";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// POST /api/compliance/legal-holds/[id]/release — end a hold. A reason is
// required; the hold's copies are removed and ordinary retention applies.

async function POSTHandler(request: Request, context: { params: { id: string } }) {
	const admin = await holdAdmin("compliance.legalhold.release");
	if (!admin) return Response.json({ err: "Only organization owners and admins can manage legal holds." }, { status: 403 });
	let reason = "";
	try {
		reason = String(((await request.json()) as { reason?: unknown })?.reason ?? "").trim();
	} catch {
		// handled below
	}
	if (!reason) return Response.json({ err: "Say why the hold is being released." }, { status: 400 });
	const released = await releaseHold(admin, context.params.id, reason);
	if (!released) return Response.json({ err: "No active hold with that id." }, { status: 404 });
	return Response.json({ data: released });
}

export const POST = withResolvedParams(withAudit(POSTHandler));
