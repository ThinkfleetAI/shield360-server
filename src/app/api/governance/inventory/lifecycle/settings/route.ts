import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import {
	MAX_HISTORY_RETENTION_DAYS,
	MAX_VANISH_GRACE_DAYS,
	MIN_HISTORY_RETENTION_DAYS,
	MIN_VANISH_GRACE_DAYS,
	parseSettingsUpdate,
} from "@/lib/platform/governance/inventory/lifecycle/model";
import { getLifecycleSettings, organisationOfConfig, saveLifecycleSettings } from "@/lib/platform/governance/inventory/lifecycle/store";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: inventory lifecycle — the organisation's settings: how many days an
// asset may go unseen before it is called vanished, and how many days of
// inventory history are kept.
//
// GET  /api/governance/inventory/lifecycle/settings
// PUT  /api/governance/inventory/lifecycle/settings  { vanishGraceDays?, historyRetentionDays? }
//
// Organisation-scoped: the organisation is the one the caller's current
// environment belongs to, and only the caller's organisation role counts for
// a change (a project role neither widens nor narrows it).

const BOUNDS = {
	vanishGraceDays: { min: MIN_VANISH_GRACE_DAYS, max: MAX_VANISH_GRACE_DAYS },
	historyRetentionDays: { min: MIN_HISTORY_RETENTION_DAYS, max: MAX_HISTORY_RETENTION_DAYS },
};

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
		const settings = await getLifecycleSettings(placed.organisationId);
		const principal = await currentPrincipal(request);
		const canManage = !!principal && !principal.auditor && allows(principal.organisationPermissions ?? principal.permissions, "inventory.manage");
		return Response.json({ data: { settings, bounds: BOUNDS, canManage } });
	} catch (err) {
		consoleLog(`AI inventory lifecycle settings could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [field, patch] = parseSettingsUpdate(parsed.data);
	if (field || !patch) {
		const err = field === "vanishGraceDays" || field === "historyRetentionDays" ? m.INVENTORY_LIFECYCLE_INVALID_SETTING(field, BOUNDS[field].min, BOUNDS[field].max) : m.MALFORMED_INPUTS;
		return Response.json({ err }, { status: 400 });
	}
	const [denied, placed] = await placeOrganisation(request);
	if (denied) return denied;
	try {
		const { before, after } = await saveLifecycleSettings(placed.organisationId, patch, placed.userId);
		await recordAuditEvent({
			action: "inventory.lifecycle_settings.update",
			category: "change",
			targetType: "organisation",
			targetId: placed.organisationId,
			metadata: { before, after },
		});
		return Response.json({ data: { settings: after, bounds: BOUNDS } });
	} catch (err) {
		consoleLog(`AI inventory lifecycle settings could not be saved: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("inventory.read", GETHandler, { requireDbConfig: true });
export const PUT = withRouteAccess("inventory.manage", PUTHandler, { requireDbConfig: true, organisationWide: true });
