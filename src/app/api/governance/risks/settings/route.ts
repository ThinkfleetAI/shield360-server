import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { parseThreshold, saveScoreThreshold } from "@/lib/platform/governance/risk/records";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// PUT /api/governance/risks/settings — the risk score (0–100) at which an AI
// asset raises a risk.threshold alert, for the caller's own database config.
// The register's GET returns the current value.

async function PUTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;

	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, threshold] = parseThreshold(parsed.data);
	if (parseErr || threshold === null) return Response.json({ err: parseErr }, { status: 400 });

	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;

	try {
		const saved = await saveScoreThreshold(session.databaseConfigId, threshold, session.userId);
		await recordAuditEvent({
			action: "risk.settings.update",
			category: "change",
			targetType: "ai_risk_settings",
			targetId: session.databaseConfigId,
			metadata: { tenantId: session.databaseConfigId, scoreThreshold: saved.after, previousScoreThreshold: saved.before },
		});
		return Response.json({ data: { scoreThreshold: saved.after } });
	} catch (err) {
		consoleLog(`AI risk settings could not be saved: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const PUT = withRouteAccess("risk.manage", PUTHandler, { requireDbConfig: true });
