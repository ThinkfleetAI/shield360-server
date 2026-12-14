import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { analystError, analystScope } from "@/lib/platform/analyst/scope";
import { allows } from "@/lib/rbac/permissions";
import { getMissedThreatThresholds, saveMissedThreatThresholds } from "@/lib/security/missed-threats/scan";
import { overridesOf, parseThresholdsInput } from "@/lib/security/missed-threats/settings";

export const dynamic = "force-dynamic";

// SHIELD: AI Defense — what people miss: the detectors' thresholds for the
// caller's own environment (never one named by the request).
// GET  needs collector.read; answers the thresholds in force (defaults where
//      nothing changed) and whether the caller may change them.
// PUT  { thresholds: { <detector>: { <field>: number } } } needs
//      collector.manage. Strict: an unknown detector or field, or a value
//      outside its safe range, is a 400 naming it; malformed JSON is a 400.
//      Only what differs from the defaults is stored; audited.

const MANAGE = "collector.manage";
const NO_STORE = { "Cache-Control": "private, no-store" };

async function readJson(request: Request): Promise<{ ok: true; body: unknown } | { ok: false }> {
	try {
		return { ok: true, body: await request.json() };
	} catch {
		return { ok: false };
	}
}

async function GETHandler(request: Request) {
	try {
		const scope = await analystScope(request);
		const view = await getMissedThreatThresholds(scope.databaseConfigId);
		return Response.json({ ...view, canManage: allows(scope.principal.permissions, MANAGE) }, { headers: NO_STORE });
	} catch (err) {
		return analystError(err);
	}
}

async function PUTHandler(request: Request) {
	const parsed = await readJson(request);
	if (!parsed.ok) return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	const input = parseThresholdsInput(parsed.body);
	if (!input.ok) return Response.json({ err: getMessage().MT_INVALID(input.field), field: input.field }, { status: 400, headers: NO_STORE });
	try {
		const scope = await analystScope(request);
		const saved = await saveMissedThreatThresholds({ organisationId: scope.organisationId, databaseConfigId: scope.databaseConfigId }, input.thresholds, scope.userId);
		await recordAuditEvent({
			action: "security.missed_threats.thresholds.update",
			targetType: "database_config",
			targetId: scope.databaseConfigId,
			metadata: { changed: JSON.stringify(overridesOf(saved.thresholds)).slice(0, 1000) },
		}).catch(() => undefined);
		return Response.json({ ...saved, canManage: true }, { headers: NO_STORE });
	} catch (err) {
		return analystError(err);
	}
}

export const GET = withRouteAccess("collector.read", GETHandler, { requireDbConfig: true });
export const PUT = withAudit(withRouteAccess(MANAGE, PUTHandler, { requireDbConfig: true }));
