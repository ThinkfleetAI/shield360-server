import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { getCurrentUser } from "@/lib/session";
import { getCurrentOrganisation } from "@/lib/organisation";
import { parseJsonBody } from "@/utils/request-json";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";

export const dynamic = "force-dynamic";

// SHIELD: AI governance rules — update and delete a single rule.

async function PUTHandler(
	request: Request,
	{ params }: { params: Promise<{ id: string }> }
) {
	const readOnly = await refuseWhenReadOnly(request);
	if (readOnly) return readOnly;

	const user = await getCurrentUser();
	if (!user) return Response.json({ err: "Unauthorized" }, { status: 401 });

	const org = await getCurrentOrganisation();
	if (!org) return Response.json({ err: "No organization" }, { status: 400 });

	const { id } = await params;
	if (!id) return Response.json({ err: "Missing rule ID" }, { status: 400 });

	const parsed = await parseJsonBody<Record<string, unknown>>(request, "Invalid request body.");
	if (!parsed.ok) return parsed.response;

	const { updateGovernanceRule } = await import("@/ee/lib/costs/governance-rules");
	const rule = await updateGovernanceRule(org.id, user.id, id, parsed.data);
	return Response.json({ data: rule });
}

async function DELETEHandler(
	request: Request,
	{ params }: { params: Promise<{ id: string }> }
) {
	const readOnly = await refuseWhenReadOnly(request);
	if (readOnly) return readOnly;

	const user = await getCurrentUser();
	if (!user) return Response.json({ err: "Unauthorized" }, { status: 401 });

	const org = await getCurrentOrganisation();
	if (!org) return Response.json({ err: "No organization" }, { status: 400 });

	const { id } = await params;
	if (!id) return Response.json({ err: "Missing rule ID" }, { status: 400 });

	const { deleteGovernanceRule } = await import("@/ee/lib/costs/governance-rules");
	await deleteGovernanceRule(org.id, user.id, id);
	return Response.json({ data: { success: true } });
}

export const PUT = withRouteAccess("budgets.manage", withAudit(PUTHandler));
export const DELETE = withRouteAccess("budgets.manage", withAudit(DELETEHandler));
