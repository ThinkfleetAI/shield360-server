import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { blockCaller, fail, json, mayActOnBlock, routeParams } from "@/lib/platform/blocking/http";
import { isValidId } from "@/lib/platform/blocking/model";
import { blockView, getBlock } from "@/lib/platform/blocking/service";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/blocks/<id> — one block with each target's outcome (the
// dialog polls it while targets are pending). Another organization's block is
// not found; a block reaching a project the caller may not block in is refused.

async function GETHandler(request: Request, context: unknown) {
	const m = getMessage();
	const caller = await blockCaller(request);
	if (caller instanceof Response) return caller;
	const { id } = await routeParams(context);
	if (!isValidId(id)) return fail(m.BLOCK_INVALID_ID, 400);
	const row = await getBlock(caller.organisationId, id);
	if (!row) return fail(m.BLOCK_NOT_FOUND, 404);
	if (!(await mayActOnBlock(caller, row))) return fail(m.BLOCK_SCOPE_REFUSED.forbidden, 403);
	return json({ block: await blockView(row) });
}

export const GET = withRouteAccess("collector.read", GETHandler);
