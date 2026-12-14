import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { blockCaller, fail, json, mayActOnBlock, routeParams } from "@/lib/platform/blocking/http";
import { isValidId } from "@/lib/platform/blocking/model";
import { getBlock, undoBlock } from "@/lib/platform/blocking/service";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/blocks/<id>/undo — one-click undo on every layer. Needs
// the block permission everywhere the block reached. Undoing again retries
// the targets whose removal failed.

async function POSTHandler(request: Request, context: unknown) {
	const m = getMessage();
	const caller = await blockCaller(request);
	if (caller instanceof Response) return caller;
	const { id } = await routeParams(context);
	if (!isValidId(id)) return fail(m.BLOCK_INVALID_ID, 400);
	const row = await getBlock(caller.organisationId, id);
	if (!row) return fail(m.BLOCK_NOT_FOUND, 404);
	if (!(await mayActOnBlock(caller, row))) return fail(m.BLOCK_SCOPE_REFUSED.forbidden, 403);
	const block = await undoBlock(row, caller.userId);
	await recordAuditEvent({ action: "block.undo", targetType: "block", targetId: row.id, metadata: { actorKind: row.actorKind, actor: row.actorValue, removed: block.summary.removed, failed: block.summary.failed } }).catch(() => undefined);
	return json({ block });
}

export const POST = withAudit(withRouteAccess("collector.manage", POSTHandler));
