import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { licenseRequired } from "@/lib/licensing/required";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { PolicyError, policyScope } from "@/lib/platform/sequence-policies/scope";
import { pingClamd } from "@/lib/security/uploads/clamd";
import { requestConnectionTest } from "@/lib/security/uploads/store";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: uploads — "Test connection" for the deep scan engines.
//
// POST /api/app-security/uploads/test { address? } — asks every app to test
//   its engines once (a new testId in the signed config); their answers arrive
//   as scanner status. On self-hosted Shield360 (SHIELD360_DEPLOYMENT=
//   self-hosted, licensing/required.ts) the platform also pings the given
//   clamd address itself. The hosted edition never connects to it.
//   Needs policies.manage; audited.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const address = (parsed.data as Record<string, unknown>).address;
	if (address !== undefined && address !== null && typeof address !== "string") return Response.json({ err: m.UPLOADS_ERROR("clamav"), code: "clamav" }, { status: 400, headers: NO_STORE });
	let scope;
	try {
		scope = await policyScope(request);
	} catch (err) {
		if (err instanceof PolicyError) return Response.json({ err: err.message }, { status: err.status, headers: NO_STORE });
		return Response.json({ err: m.UPLOADS_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
	if (!scope.canManage) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 403, headers: NO_STORE });
	try {
		const testId = await requestConnectionTest(scope.databaseConfigId, scope.userId || null);
		const direct = licenseRequired() && typeof address === "string" && address ? await pingClamd(address) : null;
		await recordAuditEvent({
			action: "uploads.scanner.test",
			category: "change",
			targetType: "environment",
			targetId: scope.databaseConfigId,
			metadata: { tenantId: scope.databaseConfigId, direct: direct ? (direct.ok ? "ok" : direct.reason) : "not_run" },
		});
		return Response.json(
			{ data: { testId, message: m.UPLOADS_TEST_SENT, direct: direct ? { ok: direct.ok, message: direct.ok ? m.UPLOADS_TEST_DIRECT_OK : m.UPLOADS_TEST_DIRECT_FAILED(direct.reason) } : null, saas: !licenseRequired() } },
			{ headers: NO_STORE }
		);
	} catch (err) {
		consoleLog(`Upload scanner test failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.UPLOADS_SAVE_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const POST = withRouteAccess("policies.manage", POSTHandler, { requireDbConfig: true });
