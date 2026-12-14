import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAccessLog } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { listCodeScans, parseScanFilters } from "@/lib/security/code/read";
import { removeCodeTarget } from "@/lib/security/code/scans";
import { codeSecurityErrorResponse, codeSecurityScope, NO_STORE } from "@/lib/security/code/scope";

export const dynamic = "force-dynamic";

// SHIELD: code security — scan history.
//
// GET /api/code-security/history?app&targetType&targetName&scan
//   every scanned target of the caller's current environment, and the scans
//   of those the filters pick, newest first, with their counts, commit and
//   branch. `scan` (the link `shield360 scan` prints) also returns that scan
//   and its target's history; a scan of another environment is not found.

async function GETHandler(request: Request) {
	const m = getMessage();
	const parsed = parseScanFilters(new URL(request.url).searchParams);
	if (!parsed.ok) return Response.json({ err: m.CODE_SECURITY_FILTER_INVALID(parsed.field) }, { status: 400, headers: NO_STORE });
	try {
		const scope = await codeSecurityScope(request);
		const history = await listCodeScans(scope.databaseConfigId, parsed.filters);
		if (parsed.filters.scanId && !history.scan) return Response.json({ err: m.CODE_SCAN_NOT_FOUND }, { status: 404, headers: NO_STORE });
		return Response.json({ data: { ...history, canManage: scope.canManage } }, { headers: NO_STORE });
	} catch (err) {
		return codeSecurityErrorResponse(err, m.CODE_SECURITY_LOAD_FAILED);
	}
}

// DELETE /api/code-security/history?app&targetType&targetName
//   removes one target of the caller's current environment: all its scans,
//   findings and components (ai_security.manage). All three are required, so
//   it can never match more than one target. Audited with the count.
async function DELETEHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = parseScanFilters(new URL(request.url).searchParams);
	if (!parsed.ok) return Response.json({ err: m.CODE_SECURITY_FILTER_INVALID(parsed.field) }, { status: 400, headers: NO_STORE });
	const { app, targetType, targetName } = parsed.filters;
	if (!app || !targetType || !targetName || parsed.filters.scanId) return Response.json({ err: m.CODE_TARGET_REMOVE_INVALID }, { status: 400, headers: NO_STORE });
	try {
		const scope = await codeSecurityScope(request);
		const removed = await removeCodeTarget(scope.databaseConfigId, { app, targetType, targetName });
		if (!removed) return Response.json({ err: m.CODE_TARGET_NOT_FOUND }, { status: 404, headers: NO_STORE });
		await recordAuditEvent({
			action: "code_security.target.remove",
			targetType: "code-scan-target",
			targetId: `${app}/${targetType}/${targetName}`.slice(0, 400),
			metadata: { tenantId: scope.databaseConfigId, projectId: scope.projectId, app, targetType, targetName, removedScans: removed, userId: scope.userId },
		}).catch(() => undefined);
		return Response.json({ data: { removedScans: removed } }, { headers: NO_STORE });
	} catch (err) {
		return codeSecurityErrorResponse(err, m.CODE_TARGET_REMOVE_FAILED);
	}
}

export const GET = withAccessLog("code_security.scans.read", withRouteAccess("ai_security.read", GETHandler, { requireDbConfig: true }));
export const DELETE = withLicensedChange(withRouteAccess("ai_security.manage", DELETEHandler, { requireDbConfig: true }));
