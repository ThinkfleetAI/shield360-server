import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { parsePatchInput, toView } from "@/lib/platform/siem/config";
import { fail, json, readBody, serverError, siemContextOr403 } from "@/lib/platform/siem/http";
import { siemFetchNetworkOptions } from "@/lib/platform/siem/network";
import { deleteDestination, findDestination, storedConfig, updateDestination } from "@/lib/platform/siem/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// GET    /api/integrations/siem/:id — one destination and its health.
// PATCH  /api/integrations/siem/:id — rename, change categories or settings,
//        pause or resume. Blank secrets keep what was stored, unless where
//        the data goes changed: then they must be entered again.
// DELETE /api/integrations/siem/:id — stop sending and remove it.
// Changes are recorded in the audit log.

type Context = { params: { id: string } };

async function GETHandler(request: Request, { params }: Context) {
	const [denied, ctx] = await siemContextOr403(request);
	if (denied || !ctx) return denied!;
	const row = await findDestination(ctx, params?.id);
	if (!row) return fail(getMessage().SIEM_ERROR_NOT_FOUND, 404);
	return json(toView(row));
}

async function PATCHHandler(request: Request, { params }: Context) {
	const [denied, ctx] = await siemContextOr403(request);
	if (denied || !ctx) return denied!;
	const [invalid, body] = await readBody(request);
	if (invalid) return invalid;
	const row = await findDestination(ctx, params?.id);
	if (!row) return fail(getMessage().SIEM_ERROR_NOT_FOUND, 404);
	const [err, patch] = parsePatchInput(body, storedConfig(row), { allowHttp: siemFetchNetworkOptions().allowHttp });
	if (err || !patch) return fail(err || getMessage().SIEM_ERROR_INVALID_BODY, 400);
	try {
		const updated = await updateDestination(ctx, row.id, patch);
		return updated ? json(updated) : fail(getMessage().SIEM_ERROR_NOT_FOUND, 404);
	} catch (e) {
		return serverError("update", e);
	}
}

async function DELETEHandler(request: Request, { params }: Context) {
	const [denied, ctx] = await siemContextOr403(request);
	if (denied || !ctx) return denied!;
	try {
		return (await deleteDestination(ctx, params?.id)) ? json({ id: params.id }) : fail(getMessage().SIEM_ERROR_NOT_FOUND, 404);
	} catch (e) {
		return serverError("delete", e);
	}
}

export const GET = withResolvedParams(withRouteAccess("integrations.siem.read", GETHandler));
export const PATCH = withResolvedParams(withAudit(withRouteAccess("integrations.siem.manage", PATCHHandler)));
export const DELETE = withResolvedParams(withAudit(withRouteAccess("integrations.siem.manage", DELETEHandler)));
