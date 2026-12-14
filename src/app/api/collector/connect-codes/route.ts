import { withAudit } from "@/lib/audit/route";
import { createConnectCode } from "@/lib/platform/collector/connect-code";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";

export const dynamic = "force-dynamic";

// POST /api/collector/connect-codes
//
// SHIELD: a one-time code that connects one browser extension installed by
// hand to the current environment (see lib/platform/collector/connect-code.ts).
// The same permission as creating an install key: either one lets a browser
// report into this environment. The code is in this response only.

async function POSTHandler() {
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	const { code, expiresAt } = await createConnectCode(session);
	return Response.json({ code, expiresAt: expiresAt.toISOString() });
}

export const POST = withAudit(withCurrentOrganisationPermission("collector.enroll", POSTHandler));
