import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { allowsOrganisationWide, currentPrincipal } from "@/lib/rbac/permissions";
import { BEHAVIOR_HEADERS, BEHAVIOR_MANAGE_ACCESS, behaviorError, BehaviorError } from "@/lib/behavior/scope";
import { getBehaviorSettings, parseSettingsInput, saveBehaviorSettings } from "@/lib/behavior/store";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// GET /api/telemetry/behavior/settings — the organisation's behavior engine settings.
// PUT /api/telemetry/behavior/settings — { enabled?, alertMinSeverity?, cooldownMinutes?, sensitivity?, predictionHorizonMinutes? }
//
// SHIELD: behavior engine — the settings are the organisation's: changing
// them needs alerts.manage from the organisation role (a project role neither
// grants nor removes it). Each change is in the audit log with the values
// before and after (none of them secret).

async function organisationOf(request: Request) {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal) throw new BehaviorError(m.UNAUTHORIZED_USER, 401);
	if (!principal.organisationId) throw new BehaviorError(m.NO_ORGANISATION_SELECTED, 403);
	return { principal, organisationId: principal.organisationId };
}

async function GETHandler(request: Request) {
	try {
		const { principal, organisationId } = await organisationOf(request);
		const settings = await getBehaviorSettings(organisationId);
		return Response.json({ data: { settings, canManage: allowsOrganisationWide(principal, BEHAVIOR_MANAGE_ACCESS) } }, { headers: BEHAVIOR_HEADERS });
	} catch (err) {
		return behaviorError(err);
	}
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [err, change] = parseSettingsInput(parsed.data);
	if (err || !change) return Response.json({ err }, { status: 400, headers: BEHAVIOR_HEADERS });
	try {
		const { principal, organisationId } = await organisationOf(request);
		const saved = await saveBehaviorSettings(organisationId, change, principal.userId);
		await recordAuditEvent({
			action: "behavior.settings.update",
			category: "change",
			targetType: "behavior_settings",
			targetId: organisationId,
			metadata: { before: saved.before, after: saved.after },
		});
		return Response.json({ data: { settings: saved.after, canManage: true } }, { headers: BEHAVIOR_HEADERS });
	} catch (error) {
		return behaviorError(error);
	}
}

export const GET = withRouteAccess("observability.read", GETHandler);
export const PUT = withRouteAccess("alerts.manage", PUTHandler, { organisationWide: true });
