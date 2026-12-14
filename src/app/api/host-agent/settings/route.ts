import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { mayContain } from "@/lib/platform/detections/contain-access";
import { NO_STORE, readBody } from "@/lib/platform/host-agent/http";
import { parseHostSettings, raisesHostPower } from "@/lib/platform/host-agent/model";
import { getHostSettings, saveHostSettings } from "@/lib/platform/host-agent/store";
import { currentPrincipal } from "@/lib/rbac/permissions";

export const dynamic = "force-dynamic";

// SHIELD: GET/PUT /api/host-agent/settings — the organization's host agent
// response settings (every host of every project reads them). Monitor by
// default. Reading needs collector.read; changing needs collector.manage,
// checked against the organization role; a change that gives automatic
// response more power (turning it on, a lower threshold, a new action, a
// longer TTL, a narrower allow list, fan-out on) also needs the containment
// permission.

async function GETHandler(request: Request) {
	const principal = await currentPrincipal(request);
	if (!principal?.organisationId) return Response.json({ err: getMessage().NO_ORGANISATION_SELECTED }, { status: 403, headers: NO_STORE });
	return Response.json(await getHostSettings(principal.organisationId), { headers: NO_STORE });
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const read = await readBody(request, 64 * 1024);
	if (!read.ok) return Response.json({ err: m.HA_MALFORMED }, { status: read.status, headers: NO_STORE });
	const principal = await currentPrincipal(request);
	if (!principal?.organisationId || !principal.userId) return Response.json({ err: m.NO_ORGANISATION_SELECTED }, { status: 403, headers: NO_STORE });
	const before = await getHostSettings(principal.organisationId);
	const parsed = parseHostSettings(read.body, before);
	if (!parsed.ok) return Response.json({ err: m.HA_INVALID_FIELD(parsed.field) }, { status: 400, headers: NO_STORE });
	if (raisesHostPower(before, parsed.settings) && !mayContain(principal)) return Response.json({ err: m.HA_NEEDS_CONTAIN }, { status: 403, headers: NO_STORE });
	const saved = await saveHostSettings(principal.organisationId, principal.userId, parsed.settings);
	await recordAuditEvent({
		action: "host_agent.settings.update",
		targetType: "host_agent_settings",
		targetId: principal.organisationId,
		metadata: { mode: saved.mode, threshold: saved.threshold, actions: saved.actions, ttlMinutes: saved.ttlMinutes, allowProcesses: saved.allowProcesses.length, allowAddresses: saved.allowAddresses.length, managementAddresses: saved.managementAddresses.length, honeypots: saved.honeypots, decoyPorts: saved.decoyPorts, fanOut: saved.fanOut, captureArgs: saved.captureArgs },
	}).catch(() => undefined);
	return Response.json(saved, { headers: NO_STORE });
}

export const GET = withRouteAccess("collector.read", GETHandler, { organisationWide: true });
export const PUT = withAudit(withRouteAccess("collector.manage", PUTHandler, { organisationWide: true }));
