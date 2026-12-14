import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { malformed, NO_STORE, paramOf } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { commitRuleSet, rulesCaller } from "@/lib/security/rules/http";
import { getVersion } from "@/lib/security/rules/store";

export const dynamic = "force-dynamic";

// SHIELD: security rules engine — POST /api/security/rules/versions/<n>/rollback
// { changeComment? }: the rules of version n become a new version, through the
// same guardrails and change control as any save. 404 for a version this
// environment does not have.

async function POSTHandler(request: Request, context: unknown) {
	const raw = await paramOf(context, "version");
	if (!raw || !/^[1-9]\d{0,8}$/.test(raw)) return malformed();
	let body: unknown = {};
	const text = await request.text().catch(() => "");
	if (text.trim()) {
		try {
			body = JSON.parse(text);
		} catch {
			return malformed();
		}
		if (!body || typeof body !== "object" || Array.isArray(body)) return malformed();
	}
	const [denied, caller] = await rulesCaller(request, true);
	if (denied) return denied;
	const closed = await refuseWhenReadOnly(request);
	if (closed) return closed;
	const version = await getVersion(caller.env.databaseConfigId, Number(raw));
	if (!version) return Response.json({ err: getMessage().SR_VERSION_NOT_FOUND }, { status: 404, headers: NO_STORE });
	return commitRuleSet({ caller, next: version.set, body, change: "rolled_back", rolledBackFromVersion: version.version });
}

export const POST = withAudit(withCurrentOrganisationPermission("collector.manage", POSTHandler));
