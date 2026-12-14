import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { protectReadiness } from "@/lib/platform/agent-gateway/protect/readiness";
import { adminContext } from "../../shared";

export const dynamic = "force-dynamic";

// SHIELD: Shield Protect — is this environment ready to enforce, and what does each surface honestly cover.
// GET /api/agent-access/protect/readiness

async function GETHandler(request: Request) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	return Response.json({ data: await protectReadiness(ctx.tenantId) }, { headers: { "Cache-Control": "no-store" } });
}

export const GET = withCurrentOrganisationPermission("agent_access.read", GETHandler);
