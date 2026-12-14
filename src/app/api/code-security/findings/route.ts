import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAccessLog } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { codeFindingExists, listCodeFindings, parseCodeStatusInput, parseFindingFilters, saveCodeFindingStatus } from "@/lib/security/code/read";
import { codeSecurityErrorResponse, codeSecurityScope, NO_STORE } from "@/lib/security/code/scope";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: code security — Security → Code.
//
// GET /api/code-security/findings?app&targetType&kind&severity&status&ai&fix&scan
//   the findings of each target's latest scan, worst first up to the limit,
//   each with the status the team set and its exposure-weighted priority
//   (lib/security/code/exposure.ts). A secret is its rule, file and line,
//   never a value. Recorded as data access.
// PUT /api/code-security/findings { fingerprint, status, note? }
//   sets a finding's status (open, fixed, accepted_risk). Needs
//   ai_security.manage; the fingerprint must be in a stored scan of this
//   environment; audited with the status before and after.
//
// The environment is always the caller's current one (codeSecurityScope);
// nothing in the request names one.

async function GETHandler(request: Request) {
	const m = getMessage();
	const parsed = parseFindingFilters(new URL(request.url).searchParams);
	if (!parsed.ok) return Response.json({ err: m.CODE_SECURITY_FILTER_INVALID(parsed.field) }, { status: 400, headers: NO_STORE });
	try {
		const scope = await codeSecurityScope(request);
		const list = await listCodeFindings(scope.databaseConfigId, parsed.filters);
		return Response.json({ data: { ...list, canManage: scope.canManage } }, { headers: NO_STORE });
	} catch (err) {
		return codeSecurityErrorResponse(err, m.CODE_SECURITY_LOAD_FAILED);
	}
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const body = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!body.ok) return body.response;
	const input = parseCodeStatusInput(body.data);
	if (!input.ok) {
		const error = input.reason === "status" ? m.CODE_FINDING_STATUS_INVALID : input.reason === "note" ? m.CODE_FINDING_NOTE_INVALID : m.CODE_FINDING_FINGERPRINT_INVALID;
		return Response.json({ err: error }, { status: 400, headers: NO_STORE });
	}
	try {
		const scope = await codeSecurityScope(request);
		if (!scope.canManage) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 403, headers: NO_STORE });
		if (!(await codeFindingExists(scope.databaseConfigId, input.fingerprint))) {
			return Response.json({ err: m.CODE_FINDING_NOT_FOUND }, { status: 404, headers: NO_STORE });
		}
		const { before, after } = await saveCodeFindingStatus(scope.databaseConfigId, input, scope.userId);
		await recordAuditEvent({
			action: "code_security.finding.status",
			category: "change",
			targetType: "code_finding",
			targetId: input.fingerprint,
			metadata: { tenantId: scope.databaseConfigId, before, after },
		});
		return Response.json({ data: { fingerprint: input.fingerprint, ...after } }, { headers: NO_STORE });
	} catch (err) {
		return codeSecurityErrorResponse(err, m.CODE_FINDING_SAVE_FAILED);
	}
}

export const GET = withAccessLog("code_security.findings.read", withRouteAccess("ai_security.read", GETHandler, { requireDbConfig: true }));
export const PUT = withLicensedChange(withRouteAccess("ai_security.manage", PUTHandler, { requireDbConfig: true }));
