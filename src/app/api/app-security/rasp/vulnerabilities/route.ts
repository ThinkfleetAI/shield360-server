import { aliasNames } from "@/lib/security/app-aliases";
import { resolveAppAliases } from "@/lib/security/app-aliases-read";
import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAccessLog } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { PolicyError, policyScope } from "@/lib/platform/sequence-policies/scope";
import {
	listRaspVulnerabilities,
	parseVulnStatusInput,
	parseVulnWindow,
	raspVulnerabilityExists,
	saveRaspVulnStatus,
} from "@/lib/security/rasp/vulnerabilities";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: passive IAST — Detections → Vulnerabilities.
//
// GET /api/app-security/rasp/vulnerabilities?start&end&app — the
//   vulnerabilities apps' RASP reported in the window (default 30 days),
//   folded by fingerprint (first and last seen, count, apps, environments,
//   code location) with the status the team set, newest first. Never a value
//   or a snippet. Recorded as data access.
// PUT /api/app-security/rasp/vulnerabilities { fingerprint, status, note? } —
//   sets a finding's status (open, fixed, accepted_risk). Needs
//   policies.manage; the fingerprint must have been reported in this
//   environment; audited with the status before and after.
//
// The environment is always the caller's current one, checked to belong to
// their organization (policyScope); nothing in the request names one.

const NO_STORE = { "Cache-Control": "private, no-store" };

function scopeError(err: unknown, fallback: string): Response {
	if (err instanceof PolicyError) return Response.json({ err: err.message }, { status: err.status, headers: NO_STORE });
	consoleLog(`RASP vulnerabilities request failed: ${err instanceof Error ? err.name : "error"}`);
	return Response.json({ err: fallback }, { status: 500, headers: NO_STORE });
}

async function GETHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const window = parseVulnWindow(params);
	if (!window) return Response.json({ err: m.RASP_VULN_WINDOW_INVALID }, { status: 400, headers: NO_STORE });
	try {
		const scope = await policyScope(request);
		// SHIELD: app identity — one app's findings under every name it goes by, shared Edge names included.
		const app = params.get("app") || undefined;
		const aliases = app ? await resolveAppAliases(scope.databaseConfigId, app) : null;
		const list = await listRaspVulnerabilities(scope.databaseConfigId, window, aliases ? aliasNames(aliases) : app);
		return Response.json({ data: { ...list, canManage: scope.canManage } }, { headers: NO_STORE });
	} catch (err) {
		return scopeError(err, m.RASP_VULN_LOAD_FAILED);
	}
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const input = parseVulnStatusInput(parsed.data);
	if (!input.ok) {
		const error = input.reason === "status" ? m.RASP_VULN_STATUS_INVALID : input.reason === "note" ? m.RASP_VULN_NOTE_INVALID : m.RASP_VULN_FINGERPRINT_INVALID;
		return Response.json({ err: error }, { status: 400, headers: NO_STORE });
	}
	let scope;
	try {
		scope = await policyScope(request);
	} catch (err) {
		return scopeError(err, m.RASP_VULN_SAVE_FAILED);
	}
	if (!scope.canManage) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 403, headers: NO_STORE });
	try {
		if (!(await raspVulnerabilityExists(scope.databaseConfigId, input.fingerprint))) {
			return Response.json({ err: m.RASP_VULN_NOT_FOUND }, { status: 404, headers: NO_STORE });
		}
		const { before, after } = await saveRaspVulnStatus(scope.databaseConfigId, input, scope.userId || null);
		await recordAuditEvent({
			action: "rasp.vulnerability.status",
			category: "change",
			targetType: "rasp_vulnerability",
			targetId: input.fingerprint,
			metadata: { tenantId: scope.databaseConfigId, before, after },
		});
		return Response.json({ data: { fingerprint: input.fingerprint, ...after } }, { headers: NO_STORE });
	} catch (err) {
		return scopeError(err, m.RASP_VULN_SAVE_FAILED);
	}
}

export const GET = withAccessLog("security.rasp.vulnerabilities.read", withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true }));
export const PUT = withLicensedChange(withRouteAccess("policies.manage", PUTHandler, { requireDbConfig: true }));
