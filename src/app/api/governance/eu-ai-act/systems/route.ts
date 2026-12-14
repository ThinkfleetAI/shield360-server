import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { resolveSystemAsset } from "@/lib/platform/governance/eu-ai-act";
import { parseSystemChange } from "@/lib/platform/governance/eu-ai-act/input";
import { saveSystem } from "@/lib/platform/governance/eu-ai-act/records";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: EU AI Act — PATCH /api/governance/eu-ai-act/systems
//   { assetKey, riskClass?, systemRole?, annexIiiArea?, annexI?,
//     creditOrInsurance?, rationale?, transparency?, euDatabaseId?, docRefs?,
//     markReviewed? } — one AI system's classification (Art. 5, 6, Annex III),
//   Art. 50 checklist, EU database id (Art. 49) and Annex IV document
//   references. The asset must be one this environment knows: an inventory
//   asset or a system already classified here. An Annex III system not
//   treated as high-risk needs its rationale (Art. 6(4)).

async function PATCHHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, change] = parseSystemChange(parsed.data);
	if (parseErr || !change) return Response.json({ err: parseErr }, { status: 400 });

	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const asset = await resolveSystemAsset(session.databaseConfigId, change.assetKey);
		if (!asset) return Response.json({ err: m.EU_SYSTEM_NOT_FOUND }, { status: 404 });
		const [refusal, saved] = await saveSystem(session.databaseConfigId, change, asset, session.userId);
		if (refusal || !saved) return Response.json({ err: refusal?.err || m.OPERATION_FAILED }, { status: refusal?.status ?? 400 });
		if (saved.changed.length) {
			// Which fields changed and the class; never the rationale or document references, which are free text.
			await recordAuditEvent({
				action: "eu_ai_act.system.update",
				category: "change",
				targetType: "eu_ai_act_system",
				targetId: change.assetKey,
				metadata: {
					tenantId: session.databaseConfigId,
					changed: saved.changed.join(","),
					riskClass: saved.after.riskClass,
					previousRiskClass: saved.before.riskClass,
					systemRole: saved.after.systemRole,
					annexIiiArea: saved.after.annexIiiArea ?? "",
					registered: !!saved.after.euDatabaseId,
				},
			});
		}
		return Response.json({ data: { system: saved.after, changed: saved.changed } });
	} catch (err) {
		consoleLog(`EU AI Act system could not be saved: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const PATCH = withRouteAccess("compliance.soa.manage", PATCHHandler, { requireDbConfig: true });
