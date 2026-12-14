import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { getCase } from "@/lib/platform/cases/records";
import { getFinding } from "@/lib/platform/governance/findings";
import { isFindingId } from "@/lib/platform/governance/findings/types";
import { caseSummaryOf } from "@/lib/workspaces/detail-summaries";
import { consoleLog } from "@/utils/log";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: workspace detail drawers — GET /api/governance/findings/<id>/source-case:
// the security case a compliance finding was raised from, as Compliance's
// finding panel shows it (lib/workspaces/detail-summaries.ts caseSummaryOf):
// its title, state, severity and dates, never who it is about, its evidence
// or its notes. Read through the finding, with the finding's permission, in
// the caller's own database config: a finding not raised from a case, or in
// another config, is not found.

type Context = { params?: { id?: string } };

async function GETHandler(_request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isFindingId(id)) return Response.json({ err: m.FINDING_INVALID_ID }, { status: 400 });
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const finding = await getFinding(session.databaseConfigId, id);
		if (!finding) return Response.json({ err: m.FINDING_NOT_FOUND }, { status: 404 });
		if (finding.source !== "security_case" || !finding.sourceRecordId) return Response.json({ err: m.CASE_NOT_FOUND }, { status: 404 });
		const found = await getCase(session.databaseConfigId, finding.sourceRecordId);
		if (!found) return Response.json({ err: m.CASE_NOT_FOUND }, { status: 404 });
		return Response.json({ data: caseSummaryOf(found) }, { headers: { "Cache-Control": "private, no-store" } });
	} catch (err) {
		consoleLog(`A finding's case could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withResolvedParams(withRouteAccess("compliance.read", GETHandler, { requireDbConfig: true }));
