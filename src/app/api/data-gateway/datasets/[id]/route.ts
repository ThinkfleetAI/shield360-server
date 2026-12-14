import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { NO_STORE, routeContext } from "@/lib/platform/data-gateway/route-context";
import { datasetError } from "@/lib/platform/datasets/route";
import { deleteDataset, getDataset, namesOf, stepDataset, updateDataset } from "@/lib/platform/datasets/store";
import { isDatasetAction, nextActions } from "@/lib/platform/datasets/types";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: dataset registry — one dataset.
//
// GET    /api/data-gateway/datasets/:id          the dataset, its steps and the steps open to the caller
// PATCH  /api/data-gateway/datasets/:id { … }    changes its fields; an approved dataset is proposed again
// POST   /api/data-gateway/datasets/:id { action: approve | retire | reopen }
// DELETE /api/data-gateway/datasets/:id          a proposed dataset that was never approved
//
// Changes need the permission to manage the data dictionary; nobody approves
// a dataset they proposed. Every change is audited with the dataset's id, the
// statuses and the names of the fields changed — never their values. An id
// from another environment finds nothing (404).

type Ctx = { params: { id: string } | Promise<{ id: string }> };
const idOf = async (context: Ctx) => (await context.params).id;

async function GETHandler(request: Request, context: Ctx) {
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	const found = await getDataset(ctx.tenantId, await idOf(context));
	if (!found) return Response.json({ err: getMessage().DATASET_NOT_FOUND }, { status: 404 });
	const people = await namesOf(ctx.tenantId, [found.dataset], found.events.map((e) => e.actorUserId));
	return Response.json({ data: { ...found, people, actions: nextActions(found.dataset, ctx.userId, ctx.canManage), canManage: ctx.canManage } }, { headers: NO_STORE });
}

async function PATCHHandler(request: Request, context: Ctx) {
	const parsed = await parseJsonBody(request, getMessage().MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const result = await updateDataset(ctx.tenantId, await idOf(context), ctx.userId, parsed.data);
		if (result.changed.length) {
			await recordAuditEvent({
				action: "dataset.update",
				category: "change",
				targetType: "dataset",
				targetId: result.dataset.id,
				metadata: { tenantId: ctx.tenantId, datasetId: result.dataset.id, changed: result.changed.join(","), status: result.dataset.status, reproposed: result.reproposed },
			});
		}
		return Response.json({ data: result }, { headers: NO_STORE });
	} catch (err) {
		return datasetError(err);
	}
}

async function POSTHandler(request: Request, context: Ctx) {
	const m = getMessage();
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const action = (parsed.data as { action?: unknown } | null)?.action;
	if (!isDatasetAction(action)) return Response.json({ err: m.DATASET_INVALID_ACTION }, { status: 400 });
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const { dataset, from, to } = await stepDataset(ctx.tenantId, await idOf(context), ctx.userId, action);
		await recordAuditEvent({
			action: `dataset.${action}`,
			category: "change",
			targetType: "dataset",
			targetId: dataset.id,
			metadata: { tenantId: ctx.tenantId, datasetId: dataset.id, from, to },
		});
		return Response.json({ data: dataset }, { headers: NO_STORE });
	} catch (err) {
		return datasetError(err);
	}
}

async function DELETEHandler(request: Request, context: Ctx) {
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const dataset = await deleteDataset(ctx.tenantId, await idOf(context));
		await recordAuditEvent({
			action: "dataset.delete",
			category: "change",
			targetType: "dataset",
			targetId: dataset.id,
			metadata: { tenantId: ctx.tenantId, datasetId: dataset.id, purpose: dataset.purpose },
		});
		return Response.json({ data: { id: dataset.id } }, { headers: NO_STORE });
	} catch (err) {
		return datasetError(err);
	}
}

export const GET = withResolvedParams(withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true }));
export const PATCH = withResolvedParams(withRouteAccess("data_gateway.manage", PATCHHandler, { requireDbConfig: true }));
export const POST = withResolvedParams(withRouteAccess("data_gateway.manage", POSTHandler, { requireDbConfig: true }));
export const DELETE = withResolvedParams(withRouteAccess("data_gateway.manage", DELETEHandler, { requireDbConfig: true }));
