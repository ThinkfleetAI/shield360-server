import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { listCases } from "@/lib/platform/cases/records";
import { readQueue } from "@/lib/platform/cases/review";
import { caseFlags, failed } from "@/lib/platform/cases/routes";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/cases/queue — the reviewer inbox: sampled items awaiting a
// review, and the open cases given to the caller or to nobody. What has
// breached its SLA first, then the riskiest, then what is due soonest.

async function GETHandler(request: Request) {
	const m = getMessage();
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const cases = await listCases(session.databaseConfigId, { status: "open" }, session.userId);
		const [queue, flags] = await Promise.all([readQueue(session.databaseConfigId, session.userId, cases), caseFlags(request)]);
		return Response.json({ data: { queue, ...flags } });
	} catch (err) {
		return failed(m.CASES_LOAD_FAILED, err);
	}
}

export const GET = withRouteAccess("cases.review", GETHandler, { requireDbConfig: true });
