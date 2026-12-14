import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { PolicyError, policyScope } from "@/lib/platform/sequence-policies/scope";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { PROTECTION_PART_ACCESS, type ProtectionPart } from "@/lib/security/protection/queries";
import { readProtection } from "@/lib/security/protection/read";
import { consoleLog } from "@/utils/log";
// SHIELD: free app protection — what the free tool includes, on its narrower view.
import { freeProtectionView } from "@/lib/billing/app-protection";

export const dynamic = "force-dynamic";

// GET /api/application-security/protection
//
// SHIELD: WAF & RASP — each app's WAF and runtime protection in the caller's
// current environment: the value in effect, where it comes from, whether it is
// known to be in force, and the last 24 hours of decisions. The environment is
// checked to belong to the caller's organization (policyScope); nothing in the
// request names one. Each layer is read only where the caller's role allows
// its own page. Names, modes and counts only. Recorded as data access.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function GETHandler(request: Request) {
	try {
		const scope = await policyScope(request);
		const principal = await currentPrincipal(request);
		const permissions = principal?.permissions ?? new Set<string>();
		const can = new Set((Object.keys(PROTECTION_PART_ACCESS) as ProtectionPart[]).filter((part) => allows(permissions, PROTECTION_PART_ACCESS[part])));
		const [overview, freeTier] = await Promise.all([readProtection({ databaseConfigId: scope.databaseConfigId, can }), freeProtectionView(request, scope.organisationId)]);
		return Response.json({ data: { ...overview, freeTier } }, { headers: NO_STORE });
	} catch (err) {
		if (err instanceof PolicyError) return Response.json({ err: err.message }, { status: err.status, headers: NO_STORE });
		consoleLog(`WAF & RASP read failed (${err instanceof Error ? err.name : "error"})`);
		return Response.json({ err: getMessage().WAF_RASP_APPS_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const GET = withAccessLog("security.protection.read", withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true }));
