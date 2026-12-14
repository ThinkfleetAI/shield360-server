import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { parseBackfillInput } from "@/lib/platform/siem/config";
import { fail, json, readBody, serverError, siemContextOr403 } from "@/lib/platform/siem/http";
import { backfillDestination, findDestination } from "@/lib/platform/siem/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// POST /api/integrations/siem/:id/backfill { from } — send everything again
// from a date: every stream restarts there on the next run. Events already
// delivered are sent again with the same ids.

type Context = { params: { id: string } };

async function POSTHandler(request: Request, { params }: Context) {
	const [denied, ctx] = await siemContextOr403(request);
	if (denied || !ctx) return denied!;
	const [invalid, body] = await readBody(request);
	if (invalid) return invalid;
	const [err, from] = parseBackfillInput(body);
	if (err || !from) return fail(err || getMessage().SIEM_ERROR_BACKFILL_DATE, 400);
	if (!(await findDestination(ctx, params?.id))) return fail(getMessage().SIEM_ERROR_NOT_FOUND, 404);
	try {
		const updated = await backfillDestination(ctx, params.id, from);
		return updated ? json(updated) : fail(getMessage().SIEM_ERROR_NOT_FOUND, 404);
	} catch (e) {
		return serverError("backfill", e);
	}
}

export const POST = withResolvedParams(withAudit(withRouteAccess("integrations.siem.manage", POSTHandler)));
