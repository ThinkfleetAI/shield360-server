import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { parseSettingsChange, readSettings, saveSettings } from "@/lib/platform/governance/management-system";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: internal audits and management reviews — the settings.
//
// GET /api/governance/management-system/settings — the review interval and
//   audit frequency in months, the last review held and when the next falls due.
// PUT /api/governance/management-system/settings —
//   { reviewIntervalMonths?, auditFrequencyMonths? } (whole months, 1 to 36).
//
// Both act on the caller's own database config.

async function GETHandler(request: Request) {
	const m = getMessage();
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		return Response.json({ data: { settings: await readSettings(tenantId) } });
	} catch (err) {
		consoleLog(`Management system settings could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;

	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, change] = parseSettingsChange(parsed.data);
	if (parseErr || !change) return Response.json({ err: parseErr }, { status: 400 });

	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;

	try {
		const { before, after } = await saveSettings(session.databaseConfigId, change, session.userId);
		await recordAuditEvent({
			action: "management_system.settings.update",
			category: "change",
			targetType: "management_system_settings",
			targetId: session.databaseConfigId,
			metadata: {
				tenantId: session.databaseConfigId,
				reviewIntervalMonths: after.reviewIntervalMonths,
				auditFrequencyMonths: after.auditFrequencyMonths,
				previousReviewIntervalMonths: before.reviewIntervalMonths,
				previousAuditFrequencyMonths: before.auditFrequencyMonths,
			},
		});
		return Response.json({ data: { settings: after } });
	} catch (err) {
		consoleLog(`Management system settings could not be saved: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("compliance.read", GETHandler, { requireDbConfig: true });
export const PUT = withRouteAccess("compliance.reviews.manage", PUTHandler, { requireDbConfig: true });
