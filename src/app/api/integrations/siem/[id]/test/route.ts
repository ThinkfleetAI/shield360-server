import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { sendTestEvent } from "@/lib/platform/siem/exporter";
import { fail, json, siemContextOr403 } from "@/lib/platform/siem/http";
import { findDestination } from "@/lib/platform/siem/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// POST /api/integrations/siem/:id/test — send one labelled test event now.
// Delivery cursors are not touched. The answer says whether the destination
// accepted it, with its error (secrets removed) when it did not.

type Context = { params: { id: string } };

async function POSTHandler(request: Request, { params }: Context) {
	const [denied, ctx] = await siemContextOr403(request);
	if (denied || !ctx) return denied!;
	const row = await findDestination(ctx, params?.id);
	if (!row) return fail(getMessage().SIEM_ERROR_NOT_FOUND, 404);
	const result = await sendTestEvent(row);
	return json(result, result.ok ? 200 : 502);
}

export const POST = withResolvedParams(withAudit(withRouteAccess("integrations.siem.manage", POSTHandler)));
