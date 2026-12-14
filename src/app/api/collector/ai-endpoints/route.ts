import getMessage from "@/constants/messages";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { type AiEndpoint, parseAiEndpoints } from "@/lib/platform/collector/ai-endpoints";
import { getAiEndpoints, saveAiEndpoints } from "@/lib/platform/collector/ai-endpoints-store";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import asaw from "@/utils/asaw";

export const dynamic = "force-dynamic";

// SHIELD: the organisation's own cloud AI endpoints for the signed-in user's
// current environment (database config), which collectors receive in the AI
// catalog with their policy (device-catalog.ts). Read with the permission that
// reads the collection policy; changed with the one that changes it.

async function GETHandler() {
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	const [err, endpoints] = await asaw(getAiEndpoints(session.databaseConfigId));
	if (err || !endpoints) return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
	return Response.json({ endpoints });
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	const [parseErr, endpoints] = parseAiEndpoints(body);
	if (parseErr || !endpoints) return Response.json({ err: parseErr }, { status: 400 });

	const [, before] = await asaw(getAiEndpoints(session.databaseConfigId));
	const [err, saved] = await asaw(saveAiEndpoints(session.databaseConfigId, endpoints, session.userId));
	if (err || !saved) return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });

	// Host names of the organisation's own infrastructure: what machines look
	// for, so a change to them is on the record.
	const from = (before || []).map((e: AiEndpoint) => e.host);
	const to = saved.map((e: AiEndpoint) => e.host);
	if (JSON.stringify(from) !== JSON.stringify(to)) {
		await recordAuditEvent({
			action: "collector.ai_endpoints.update",
			category: "change",
			targetType: "collector_ai_endpoints",
			targetId: session.databaseConfigId,
			metadata: { tenantId: session.databaseConfigId, before: from, after: to },
		}).catch(() => undefined);
	}
	return Response.json({ endpoints: saved });
}

export const GET = withCurrentOrganisationPermission("collector.read", GETHandler);
export const PUT = withAudit(withCurrentOrganisationPermission("collector.policy", PUTHandler));
