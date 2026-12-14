import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { organisationIdOfConfig } from "@/lib/platform/collector/enforcement-store";
import { NO_STORE, routeContext } from "@/lib/platform/data-gateway/route-context";
import { readCatalog, saveClassification } from "@/lib/platform/data-lineage/catalog";
import { parseClassificationUpdate } from "@/lib/platform/data-lineage/catalog-model";
import { parseLineageWindow } from "@/lib/platform/data-lineage/types";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: data classification catalog.
//
// GET /api/data-gateway/classifications?period=30d
//     Every data class and sensitive-data kind with its owner, sensitivity,
//     handling under this environment's enforcement policy, data gateway
//     defaults and where it was seen in the window (lineage).
// PUT /api/data-gateway/classifications { key, owner?, sensitivity?, description? }
//     Sets the organisation's entry for one classification. Needs the
//     permission to manage the data dictionary, organisation-wide; audited
//     with the key and the names of the fields changed.
//
// The organisation is the one the caller's environment belongs to, never a
// body field. Handling is read from the enforcement policy, not set here.

async function GETHandler(request: Request) {
	const window = parseLineageWindow(new URL(request.url).searchParams);
	if (!window.ok) return Response.json({ err: getMessage().DATA_LINEAGE_INVALID_WINDOW }, { status: 400 });
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	return Response.json({ data: await readCatalog(ctx.tenantId, window.window, ctx.canManage) }, { headers: NO_STORE });
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const update = parseClassificationUpdate(parsed.data);
	if (!update.ok) return Response.json({ err: m.DATA_CATALOG_INVALID(update.field) }, { status: 400 });
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	const organisationId = await organisationIdOfConfig(ctx.tenantId);
	if (!organisationId) return Response.json({ err: m.DATA_CATALOG_NO_ORGANISATION }, { status: 409 });
	const { changed } = await saveClassification(organisationId, ctx.userId, update.value);
	if (changed.length) {
		await recordAuditEvent({
			action: "data_classification.update",
			category: "change",
			targetType: "data_classification",
			targetId: update.value.key,
			metadata: { tenantId: ctx.tenantId, key: update.value.key, changed: changed.join(","), sensitivity: update.value.sensitivity ?? "" },
		});
	}
	return Response.json({ data: { key: update.value.key, changed } }, { headers: NO_STORE });
}

export const GET = withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true });
export const PUT = withRouteAccess("data_gateway.manage", PUTHandler, { requireDbConfig: true, organisationWide: true });
