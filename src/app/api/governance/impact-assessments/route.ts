import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { createAssessment, listAssessments, parseAssessmentCreate } from "@/lib/platform/governance/impact";
import { isAssetKey } from "@/lib/platform/governance/inventory/keys";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: AI system impact assessments (ISO/IEC 42001 A.5.2–A.5.5).
//
// GET  /api/governance/impact-assessments?asset=<key>
//   One row per asset: every asset with an assessment and every in-scope
//   asset of the inventory without one, its current approved version, the
//   version being worked on and the next review date, with counts. ?asset=
//   narrows the rows to one asset. Auditors may read it (lib/auditor/policy.ts).
// POST /api/governance/impact-assessments
//   { assetKey, periodDays? } — start a version, pre-filled with the facts
//   observed over the period (7, 30 or 90 days) and the latest version's
//   judgements. Refused while a version is still being worked on.
//
// Both act on the caller's own database config; a config id in the request
// is ignored. Starting one needs a signed-in user, not an API key.

async function GETHandler(request: Request) {
	const m = getMessage();
	const asset = new URL(request.url).searchParams.get("asset");
	if (asset !== null && !isAssetKey(asset)) return Response.json({ err: m.INVENTORY_INVALID_KEY }, { status: 400 });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const list = await listAssessments(tenantId);
		const principal = await currentPrincipal(request);
		// Whether to offer the forms. Every change checks the permission itself.
		const canManage = !!principal && allows(principal.permissions, "compliance.impact.manage");
		const assets = asset ? list.assets.filter((a) => a.assetKey === asset) : list.assets;
		return Response.json({ data: { ...list, assets, canManage } });
	} catch (err) {
		consoleLog(`Impact assessments could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;

	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, input] = parseAssessmentCreate(parsed.data);
	if (parseErr || !input) return Response.json({ err: parseErr }, { status: 400 });

	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;

	try {
		const [refusal, assessment] = await createAssessment(session.databaseConfigId, input, session.userId);
		if (refusal || !assessment) return Response.json({ err: refusal?.err || m.OPERATION_FAILED }, { status: refusal?.status ?? 400 });
		// The asset, version, period and which sources could not be read. Never
		// any text: the judgements may name a person, and the audit log outlives them.
		await recordAuditEvent({
			action: "impact_assessments.create",
			category: "change",
			targetType: "impact_assessment",
			targetId: assessment.id,
			metadata: {
				tenantId: session.databaseConfigId,
				assetKey: assessment.assetKey,
				version: assessment.version,
				periodDays: assessment.periodDays,
				unavailable: (assessment.facts?.unavailable ?? []).join(","),
			},
		});
		return Response.json({ data: { assessment } }, { status: 201 });
	} catch (err) {
		consoleLog(`Impact assessment could not be started: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		await recordAuditEvent({
			action: "impact_assessments.create",
			category: "change",
			targetType: "impact_assessment",
			metadata: { tenantId: session.databaseConfigId, assetKey: input.assetKey, outcome: "error" },
		}).catch(() => undefined);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("compliance.read", GETHandler, { requireDbConfig: true });
export const POST = withRouteAccess("compliance.impact.manage", POSTHandler, { requireDbConfig: true });
