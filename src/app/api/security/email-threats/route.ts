import getMessage from "@/constants/messages";
import { NO_STORE } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { securityCaller } from "@/lib/security/automation/http";
import { listEmailThreats, parseThreatFilter } from "@/lib/security/email-safety/threats";

export const dynamic = "force-dynamic";

// SHIELD: email safety screen (Security → Detect → Email safety).
// GET /api/security/email-threats?days=&verdict=&status=&source=&campaign=&sender=&recipient=&host=
//     the kept emails of the caller's current environment over the window,
//     with counts and campaigns for the same filter. Bounded (threats.ts
//     MAX_ROWS). People are pseudonyms; never a subject, sender or body.
//     A malformed filter is a 400 naming the field.

async function GETHandler(request: Request) {
	const parsed = parseThreatFilter(new URL(request.url).searchParams);
	if (!parsed.ok) return Response.json({ err: getMessage().EMT_INVALID_FILTER(parsed.field), field: parsed.field }, { status: 400, headers: NO_STORE });
	const [denied, caller] = await securityCaller(request);
	if (denied) return denied;
	// SHIELD: email connectors — whether the caller may act on campaigns (collector.manage); the actions route checks again.
	const { allows, currentPrincipal } = await import("@/lib/rbac/permissions");
	const principal = await currentPrincipal(request).catch(() => null);
	const canAct = !!principal && !principal.auditor && allows(principal.organisationPermissions ?? principal.permissions, "collector.manage");
	return Response.json({ ...(await listEmailThreats(caller.env.databaseConfigId, parsed.filter)), canAct }, { headers: NO_STORE });
}

export const GET = withCurrentOrganisationPermission("policies.read", GETHandler);
