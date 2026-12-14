import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { listAssignees } from "@/lib/platform/cases/records";
import { failed } from "@/lib/platform/cases/routes";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/cases/assignees — who a case may be given to: the
// organisation's members (never Auditors), by name.

async function GETHandler() {
	const m = getMessage();
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		return Response.json({ data: { assignees: await listAssignees(session.databaseConfigId), me: session.userId } });
	} catch (err) {
		return failed(m.CASES_LOAD_FAILED, err);
	}
}

export const GET = withRouteAccess("cases.read", GETHandler, { requireDbConfig: true });
