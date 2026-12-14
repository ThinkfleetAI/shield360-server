import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { cycloneDxForScan } from "@/lib/security/code/cyclonedx";
import { codeSecurityErrorResponse, codeSecurityScope, NO_STORE } from "@/lib/security/code/scope";

export const dynamic = "force-dynamic";

// SHIELD: code security — GET /api/code-security/components/export?scan=<id>
// answers that scan's components and their vulnerabilities as a CycloneDX
// 1.5 JSON download. Only a target's latest scan keeps its components, so an
// older scan, or one of another environment, is not found. Recorded as data
// access.

const SCAN_ID = /^[A-Za-z0-9_-]{1,64}$/;

async function GETHandler(request: Request) {
	const m = getMessage();
	const scanId = (new URL(request.url).searchParams.get("scan") || "").trim();
	if (!SCAN_ID.test(scanId)) return Response.json({ err: m.CODE_SECURITY_FILTER_INVALID("scan") }, { status: 400, headers: NO_STORE });
	try {
		const scope = await codeSecurityScope(request);
		const result = await cycloneDxForScan(scope.databaseConfigId, scanId);
		if (!result) return Response.json({ err: m.CODE_SCAN_NOT_FOUND }, { status: 404, headers: NO_STORE });
		const file = `${result.scan.app}-${result.scan.targetName}`.replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 100) || "scan";
		return new Response(JSON.stringify(result.bom, null, 2), {
			headers: {
				...NO_STORE,
				"Content-Type": "application/vnd.cyclonedx+json; charset=utf-8",
				"Content-Disposition": `attachment; filename="${file}.cdx.json"`,
				"X-Content-Type-Options": "nosniff",
			},
		});
	} catch (err) {
		return codeSecurityErrorResponse(err, m.CODE_SECURITY_LOAD_FAILED);
	}
}

export const GET = withAccessLog("code_security.sbom.export", withRouteAccess("ai_security.read", GETHandler, { requireDbConfig: true }));
