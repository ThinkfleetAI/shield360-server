import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { parseCreateInput } from "@/lib/platform/siem/config";
import { fail, json, readBody, serverError, siemContextOr403 } from "@/lib/platform/siem/http";
import { siemAllowsPrivateNetwork, siemFetchNetworkOptions } from "@/lib/platform/siem/network";
import { createDestination, listDestinations } from "@/lib/platform/siem/store";

export const dynamic = "force-dynamic";

// GET  /api/integrations/siem — the SIEM destinations the caller can see (the
//      organisation's, and the current project's), with health. Secrets are
//      never returned, only which ones are stored.
// POST /api/integrations/siem — add one. Recorded in the audit log.

async function GETHandler(request: Request) {
	const [denied, ctx] = await siemContextOr403(request);
	if (denied || !ctx) return denied!;
	try {
		const { hasPermission } = await import("@/lib/rbac/permissions");
		return json({
			destinations: await listDestinations(ctx),
			canManage: await hasPermission("integrations.siem.manage", request),
			hasProject: !!ctx.projectId,
			s3SourceRoleArn: process.env.SIEM_S3_SOURCE_ROLE_ARN || null,
			privateNetworkAllowed: siemAllowsPrivateNetwork(),
		});
	} catch (err) {
		return serverError("list", err);
	}
}

async function POSTHandler(request: Request) {
	const [denied, ctx] = await siemContextOr403(request);
	if (denied || !ctx) return denied!;
	const [invalid, body] = await readBody(request);
	if (invalid) return invalid;
	const [err, input] = parseCreateInput(body, { allowHttp: siemFetchNetworkOptions().allowHttp });
	if (err || !input) return fail(err || getMessage().SIEM_ERROR_INVALID_BODY, 400);
	if (input.scope === "project" && !ctx.projectId) return fail(getMessage().SIEM_ERROR_NO_PROJECT, 400);
	try {
		return json(await createDestination(ctx, input), 201);
	} catch (e) {
		return serverError("create", e);
	}
}

export const GET = withRouteAccess("integrations.siem.read", GETHandler);
export const POST = withAudit(withRouteAccess("integrations.siem.manage", POSTHandler));
