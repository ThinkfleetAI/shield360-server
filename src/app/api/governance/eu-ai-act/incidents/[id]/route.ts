import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { parseIncidentPatch } from "@/lib/platform/governance/eu-ai-act/input";
import { updateIncident } from "@/lib/platform/governance/eu-ai-act/records";
import { isRecordId } from "@/lib/platform/governance/eu-ai-act/types";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: EU AI Act Art. 73 — PATCH /api/governance/eu-ai-act/incidents/<id>
//   { status?, providerInformedAt?, initialReportAt?, reportSentAt?, authority?,
//     reference?, correctiveAction?, title?, summary?, category?, widespread?,
//     reporterRole?, awareAt? } — record what happened next. A report date
//   moves an open incident to reported; the deadline is worked out again.
//   Applied only if nobody changed the incident since it was read (409).

type Context = { params?: { id?: string } };

async function PATCHHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isRecordId(id)) return Response.json({ err: m.EU_INCIDENT_NOT_FOUND }, { status: 404 });
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, patch] = parseIncidentPatch(parsed.data);
	if (parseErr || !patch) return Response.json({ err: parseErr }, { status: 400 });

	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const [refusal, saved] = await updateIncident(session.databaseConfigId, id, patch, session.userId);
		if (refusal || !saved) return Response.json({ err: refusal?.err || m.OPERATION_FAILED }, { status: refusal?.status ?? 400 });
		if (saved.changed.length) {
			await recordAuditEvent({
				action: "eu_ai_act.incident.update",
				category: "change",
				targetType: "ai_serious_incident",
				targetId: id,
				metadata: {
					tenantId: session.databaseConfigId,
					changed: saved.changed.join(","),
					status: saved.after.status,
					previousStatus: saved.before.status,
					deadlineAt: saved.after.deadlineAt,
					late: saved.after.late,
				},
			});
		}
		return Response.json({ data: { incident: saved.after, changed: saved.changed } });
	} catch (err) {
		consoleLog(`Serious incident could not be updated: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const PATCH = withResolvedParams(withRouteAccess("compliance.findings.manage", PATCHHandler, { requireDbConfig: true }));
