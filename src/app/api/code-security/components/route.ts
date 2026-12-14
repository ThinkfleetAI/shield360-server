import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { listCodeComponents, parseComponentFilters } from "@/lib/security/code/read";
import { codeSecurityErrorResponse, codeSecurityScope, NO_STORE } from "@/lib/security/code/scope";

export const dynamic = "force-dynamic";

// SHIELD: code security — components (SBOM).
//
// GET /api/code-security/components?app&ai&q&scan
//   the packages each target's latest scan listed in the caller's current
//   environment, AI components first, up to the limit.

async function GETHandler(request: Request) {
	const m = getMessage();
	const parsed = parseComponentFilters(new URL(request.url).searchParams);
	if (!parsed.ok) return Response.json({ err: m.CODE_SECURITY_FILTER_INVALID(parsed.field) }, { status: 400, headers: NO_STORE });
	try {
		const scope = await codeSecurityScope(request);
		return Response.json({ data: await listCodeComponents(scope.databaseConfigId, parsed.filters) }, { headers: NO_STORE });
	} catch (err) {
		return codeSecurityErrorResponse(err, m.CODE_SECURITY_LOAD_FAILED);
	}
}

export const GET = withAccessLog("code_security.components.read", withRouteAccess("ai_security.read", GETHandler, { requireDbConfig: true }));
