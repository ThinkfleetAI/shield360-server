import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { blockCaller, fail, json, mayActOnBlock, routeParams } from "@/lib/platform/blocking/http";
import { isValidId } from "@/lib/platform/blocking/model";
import { getBlock, retryTarget } from "@/lib/platform/blocking/service";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/blocks/<id>/targets/<targetId>/retry — enforce one failed
// target again (its layer, its environment). Refused for a block that was
// undone or has expired, and for a target a retry cannot help.

async function POSTHandler(request: Request, context: unknown) {
	const m = getMessage();
	const caller = await blockCaller(request);
	if (caller instanceof Response) return caller;
	const { id, targetId } = await routeParams(context);
	if (!isValidId(id) || !isValidId(targetId)) return fail(m.BLOCK_INVALID_ID, 400);
	const row = await getBlock(caller.organisationId, id);
	if (!row) return fail(m.BLOCK_NOT_FOUND, 404);
	if (!(await mayActOnBlock(caller, row))) return fail(m.BLOCK_SCOPE_REFUSED.forbidden, 403);
	const result = await retryTarget(row, targetId, caller.userId, caller.callerAddress);
	if (result === "not_found") return fail(m.BLOCK_NOT_FOUND, 404);
	if (result === "not_retryable") return fail(m.BLOCK_NOT_RETRYABLE, 409);
	await recordAuditEvent({ action: "block.retry", targetType: "block", targetId: row.id, metadata: { target: targetId } }).catch(() => undefined);
	return json({ block: result });
}

export const POST = withAudit(withRouteAccess("collector.manage", POSTHandler));
