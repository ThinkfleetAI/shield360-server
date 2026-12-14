import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { budgetError } from "@/lib/budgets/route";
import { budgetCaller } from "@/lib/budgets/scope";
import { periodAt } from "@/lib/budgets/period";
import { organisationTimeZone } from "@/lib/budgets/service";
import { isAckItemKey, markExpected, unmarkExpected } from "@/lib/platform/command-center/acknowledgements";
import { forget } from "@/lib/platform/command-center/cache";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: business command centers — a spend spike marked as expected.
//
// POST   /api/finance/command-center/expected { key } — stop raising the
//        spike this month ("model:gpt-4o", "app:checkout").
// DELETE /api/finance/command-center/expected { key } — raise it again.
//
// Held to the caller's organisation, project and database config, and to the
// current month in the organisation's zone; none of them is read from the
// body. The audit record carries the dimension and the month, never the name
// (a person's name, for a person's spike).

async function change(request: Request, action: "mark" | "unmark") {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody<{ key?: unknown }>(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const key = parsed.data?.key;
	if (!isAckItemKey(key)) return Response.json({ err: m.COMMAND_CENTER_INVALID_KEY }, { status: 400 });
	try {
		const principal = await currentPrincipal(request);
		if (principal?.auditor) return Response.json({ err: m.COMMAND_CENTER_READ_ONLY }, { status: 403 });
		const caller = await budgetCaller(request);
		const period = periodAt("monthly", new Date(), await organisationTimeZone(caller.organisationId)).key;
		const scope = { organisationId: caller.organisationId, projectId: caller.projectId, databaseConfigId: caller.databaseConfigId, userId: caller.userId };
		const result = action === "mark" ? await markExpected(scope, "spend_spike", key, period) : await unmarkExpected(scope, "spend_spike", key, period);
		await recordAuditEvent({
			action: action === "mark" ? "finance.spike.expected" : "finance.spike.unexpected",
			category: "change",
			targetType: "spend_spike",
			metadata: { tenantId: caller.databaseConfigId, dimension: key.slice(0, key.indexOf(":")), period },
		});
		forget(`finance:${caller.databaseConfigId}:`);
		return Response.json({ data: { key, period, ...result } });
	} catch (err) {
		return budgetError(err);
	}
}

export const POST = withRouteAccess("costs.manage", (request: Request) => change(request, "mark"), { requireDbConfig: true });
export const DELETE = withRouteAccess("costs.manage", (request: Request) => change(request, "unmark"), { requireDbConfig: true });
