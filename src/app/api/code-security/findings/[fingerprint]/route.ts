import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { getCodeFinding } from "@/lib/security/code/read";
import { codeSecurityErrorResponse, codeSecurityScope, NO_STORE } from "@/lib/security/code/scope";
import { CODE_FINDING_FINGERPRINT } from "@/lib/security/code/types";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: code security — one finding: its advisory, package, versions, CVSS,
// CWE, file and line, when the environment first saw it, the other apps whose
// latest scans report the same flaw, its app's exposure and its status. 404
// when the caller's current environment holds no such fingerprint.

type Ctx = { params: Record<string, string> | Promise<Record<string, string>> };

async function GETHandler(request: Request, context: Ctx) {
	const m = getMessage();
	const fingerprint = String((await context.params)?.fingerprint ?? "").toLowerCase();
	if (!CODE_FINDING_FINGERPRINT.test(fingerprint)) return Response.json({ err: m.CODE_FINDING_FINGERPRINT_INVALID }, { status: 400, headers: NO_STORE });
	try {
		const scope = await codeSecurityScope(request);
		const detail = await getCodeFinding(scope.databaseConfigId, fingerprint);
		if (!detail) return Response.json({ err: m.CODE_FINDING_NOT_FOUND }, { status: 404, headers: NO_STORE });
		return Response.json({ data: { ...detail, canManage: scope.canManage } }, { headers: NO_STORE });
	} catch (err) {
		return codeSecurityErrorResponse(err, m.CODE_SECURITY_LOAD_FAILED);
	}
}

export const GET = withResolvedParams(withAccessLog("code_security.finding.read", withRouteAccess("ai_security.read", GETHandler, { requireDbConfig: true })));
