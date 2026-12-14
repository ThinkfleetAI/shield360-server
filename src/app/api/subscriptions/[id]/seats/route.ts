import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { assignSeat } from "@/lib/platform/collector/subscriptions";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// Gives a person a seat. The user name is the one the collector reports, which
// is what usage is matched on; every machine that person reports from rolls up
// to this seat.

async function POSTHandler(request: Request, context: { params: { id: string } }) {
	const m = getMessage();
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;

	let body: { userName?: unknown; displayName?: unknown };
	try {
		body = (await request.json()) as { userName?: unknown; displayName?: unknown };
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}

	const userName = typeof body?.userName === "string" ? body.userName.trim() : "";
	if (!userName) {
		return Response.json(
			{ err: "A seat needs the user name the collector reports." },
			{ status: 400 }
		);
	}

	const seat = await assignSeat(
		session.databaseConfigId,
		context.params.id,
		userName,
		typeof body?.displayName === "string" ? body.displayName : "",
		session.userId
	);
	if (!seat) {
		return Response.json({ err: m.OPERATION_FAILED }, { status: 404 });
	}
	return Response.json({ seat });
}

export const POST = withResolvedParams(withAudit(
	withCurrentOrganisationPermission("costs.manage", POSTHandler)
));
