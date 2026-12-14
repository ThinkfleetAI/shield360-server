import getMessage from "@/constants/messages";
import { authenticateCollector, COLLECTOR_TOKEN_HEADER } from "@/lib/platform/collector/enrollment";
import { agentScope } from "@/lib/licensing/agent-scope";
import { buildAgentEntitlement, newEntitlementId, signAgentEntitlement, validEntitlementInput } from "@/lib/licensing/agent-entitlement";

export const dynamic = "force-dynamic";

// SHIELD: open-core agents — GET /api/collector/device/entitlement: the
// signed agent entitlement (lib/licensing/agent-entitlement.ts) for the
// enrolled device whose collector token is sent. The organisation, project
// and environment come from the token's device, never from the request, and
// the modules from what the organisation holds now. 14 days; the commercial
// agents fetch a new one when a week is left. The token is never logged.
//
//   200 { entitlement, expiresAt, modules, features }
//   401 no or unknown token · 404 not offered here (self-hosted) or no
//   organisation · 503 no signing key, or the modules could not be read

export async function GET(request: Request) {
	const m = getMessage();
	const collector = await authenticateCollector(request.headers.get(COLLECTOR_TOKEN_HEADER));
	if (!collector) return Response.json({ err: m.COLLECTOR_TOKEN_REJECTED }, { status: 401 });
	const [refused, scope] = await agentScope(collector);
	if (refused) return refused;
	const input = {
		organisationId: scope.organisationId,
		projectId: scope.projectId,
		databaseConfigId: scope.databaseConfigId,
		deviceId: collector.id,
		deviceKind: collector.kind,
		modules: scope.modules,
	};
	if (!validEntitlementInput(input)) return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	const payload = buildAgentEntitlement(input, scope.signing.kid, newEntitlementId(), new Date());
	const entitlement = signAgentEntitlement(payload, scope.signing.key);
	return Response.json(
		{ entitlement, expiresAt: payload.expiresAt, modules: payload.modules, features: payload.features },
		{ headers: { "Cache-Control": "no-store" } }
	);
}
