import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { listIncidents, resolveSystemAsset } from "@/lib/platform/governance/eu-ai-act";
import { alertIncidentRecorded } from "@/lib/platform/governance/eu-ai-act/alerts";
import { parseIncidentCreate } from "@/lib/platform/governance/eu-ai-act/input";
import { createIncident } from "@/lib/platform/governance/eu-ai-act/records";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: EU AI Act Art. 73 — the serious incident register.
//
// GET  /api/governance/eu-ai-act/incidents
//   The environment's serious incidents, newest first, each with its
//   reporting deadline (Art. 73(2)–(4)) and whether it is overdue or was
//   reported late.
// POST /api/governance/eu-ai-act/incidents
//   { assetKey, title, summary?, category, widespread?, reporterRole?, awareAt }
//   — record one. The deadline is worked out from the category and when the
//   organisation became aware of it; an alert goes out at once.
//
// Both act on the caller's own database config. Recording needs a signed-in
// user with compliance.findings.manage.

async function GETHandler(request: Request) {
	const m = getMessage();
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const incidents = await listIncidents(tenantId);
		const principal = await currentPrincipal(request);
		const canManage = !!principal && allows(principal.permissions, "compliance.findings.manage");
		return Response.json({ data: { incidents, canManage } });
	} catch (err) {
		consoleLog(`Serious incidents could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, input] = parseIncidentCreate(parsed.data);
	if (parseErr || !input) return Response.json({ err: parseErr }, { status: 400 });

	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const asset = await resolveSystemAsset(session.databaseConfigId, input.assetKey);
		if (!asset) return Response.json({ err: m.EU_SYSTEM_NOT_FOUND }, { status: 404 });
		const incident = await createIncident(session.databaseConfigId, input, asset.name, session.userId);
		// The system, category and deadline; never the title or summary, which may name a person.
		await recordAuditEvent({
			action: "eu_ai_act.incident.create",
			category: "change",
			targetType: "ai_serious_incident",
			targetId: incident.id,
			metadata: { tenantId: session.databaseConfigId, assetKey: incident.assetKey, category: incident.category, widespread: incident.widespread, deadlineAt: incident.deadlineAt, basis: incident.deadlineBasis },
		});
		await alertIncidentRecorded(session.databaseConfigId, incident);
		return Response.json({ data: { incident } }, { status: 201 });
	} catch (err) {
		consoleLog(`Serious incident could not be recorded: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("compliance.read", GETHandler, { requireDbConfig: true });
export const POST = withRouteAccess("compliance.findings.manage", POSTHandler, { requireDbConfig: true });
