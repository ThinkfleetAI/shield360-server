import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { parseMethodology } from "@/lib/platform/governance/ai-systems/input";
import { getMethodology, organisationOfConfig, saveMethodology } from "@/lib/platform/governance/ai-systems/store";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: NAIC AI system register — the organisation's risk methodology.
//
// GET /api/governance/ai-systems/methodology
// PUT /api/governance/ai-systems/methodology
//   { materialityAmount?, materialityCurrency?, materialityBasis?,
//     materialitySetBy?, materialitySetOn?, riskCriteria? }
//
// Organisation-scoped: the organisation is the one the caller's current
// environment belongs to, and only the caller's organisation role counts for
// a change (a project role neither widens nor narrows it).

/** The caller's organisation, from their current environment; a response to send when it cannot be placed. */
async function placeOrganisation(request: Request): Promise<[Response, null] | [null, { organisationId: string; userId: string }]> {
	const m = getMessage();
	const [denied, session] = await requireCollectorSession();
	if (denied) return [denied, null];
	const organisationId = await organisationOfConfig(session.databaseConfigId);
	if (!organisationId) return [Response.json({ err: m.DATABASE_CONFIG_NOT_FOUND }, { status: 404 }), null];
	const principal = await currentPrincipal(request);
	if (principal?.organisationId && principal.organisationId !== organisationId) return [Response.json({ err: m.DATABASE_CONFIG_NOT_FOUND }, { status: 403 }), null];
	return [null, { organisationId, userId: session.userId }];
}

async function GETHandler(request: Request) {
	const m = getMessage();
	const [denied, placed] = await placeOrganisation(request);
	if (denied) return denied;
	try {
		const methodology = await getMethodology(placed.organisationId);
		const principal = await currentPrincipal(request);
		const canManage = !!principal && !principal.auditor && allows(principal.organisationPermissions ?? principal.permissions, "inventory.manage");
		return Response.json({ data: { methodology, canManage } });
	} catch (err) {
		consoleLog(`AI risk methodology could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, patch] = parseMethodology(parsed.data);
	if (parseErr || !patch) return Response.json({ err: parseErr }, { status: 400 });
	const [denied, placed] = await placeOrganisation(request);
	if (denied) return denied;
	try {
		const { before, after } = await saveMethodology(placed.organisationId, patch, placed.userId);
		const changed = (Object.keys(patch) as (keyof typeof patch)[]).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
		// The threshold and its date; the basis, who set it and the criteria are free text, recorded only as changed.
		await recordAuditEvent({
			action: "ai_system.methodology.update",
			category: "change",
			targetType: "organisation",
			targetId: placed.organisationId,
			metadata: {
				changed,
				materialityAmount: after.materialityAmount,
				materialityCurrency: after.materialityCurrency,
				materialitySetOn: after.materialitySetOn,
				previousMaterialityAmount: before.materialityAmount,
				previousMaterialityCurrency: before.materialityCurrency,
			},
		});
		return Response.json({ data: { methodology: after, changed } });
	} catch (err) {
		consoleLog(`AI risk methodology could not be saved: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("inventory.read", GETHandler, { requireDbConfig: true });
export const PUT = withAudit(withRouteAccess("inventory.manage", PUTHandler, { requireDbConfig: true, organisationWide: true }));
