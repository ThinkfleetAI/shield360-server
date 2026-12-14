import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { maskAddress } from "@/lib/platform/analyst/case-investigation/attack-story/assemble";
import { requestAttackStory } from "@/lib/platform/analyst/case-investigation/attack-story/queue";
import { openCaseForEdgeClient } from "@/lib/platform/cases/records";
import { auditCase } from "@/lib/platform/cases/routes";
import { canSeeClientIps } from "@/lib/platform/edge/block-address";
import { isAddressOrCidr } from "@/lib/platform/edge/waf-settings";
import { invalid, malformed, NO_STORE, readJson, responseCaller } from "@/lib/platform/response-rules/http";
import { canonical } from "@/lib/platform/response-rules/shared";
import { invalidateSecurityCommand } from "@/lib/platform/security-command/read";
import { parseSccCase } from "@/lib/platform/security-command/shared";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: Security command center — POST /api/security/command-center/cases
//   { client, story?: boolean, windowHours?: 1 | 2 | 6 | 12 }
// Opens a case about one Edge client (or returns the one still open for it),
// with the client as its sealed subject, so the AI attack story follows that
// client. With story: true, the attack story is built at once (on demand,
// subject to the analyst being on, a model and the allowance). The case's
// title names the client's network, never its address. Needs cases.manage in
// the caller's own environment; someone who may not see full addresses may
// open a case only about a network.

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await readJson(request);
	if (!parsed.ok) return malformed();
	const input = parseSccCase(parsed.body);
	if ("field" in input) return invalid(input.field);
	if (!isAddressOrCidr(input.client)) return invalid("client");
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	if (!input.client.includes("/") && !(await canSeeClientIps(request))) return Response.json({ err: m.SCC_ACT_ADDRESS_HIDDEN }, { status: 403, headers: NO_STORE });
	try {
		const client = canonical(input.client);
		const network = maskAddress(client);
		const now = new Date();
		const opened = await openCaseForEdgeClient(caller.env.databaseConfigId, { client, title: m.SCC_CASE_TITLE(network), severity: "high", facts: { category: "edge_client", rule: "command_center" }, occurredAt: now }, caller.userId, now);
		if (!opened) return Response.json({ err: m.SCC_ACT_FAILED }, { status: 500, headers: NO_STORE });
		if (!opened.existing) await auditCase("cases.create", "security_case", opened.id, { tenantId: caller.env.databaseConfigId, source: "command_center", network, severity: "high" });
		let storyError: string | null = null;
		if (input.story) {
			const refusal = await requestAttackStory(caller.env.databaseConfigId, opened.id, caller.userId, input.windowHours);
			if (refusal) storyError = refusal.err;
			else await auditCase("cases.ai_attack_story", "security_case", opened.id, { tenantId: caller.env.databaseConfigId, windowHours: input.windowHours, source: "command_center" });
		}
		invalidateSecurityCommand(caller.env.databaseConfigId);
		return Response.json({ data: { caseId: opened.id, existing: opened.existing, story: input.story && !storyError, storyError } }, { status: opened.existing ? 200 : 201, headers: NO_STORE });
	} catch (err) {
		consoleLog(`Security command center case failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.SCC_ACT_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const POST = withAudit(withRouteAccess("cases.manage", POSTHandler, { requireDbConfig: true }));
