import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { PolicyError, policyScope } from "@/lib/platform/sequence-policies/scope";
import { listCustomRules } from "@/lib/security/rasp/custom-rules-store";
import { importQuietly } from "@/lib/security/rules/import";
import { SECURITY_RULES_PATH } from "@/lib/security/rules/view";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: runtime protection (RASP) — the environment's custom rules
// (sdk/rasp/README.md "Custom rules"). Since the security rules engine they
// are rules of the environment's rule set (Security → Application security →
// Rules), and that is their only writer.
//
// GET /api/app-security/rasp/rules — kept for compatibility: the rules, in
//   order, in the old shape, with `managedBy: "rules_engine"` and where to
//   change them. Reading moves the old rules into the rule set first.
// PUT — 409 `managed_by_rules_engine`: change them on the Rules page
//   (PUT /api/security/rules).

const NO_STORE = { "Cache-Control": "private, no-store" };

async function GETHandler(request: Request) {
	const m = getMessage();
	try {
		const scope = await policyScope(request);
		await importQuietly(scope.databaseConfigId, scope.userId || null);
		const stored = await listCustomRules(scope.databaseConfigId);
		return Response.json({ data: { ...stored, canManage: false, managedBy: "rules_engine", rulesPath: SECURITY_RULES_PATH } }, { headers: NO_STORE });
	} catch (err) {
		if (err instanceof PolicyError) return Response.json({ err: err.message }, { status: err.status, headers: NO_STORE });
		consoleLog(`RASP custom rules request failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.RASP_RULES_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
}

async function PUTHandler(_request: Request) {
	return Response.json({ err: getMessage().SR_MANAGED_BY_ENGINE, code: "managed_by_rules_engine", rulesPath: SECURITY_RULES_PATH }, { status: 409, headers: NO_STORE });
}

export const GET = withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true });
export const PUT = withRouteAccess("policies.manage", PUTHandler, { requireDbConfig: true });
