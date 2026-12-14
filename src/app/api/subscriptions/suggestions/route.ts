import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { loadSubscriptions } from "@/lib/platform/collector/cost";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { AcceptInput, acceptSeatSuggestion, loadSeatSuggestions, parseAccept } from "@/lib/platform/collector/seat-suggestions";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";

export const dynamic = "force-dynamic";

// SHIELD: paid plans the collector reports people signed in to with no seat
// on file, and accepting one: the subscription is created from the catalog
// (or the seat added to the one on file) in one step, audited.

async function GETHandler() {
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	return Response.json(await loadSeatSuggestions(session.databaseConfigId, await loadSubscriptions(session.databaseConfigId)));
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	let body: AcceptInput;
	try {
		body = (await request.json()) as AcceptInput;
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	if (!body || typeof body !== "object") return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const parsed = parseAccept(body);
	if ("error" in parsed) return Response.json({ err: parsed.error }, { status: 400 });
	const result = await acceptSeatSuggestion(session.databaseConfigId, parsed, await loadSubscriptions(session.databaseConfigId), session.userId);
	if (!result) return Response.json({ err: m.SEAT_SUGGESTION_GONE }, { status: 404 });
	return Response.json(result);
}

export const GET = withCurrentOrganisationPermission("costs.read", GETHandler);
export const POST = withAudit(withCurrentOrganisationPermission("costs.manage", POSTHandler));
