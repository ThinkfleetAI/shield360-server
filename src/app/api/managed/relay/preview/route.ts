import { withRouteAccess } from "@/lib/access/route-access";
import { relayPreview } from "@/lib/managed/relay/preview";
import { managedCaller, managedFailure } from "@/lib/managed/route";

export const dynamic = "force-dynamic";

// SHIELD: managed relay.
//
// GET /api/managed/relay/preview?optIns=titles,notes
//   Exactly what the next full batch would carry, built by the sender's own
//   code and passed through the same redaction: every section and field, with
//   the envelope (customer id, licence id, acknowledgements) but not the
//   signature. `optIns` previews other choices before saving them; without
//   it, the saved ones.

async function GETHandler(request: Request) {
	const [denied, caller] = await managedCaller(request);
	if (denied) return denied;
	const wanted = new URL(request.url).searchParams.get("optIns");
	try {
		return Response.json({ data: await relayPreview(caller.organisationId, wanted === null ? null : wanted.split(",")) });
	} catch (err) {
		return managedFailure(err, "Managed relay preview could not be built");
	}
}

export const GET = withRouteAccess("managed_service.manage", GETHandler, { organisationWide: true });
