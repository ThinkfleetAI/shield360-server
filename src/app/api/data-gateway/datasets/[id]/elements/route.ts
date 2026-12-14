import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { NO_STORE, routeContext } from "@/lib/platform/data-gateway/route-context";
import { datasetError } from "@/lib/platform/datasets/route";
import { inventoryVendors, listElements, replaceElements } from "@/lib/platform/datasets/naic-store";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: NAIC Exhibit D — one dataset's data element tags.
//
// GET /api/data-gateway/datasets/:id/elements
//     The tags, the AI systems the dataset feeds (what a tag may name) and,
//     for a caller who may change them, the AI inventory's vendors.
// PUT /api/data-gateway/datasets/:id/elements { elements: [...] }
//     Replaces the tags. Needs the permission to manage the data dictionary;
//     audited with the dataset's id, the number of tags and the element types,
//     never the free text.
//
// The environment is the caller's own; a dataset of another environment
// answers 404.

type Ctx = { params: { id: string } | Promise<{ id: string }> };
const idOf = async (context: Ctx) => (await context.params).id;

async function GETHandler(request: Request, context: Ctx) {
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const { dataset, elements } = await listElements(ctx.tenantId, await idOf(context));
		const vendors = ctx.canManage ? await inventoryVendors(ctx.tenantId) : [];
		return Response.json({ data: { elements, systems: dataset.systems, vendors, canManage: ctx.canManage && dataset.status !== "retired" } }, { headers: NO_STORE });
	} catch (err) {
		return datasetError(err);
	}
}

async function PUTHandler(request: Request, context: Ctx) {
	const parsed = await parseJsonBody(request, getMessage().MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const { dataset, elements, count } = await replaceElements(ctx.tenantId, await idOf(context), ctx.userId, parsed.data);
		await recordAuditEvent({
			action: "dataset.elements.update",
			category: "change",
			targetType: "dataset",
			targetId: dataset.id,
			metadata: { tenantId: ctx.tenantId, datasetId: dataset.id, elements: count, types: Array.from(new Set(elements.map((e) => e.element))).sort().join(",") },
		});
		return Response.json({ data: { elements } }, { headers: NO_STORE });
	} catch (err) {
		return datasetError(err);
	}
}

export const GET = withResolvedParams(withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true }));
export const PUT = withResolvedParams(withAudit(withRouteAccess("data_gateway.manage", PUTHandler, { requireDbConfig: true })));
