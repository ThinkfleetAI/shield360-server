import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { getProvenanceSetting, parseProvenanceSettingPatch, saveProvenanceSetting, type ProvenanceSettingState } from "@/lib/platform/provenance/setting";
import { allowsOrganisationWide, currentPrincipal, type Principal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: activity provenance — whether the caller's organisation records it.
//
// GET /api/organisation/provenance — the setting, where it comes from (the
//   default, the deployment's old setting, or an administrator's choice) and
//   whether an administrator should be asked to turn it on.
// PUT /api/organisation/provenance { enabled } — choose. Audited.
//
// The setting is the organisation's, so both check the organisation role
// alone, and changing it needs data_retention.manage: it decides what is
// stored. The organisation is the caller's current one; an id in the request
// is not read. PROVENANCE_ENABLED=false still stops recording for every
// organisation whatever is chosen here, and the answer says so.

const MANAGE = "data_retention.manage";
const NO_STORE = { "Cache-Control": "private, no-store" };

type View = ProvenanceSettingState & { canEdit: boolean };

async function place(request: Request): Promise<{ principal: Principal; organisationId: string } | Response> {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401 });
	if (!principal.organisationId) return Response.json({ err: m.NO_ORGANISATION_SELECTED }, { status: 403 });
	return { principal, organisationId: principal.organisationId };
}

const view = (state: ProvenanceSettingState, principal: Principal): View => ({ ...state, canEdit: allowsOrganisationWide(principal, MANAGE) });

async function GETHandler(request: Request) {
	const placed = await place(request);
	if (placed instanceof Response) return placed;
	try {
		return Response.json({ data: view(await getProvenanceSetting(placed.organisationId), placed.principal) }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Provenance setting read failed: ${String(err instanceof Error ? err.message : err).slice(0, 200)}`);
		return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
	}
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const patch = parseProvenanceSettingPatch(parsed.data);
	if (!patch) return Response.json({ err: m.PROVENANCE_SETTING_INVALID }, { status: 400 });
	const placed = await place(request);
	if (placed instanceof Response) return placed;
	try {
		const { before, after } = await saveProvenanceSetting(placed.organisationId, patch.enabled, placed.principal.userId);
		await recordAuditEvent({
			action: "provenance.setting.update",
			category: "change",
			targetType: "provenance_setting",
			targetId: placed.organisationId,
			metadata: { before: { enabled: before.enabled, source: before.source }, after: { enabled: after.enabled, source: after.source }, deploymentOff: after.deploymentOff },
		});
		return Response.json({ data: view(after, placed.principal) }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Provenance setting save failed: ${String(err instanceof Error ? err.message : err).slice(0, 200)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("organisation.read", GETHandler, { organisationWide: true });
export const PUT = withRouteAccess("data_retention.manage", PUTHandler, { organisationWide: true });
