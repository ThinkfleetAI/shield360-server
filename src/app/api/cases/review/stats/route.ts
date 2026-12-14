import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { listItems, readTuning } from "@/lib/platform/cases/review";
import { failed } from "@/lib/platform/cases/routes";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/cases/review/stats — policy tuning: how reviews came out
// per sampling policy and guard category, and how cases each detection rule
// opened were closed, over the last 90 days, with what each suggests; and the
// latest reviews.

async function GETHandler() {
	const m = getMessage();
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const [tuning, reviewed] = await Promise.all([readTuning(session.databaseConfigId), listItems(session.databaseConfigId, "reviewed")]);
		return Response.json({ data: { tuning, reviewed } });
	} catch (err) {
		return failed(m.CASES_LOAD_FAILED, err);
	}
}

export const GET = withRouteAccess("cases.review", GETHandler, { requireDbConfig: true });
