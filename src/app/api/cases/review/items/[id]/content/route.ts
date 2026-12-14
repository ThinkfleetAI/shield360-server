import getMessage from "@/constants/messages";
import { withAccessLog } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { getItem, readItemContent } from "@/lib/platform/cases/review";
import { caseFlags, failed } from "@/lib/platform/cases/routes";
import { isRecordId } from "@/lib/platform/cases/types";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/cases/review/items/<id>/content — what was said in a
// sampled AI interaction, read from telemetry now. Only where the
// organisation stores content (Data retention) and stored it when the item
// was sampled, and only for a reviewer who may also read requests' contents.
// Clipped, credentials redacted. Every read is recorded in the audit log.

type Context = { params?: { id?: string } };
const NO_STORE = { "Cache-Control": "no-store" };

async function GETHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isRecordId(id)) return Response.json({ err: m.CASE_INVALID_ID }, { status: 400 });
	if (!(await caseFlags(request)).canReadContent) return Response.json({ err: m.REVIEW_CONTENT_NOT_ALLOWED }, { status: 403 });
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const item = await getItem(session.databaseConfigId, id);
		if (!item) return Response.json({ err: m.REVIEW_ITEM_NOT_FOUND }, { status: 404 });
		return Response.json({ data: await readItemContent(session.databaseConfigId, item) }, { headers: NO_STORE });
	} catch (err) {
		return failed(m.REVIEW_CONTENT_FAILED, err);
	}
}

export const GET = withResolvedParams(withAccessLog(
	"cases.review.content.read",
	withRouteAccess("cases.review", GETHandler, { requireDbConfig: true }),
	(_body, context) => ({ targetType: "review_item", targetId: typeof context?.params?.id === "string" ? context.params.id.slice(0, 64) : undefined })
));
