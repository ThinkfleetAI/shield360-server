import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { NO_STORE, routeContext } from "@/lib/platform/data-gateway/route-context";
import { datasetError } from "@/lib/platform/datasets/route";
import { createDataset, listDatasets, namesOf, possibleOwners } from "@/lib/platform/datasets/store";
import { filterDatasets, parseDatasetFilters, summariseDatasets } from "@/lib/platform/datasets/types";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: dataset registry.
//
// GET  /api/data-gateway/datasets?status=&purpose=&system=&owner=&incomplete=1&q=&options=1
//      The current environment's datasets, the summary, and whether the caller
//      may change them. With options=1 and the manage permission, the members
//      who may own a dataset and the AI systems and dictionary tables it may
//      link to.
// POST /api/data-gateway/datasets { name, purpose, … }
//      Registers a dataset, proposed by the caller. Needs the permission to
//      manage the data dictionary; audited with the dataset's id and purpose,
//      never its free text.
//
// The environment is the caller's own, resolved from their session or key,
// never a parameter or body field.

async function GETHandler(request: Request) {
	const params = new URL(request.url).searchParams;
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	const all = await listDatasets(ctx.tenantId);
	const datasets = filterDatasets(all, parseDatasetFilters(params));
	let options = null;
	if (params.get("options") === "1" && ctx.canManage) {
		const { datasetOptions } = await import("@/lib/platform/datasets/route");
		options = { ...(await datasetOptions(ctx.tenantId)), members: await possibleOwners(ctx.tenantId) };
	}
	const people = await namesOf(ctx.tenantId, datasets);
	return Response.json({ data: { datasets, summary: summariseDatasets(all), people, canManage: ctx.canManage, canExport: ctx.canExport, options } }, { headers: NO_STORE });
}

async function POSTHandler(request: Request) {
	const parsed = await parseJsonBody(request, getMessage().MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const dataset = await createDataset(ctx.tenantId, ctx.userId, parsed.data);
		await recordAuditEvent({
			action: "dataset.create",
			category: "change",
			targetType: "dataset",
			targetId: dataset.id,
			metadata: { tenantId: ctx.tenantId, datasetId: dataset.id, purpose: dataset.purpose, status: dataset.status, systems: dataset.systems.length },
		});
		return Response.json({ data: dataset }, { status: 201, headers: NO_STORE });
	} catch (err) {
		return datasetError(err);
	}
}

export const GET = withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true });
export const POST = withRouteAccess("data_gateway.manage", POSTHandler, { requireDbConfig: true });
