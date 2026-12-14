import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { updateBoardVariables } from "@/lib/platform/manage-dashboard/board";
import { parseVariables, type VariableError } from "@/lib/platform/manage-dashboard/variables";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: dashboard variables — replace a board's variable definitions.
// PUT /api/manage-dashboard/board/:id/variables  { variables: DashboardVariable[] }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function errorText(error: VariableError): string {
	const m = getMessage();
	const at = error.index === undefined ? "" : m.DASHBOARD_VARIABLE_AT(error.index + 1);
	return `${at}${m.DASHBOARD_VARIABLE_ERRORS[error.code]}${error.detail ? ` ${error.detail}` : ""}`;
}

async function PUTHandler(request: Request, context: { params: { id: string } | Promise<{ id: string }> }) {
	const m = getMessage();
	const { id } = await context.params;
	if (!UUID.test(id || "")) return Response.json({ err: m.BOARD_DATA_NOT_FOUND }, { status: 400 });
	let body: { variables?: unknown };
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: m.MANAGE_MODELS_INVALID_JSON }, { status: 400 });
	}
	const parsed = parseVariables(body?.variables);
	if ("error" in parsed) return Response.json({ err: errorText(parsed.error) }, { status: 400 });
	const res = await updateBoardVariables(id, parsed.variables);
	return Response.json(res, { status: res.err ? 500 : 200 });
}

// SHIELD: audited; refused while a self-hosted licence is read-only (withAudit).
export const PUT = withResolvedParams(withAudit(withRouteAccess("dashboard.update", PUTHandler)));
