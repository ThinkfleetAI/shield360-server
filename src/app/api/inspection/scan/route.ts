import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorRequestContext } from "@/lib/platform/collector/read-context";
import { DEFAULT_INSPECTION_TYPE, runInspection } from "@/lib/platform/connectors/inspection/run";
import { savedInspectionSettings } from "@/lib/platform/connectors/inspection/connectors";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// POST /api/inspection/scan
//
// Inspects the content this deployment already holds for sensitive data, using
// a registered inspection connector. Defaults to the built-in detector, which
// runs in this process; a vendor connector may send content off the premises
// and the result says which happened.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });

	const body = (context.body || {}) as { connectorType?: unknown; limit?: unknown };
	const connectorType =
		typeof body.connectorType === "string" && body.connectorType.trim()
			? body.connectorType.trim()
			: undefined;
	const limit = Number(body.limit);

	try {
		const result = await runInspection({
			tenantId: context.tenantId!,
			window,
			connectorType,
			// The settings saved on the Connectors page, when there are any.
			settings: await savedInspectionSettings(context.tenantId!, connectorType || DEFAULT_INSPECTION_TYPE),
			...(Number.isFinite(limit) && limit > 0 ? { limit: Math.min(limit, 20000) } : {}),
		});
		return Response.json({ data: [result] });
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		consoleLog(`Inspection failed: ${message}`);
		return Response.json({ err: message || getMessage().OPERATION_FAILED }, { status: 500 });
	}
}

export const POST = withAudit(
	withCurrentOrganisationPermission("inspection.run", POSTHandler)
);
