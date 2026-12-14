import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { deleteLiteracy } from "@/lib/platform/governance/eu-ai-act/records";
import { isRecordId } from "@/lib/platform/governance/eu-ai-act/types";
import { consoleLog } from "@/utils/log";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: EU AI Act Art. 4 — DELETE /api/governance/eu-ai-act/literacy/<id>
//   Removes one literacy record recorded in error, in the caller's own
//   database config. Needs compliance.soa.manage.

type Context = { params?: { id?: string } };

async function DELETEHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isRecordId(id)) return Response.json({ err: m.EU_LITERACY_NOT_FOUND }, { status: 404 });
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		if (!(await deleteLiteracy(session.databaseConfigId, id))) return Response.json({ err: m.EU_LITERACY_NOT_FOUND }, { status: 404 });
		await recordAuditEvent({ action: "eu_ai_act.literacy.delete", category: "change", targetType: "ai_literacy_record", targetId: id, metadata: { tenantId: session.databaseConfigId } });
		return Response.json({ data: { deleted: true } });
	} catch (err) {
		consoleLog(`AI literacy record could not be deleted: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const DELETE = withResolvedParams(withRouteAccess("compliance.soa.manage", DELETEHandler, { requireDbConfig: true }));
