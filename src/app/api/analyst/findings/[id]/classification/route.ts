import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { decideClassification } from "@/lib/platform/analyst/classify/decide";
import { parseClassificationDecision } from "@/lib/platform/analyst/classify/overrides";
import { withAnalystScope } from "@/lib/platform/analyst/scope";
import { isAnalystId } from "@/lib/platform/analyst/types";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// POST /api/analyst/findings/<id>/classification — { decision: "approve" |
// "reject" | "built_in", vendor?, category? }: a reviewer's decision on an
// unknown-AI classification. Approving adds the name to this environment's AI
// catalogue (what shadow AI and the AI inventory read) and resolves the
// finding; SHIELD: built_in records an application with AI built in (in the
// inventory as such, never shadow AI on presence; apps only) and resolves it;
// rejecting remembers it so it is not suggested again and dismisses the
// finding. Needs analyst.manage and, because it changes what the inventory
// reports, inventory.manage. Shared front-end infrastructure is never
// approved. Audited.

type Context = { params?: { id?: string } | Promise<{ id?: string }> };

async function POSTHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = (await context?.params)?.id;
	if (!isAnalystId(id)) return Response.json({ err: m.ANALYST_INVALID_ID }, { status: 400 });
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [err, input] = parseClassificationDecision(parsed.data);
	if (err || !input) return Response.json({ err }, { status: 400 });
	return withAnalystScope(request, async (scope) => {
		const decided = await decideClassification(scope, id, input);
		await recordAuditEvent({
			action:
				input.decision === "approve" ? "analyst.classification.approve" : input.decision === "built_in" ? "analyst.classification.built_in" : "analyst.classification.reject",
			category: "change",
			targetType: "analyst_catalog_entry",
			targetId: decided.entry.id,
			metadata: {
				tenantId: scope.databaseConfigId,
				findingId: id,
				kind: decided.entry.kind,
				name: decided.entry.name,
				vendor: decided.entry.vendor,
				category: decided.entry.category,
			},
		});
		return decided.view;
	});
}

// analyst.manage here; inventory.manage is checked in the handler, for the reason above.
export const POST = withResolvedParams(withLicensedChange(withRouteAccess("analyst.manage", POSTHandler, { requireDbConfig: true })));
