import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { listChanges } from "@/lib/platform/change-control/store";
import { answer, viewerOf } from "@/lib/platform/change-control/routes";
import { isChangeStatus } from "@/lib/platform/change-control/types";

export const dynamic = "force-dynamic";

// SHIELD: change control — the caller's organisation's policy and
// detection-rule changes, newest first.
//
//   GET ?status=pending (default) | all | approved | applied | rejected | withdrawn | stale
//
// Needs View agent policies across the organisation; detection-rule changes
// are listed only for those who may also read detection rules.

async function GETHandler(request: Request) {
	const [denied, viewer] = await viewerOf(request);
	if (denied) return denied;
	const status = new URL(request.url).searchParams.get("status") || "pending";
	if (status !== "all" && !isChangeStatus(status)) return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 });
	return answer(async () => ({ changes: await listChanges(viewer, status) }));
}

export const GET = withRouteAccess("policies.read", GETHandler, { organisationWide: true });
