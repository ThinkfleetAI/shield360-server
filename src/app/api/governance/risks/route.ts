import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { filterRisks, getRiskRegister, parseRiskFilters } from "@/lib/platform/governance/risk";
import { createRisk, parseRiskCreate } from "@/lib/platform/governance/risk/records";
import { assetNames } from "@/lib/platform/governance/inventory/asset-names";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// GET  /api/governance/risks?status=&category=&level=&source=&owner=&asset=&q=
//   The AI risk register of the caller's own database config: every risk,
//   worst first, with the summary and heat map (of the whole register,
//   whatever is filtered).
// POST /api/governance/risks — enter a risk by hand.
//
// Both act on the caller's own database config; a config id in the request
// is ignored.

async function GETHandler(request: Request) {
	const m = getMessage();
	const [filterErr, filters] = parseRiskFilters(new URL(request.url).searchParams);
	if (filterErr || !filters) return Response.json({ err: filterErr }, { status: 400 });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const register = await getRiskRegister(tenantId);
		const principal = await currentPrincipal(request);
		// Whether to offer the forms. The changes check the permission themselves.
		const canManage = !!principal && allows(principal.permissions, "risk.manage");
		const risks = filterRisks(register.risks, filters);
		// SHIELD: linked assets by name, so the sheet never shows a raw key.
		const names = await assetNames(tenantId, risks.flatMap((r) => r.assetKeys));
		return Response.json({ data: { ...register, risks, canManage, assetNames: names } });
	} catch (err) {
		consoleLog(`AI risk register could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;

	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, fields] = parseRiskCreate(parsed.data);
	if (parseErr || !fields) return Response.json({ err: parseErr }, { status: 400 });

	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;

	try {
		const risk = await createRisk(session.databaseConfigId, fields, session.userId);
		// The category, ratings and status; not the title, description, owner or plan, which may name a person.
		await recordAuditEvent({
			action: "risk.create",
			category: "change",
			targetType: "ai_risk",
			targetId: risk.id,
			metadata: {
				tenantId: session.databaseConfigId,
				category: risk.category,
				likelihood: risk.likelihood,
				impact: risk.impact,
				score: risk.score,
				status: risk.status,
				treatment: risk.treatment,
				assetKeys: risk.assetKeys,
			},
		});
		return Response.json({ data: { risk } }, { status: 201 });
	} catch (err) {
		consoleLog(`AI risk could not be created: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("risk.read", GETHandler, { requireDbConfig: true });
export const POST = withRouteAccess("risk.manage", POSTHandler, { requireDbConfig: true });
