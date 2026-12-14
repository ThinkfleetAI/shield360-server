import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { APP_SECURITY_AGENT_ACCESS, APP_SECURITY_PART_ACCESS, readApplicationSecurity } from "@/lib/application-security/read";
import { APP_SECURITY_PARTS } from "@/lib/application-security/shared";
import { withAccessLog } from "@/lib/audit/route";
import { PolicyError, policyScope } from "@/lib/platform/sequence-policies/scope";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { appNameOf } from "@/lib/security/app-identity";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET /api/application-security[?app=<name>]
//
// SHIELD: Application security — each app's protection in the caller's current
// environment: WAF and runtime protection modes, open vulnerabilities and code
// findings, and the agent identity it is linked to. `app` narrows the answer
// to one app. The environment is checked to belong to the caller's
// organization (policyScope); nothing in the request names one. Each part is
// read only where the caller's role allows the page it comes from. Names,
// modes and counts only. Recorded as data access.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function GETHandler(request: Request) {
	const m = getMessage();
	const raw = new URL(request.url).searchParams.get("app");
	const app = raw === null ? null : appNameOf(raw);
	if (app === "") return Response.json({ err: m.APPSEC_INVALID_APP }, { status: 400, headers: NO_STORE });
	try {
		const scope = await policyScope(request);
		const principal = await currentPrincipal(request);
		const permissions = principal?.permissions ?? new Set<string>();
		const data = await readApplicationSecurity(
			{
				databaseConfigId: scope.databaseConfigId,
				can: new Set(APP_SECURITY_PARTS.filter((part) => allows(permissions, APP_SECURITY_PART_ACCESS[part]))),
				canSeeAgents: allows(permissions, APP_SECURITY_AGENT_ACCESS),
				canContain: !principal?.auditor && allows(permissions, "agent_authorization.manage"),
			},
			app
		);
		return Response.json({ data }, { headers: NO_STORE });
	} catch (err) {
		if (err instanceof PolicyError) return Response.json({ err: err.message }, { status: err.status, headers: NO_STORE });
		consoleLog(`Application security read failed (${err instanceof Error ? err.name : "error"})`);
		return Response.json({ err: m.APPSEC_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const GET = withAccessLog("application_security.apps.read", withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true }));
