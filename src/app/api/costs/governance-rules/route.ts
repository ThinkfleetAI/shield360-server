import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { getCurrentUser } from "@/lib/session";
import { getCurrentOrganisation } from "@/lib/organisation";
import { parseJsonBody } from "@/utils/request-json";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";

export const dynamic = "force-dynamic";

// SHIELD: AI governance rules — CRUD for cost governance rules.
// Rules control which AI models can be used, by whom, spending limits,
// kill switches and usage quotas.

async function GETHandler(request: Request) {
	const user = await getCurrentUser();
	if (!user) return Response.json({ err: "Unauthorized" }, { status: 401 });

	const org = await getCurrentOrganisation();
	if (!org) return Response.json({ err: "No organization" }, { status: 400 });

	const { hasPermission } = await import("@/lib/rbac/permissions");
	const canManage = await hasPermission("budgets.manage", request).catch(() => false);

	const { listGovernanceRules } = await import("@/ee/lib/costs/governance-rules");
	const data = await listGovernanceRules(org.id, user.id, canManage);
	return Response.json({ data });
}

async function POSTHandler(request: Request) {
	const readOnly = await refuseWhenReadOnly(request);
	if (readOnly) return readOnly;

	const user = await getCurrentUser();
	if (!user) return Response.json({ err: "Unauthorized" }, { status: 401 });

	const org = await getCurrentOrganisation();
	if (!org) return Response.json({ err: "No organization" }, { status: 400 });

	const parsed = await parseJsonBody<Record<string, unknown>>(request, "Invalid request body.");
	if (!parsed.ok) return parsed.response;

	const { createGovernanceRule } = await import("@/ee/lib/costs/governance-rules");
	const rule = await createGovernanceRule(org.id, user.id, parsed.data);
	return Response.json({ data: rule }, { status: 201 });
}

export const GET = withRouteAccess("budgets.read", GETHandler);
export const POST = withRouteAccess("budgets.manage", withAudit(POSTHandler));
