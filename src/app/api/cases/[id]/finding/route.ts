import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { isCaseId } from "@/lib/platform/cases/input";
import { getCase } from "@/lib/platform/cases/records";
import { getFinding } from "@/lib/platform/governance/findings";
import { findingSummaryOf } from "@/lib/workspaces/detail-summaries";
import { consoleLog } from "@/utils/log";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: workspace detail drawers — GET /api/cases/<id>/finding: the
// compliance finding a security case was escalated to, as Security's case
// panel shows it (lib/workspaces/detail-summaries.ts findingSummaryOf): its
// title, state, framework, controls and dates, never its owner or the text
// recorded on it. Read through the case, with the case's permission, in the
// caller's own database config: a case without a finding, or in another
// config, is not found.

type Context = { params?: { id?: string } };

async function GETHandler(_request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isCaseId(id)) return Response.json({ err: m.CASE_INVALID_ID }, { status: 400 });
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const found = await getCase(session.databaseConfigId, id);
		if (!found) return Response.json({ err: m.CASE_NOT_FOUND }, { status: 404 });
		if (!found.findingId) return Response.json({ err: m.FINDING_NOT_FOUND }, { status: 404 });
		const finding = await getFinding(session.databaseConfigId, found.findingId);
		if (!finding) return Response.json({ err: m.FINDING_NOT_FOUND }, { status: 404 });
		return Response.json({ data: findingSummaryOf(finding) }, { headers: { "Cache-Control": "private, no-store" } });
	} catch (err) {
		consoleLog(`A case's finding could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withResolvedParams(withRouteAccess("cases.read", GETHandler, { requireDbConfig: true }));
