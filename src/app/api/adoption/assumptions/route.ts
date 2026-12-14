import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { changedTypes, getRoiAssumptions, parseAssumptionsPatch, ROI_ACTION_TYPES, saveRoiAssumptions, SUGGESTED_MINUTES, type RoiAssumptions } from "@/lib/platform/adoption/assumptions";
import { adoptionOrganisation, AdoptionScopeError } from "@/lib/platform/adoption/scope";
import { allowsOrganisationWide, type Principal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: adoption & ROI — the organisation's time-saved assumptions.
//
// GET /api/adoption/assumptions — the minutes saved per action type, the
//   types there are, and suggestions an administrator may accept.
// PUT /api/adoption/assumptions { minutesPerAction: { file_edit: 3, … } } —
//   replace them. Audited with which types changed, from what to what.
//
// The assumptions are the organisation's, so both check the organisation role
// alone. The organisation is the caller's current one; an id in the request
// is not read.

const MANAGE = "costs.manage";
const NO_STORE = { "Cache-Control": "private, no-store" };

const view = (a: RoiAssumptions, principal: Principal) => ({
	...a,
	actionTypes: ROI_ACTION_TYPES,
	suggested: SUGGESTED_MINUTES,
	canEdit: allowsOrganisationWide(principal, MANAGE),
});

function failed(err: unknown): Response {
	if (err instanceof AdoptionScopeError) return Response.json({ err: err.message }, { status: err.status });
	consoleLog(`Adoption assumptions request failed: ${String(err instanceof Error ? err.message : err).slice(0, 200)}`);
	return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
}

async function GETHandler(request: Request) {
	try {
		const { principal, organisationId } = await adoptionOrganisation(request);
		return Response.json({ data: view(await getRoiAssumptions(organisationId), principal) }, { headers: NO_STORE });
	} catch (err) {
		return failed(err);
	}
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const patch = parseAssumptionsPatch(parsed.data);
	if (!patch.ok) return Response.json({ err: m.ADOPTION_ASSUMPTIONS_INVALID(patch.key ?? null) }, { status: 400 });
	try {
		const { principal, organisationId } = await adoptionOrganisation(request);
		const { before, after } = await saveRoiAssumptions(organisationId, patch.value, principal.userId);
		const changed = changedTypes(before.minutesPerAction, after.minutesPerAction);
		if (changed.length) {
			await recordAuditEvent({
				action: "adoption.assumptions.update",
				category: "change",
				targetType: "adoption_roi_settings",
				targetId: organisationId,
				metadata: {
					changed,
					before: Object.fromEntries(changed.map((type) => [type, before.minutesPerAction[type] ?? 0])),
					after: Object.fromEntries(changed.map((type) => [type, after.minutesPerAction[type] ?? 0])),
				},
			});
		}
		return Response.json({ data: view(after, principal) }, { headers: NO_STORE });
	} catch (err) {
		return failed(err);
	}
}

export const GET = withRouteAccess("costs.read", GETHandler, { organisationWide: true });
export const PUT = withRouteAccess("costs.manage", PUTHandler, { organisationWide: true });
