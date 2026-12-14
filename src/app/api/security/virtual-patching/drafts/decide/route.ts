import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { checkChange } from "@/lib/platform/change-control/settings";
import { PolicyError, policyScope } from "@/lib/platform/sequence-policies/scope";
import { decideDraft } from "@/lib/security/patch-feed/draft-store";
import { parseDecisionRequest } from "@/lib/security/patch-feed/org-draft";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: virtual patching — POST /api/security/virtual-patching/drafts/decide
//   { id, decision: "approve" | "reject", changeComment? }
//
// Approves a pending draft whose tests passed as the current environment's
// own patch (never the global signed feed, never another environment), or
// rejects it (lib/security/patch-feed/draft-store.ts). policies.manage as
// Protect; an Edge pack also needs Edge management, as Protect at Edge does;
// approving is a change, so the freeze and comment rules apply. Nothing is
// switched on: Protect does that, monitor first. Malformed JSON and bad
// fields are 400; a draft of another environment is 404.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function POSTHandler(request: Request) {
	const m = getMessage();
	const closed = await refuseWhenReadOnly(request);
	if (closed) return closed;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const input = parseDecisionRequest(parsed.data);
	if (!input.ok) return Response.json({ err: m.KCVE_DRAFT_INPUT_ERRORS[input.error], field: input.error }, { status: 400, headers: NO_STORE });

	let scope;
	try {
		scope = await policyScope(request);
	} catch (err) {
		if (err instanceof PolicyError) return Response.json({ err: err.message }, { status: err.status, headers: NO_STORE });
		throw err;
	}
	if (!scope.canManage) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 403, headers: NO_STORE });
	if (input.input.decision === "approve") {
		const [stopped] = await checkChange(scope.organisationId, scope.userId, input.input.comment);
		if (stopped) return stopped;
	}
	try {
		const outcome = await decideDraft(
			{ organisationId: scope.organisationId, databaseConfigId: scope.databaseConfigId, projectId: scope.projectId, userId: scope.userId || null },
			input.input.id,
			input.input.decision,
			{ allowEdge: scope.canManageEdge }
		);
		switch (outcome.kind) {
			case "not_found":
				return Response.json({ err: m.KCVE_DRAFT_NOT_FOUND }, { status: 404, headers: NO_STORE });
			case "edge_forbidden":
				return Response.json({ err: m.KCVE_DRAFT_REFUSALS.edge_forbidden, code: outcome.kind }, { status: 403, headers: NO_STORE });
			case "done":
				return Response.json({ data: outcome.draft }, { headers: NO_STORE });
			default:
				return Response.json({ err: m.KCVE_DRAFT_REFUSALS[outcome.kind], code: outcome.kind }, { status: 409, headers: NO_STORE });
		}
	} catch (err) {
		consoleLog(`Known CVEs draft decision failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.KCVE_DRAFT_DECIDE_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const POST = withLicensedChange(withRouteAccess("policies.manage", POSTHandler, { requireDbConfig: true }));
