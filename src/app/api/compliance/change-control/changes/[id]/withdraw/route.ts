import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { withdrawChange } from "@/lib/platform/change-control/store";
import { answer, routeId, viewerOf } from "@/lib/platform/change-control/routes";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: change control — the author takes back their own pending change.
// POST, no body. Anyone else: 403.

type Context = { params?: Record<string, string> | Promise<Record<string, string>> };

async function POSTHandler(request: Request, context: Context) {
	const [denied, viewer] = await viewerOf(request);
	if (denied) return denied;
	const id = await routeId(context);
	return answer(async () => ({ pendingChange: await withdrawChange(viewer, id) }));
}

export const POST = withResolvedParams(withRouteAccess("policies.read", withAudit(POSTHandler), { organisationWide: true }));
