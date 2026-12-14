import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { consoleLog } from "@/utils/log";
import { PolicyError } from "./errors";

// SHIELD: who is asking, and which organisation, project and database config
// their sequence-policy requests act on.
//
// The organisation is the caller's current one and the config is the one the
// session (or a verified API key) resolves to — never an id from the request.
// The config must belong to a project of that organisation; anything else is
// refused. The route's own permission check (withRouteAccess) runs first.

export type PolicyScope = {
	organisationId: string;
	projectId: string;
	databaseConfigId: string;
	userId: string;
	/** For presentation only; routes that change anything check policies.manage themselves. */
	canManage: boolean;
	/** SHIELD: decisions in one place — may change Shield360 Edge's settings (collector.manage, as the Edge settings route needs). */
	canManageEdge: boolean;
};

export { PolicyError };

export async function policyScope(request: Request): Promise<PolicyScope> {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal) throw new PolicyError(m.UNAUTHORIZED_USER, 401);
	if (!principal.organisationId) throw new PolicyError(m.NO_ORGANISATION_SELECTED, 403);

	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		const unauthorised = tenantErr === "Unauthorized";
		throw new PolicyError(unauthorised ? m.UNAUTHORIZED_USER : m.PROJECT_ACCESS_REQUIRED, unauthorised ? 401 : 403);
	}
	const config = await prisma.databaseConfig.findUnique({
		where: { id: tenantId },
		select: { projectId: true, project: { select: { organisationId: true } } },
	});
	if (!config?.projectId || config.project?.organisationId !== principal.organisationId) {
		throw new PolicyError(m.PROJECT_ACCESS_REQUIRED, 403);
	}
	return {
		organisationId: principal.organisationId,
		projectId: config.projectId,
		databaseConfigId: tenantId,
		userId: principal.userId,
		canManage: allows(principal.permissions, "policies.manage"),
		canManageEdge: allows(principal.permissions, "collector.manage"),
	};
}

const NO_STORE = { "Cache-Control": "private, no-store" };

/** An error as its response; an unexpected error's text never reaches the caller. */
export function policyErrorResponse(err: unknown): Response {
	if (err instanceof PolicyError) {
		// A rule that does not compile says where, for the editor.
		const dsl = (err as PolicyError & { dsl?: unknown }).dsl;
		return Response.json({ err: err.message, ...(dsl ? { dsl } : {}) }, { status: err.status });
	}
	consoleLog(`Sequence policy request failed: ${err instanceof Error ? err.name : "error"}`);
	return Response.json({ err: getMessage().SEQUENCE_REQUEST_FAILED }, { status: 500 });
}

export async function withPolicyScope(request: Request, work: (scope: PolicyScope) => Promise<unknown>, status = 200): Promise<Response> {
	try {
		const scope = await policyScope(request);
		return Response.json({ data: await work(scope) }, { status, headers: NO_STORE });
	} catch (err) {
		return policyErrorResponse(err);
	}
}

/** The request body as JSON, or a 400 saying it is not. */
export async function readPolicyJson(request: Request): Promise<[Response | null, unknown]> {
	try {
		return [null, await request.json()];
	} catch {
		return [Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 }), null];
	}
}

/** The `id` route param, from Next's context (a value or a promise of one). */
export async function routeParam(context: { params?: Record<string, string> | Promise<Record<string, string>> }, name = "id"): Promise<string | undefined> {
	const params = await context?.params;
	return params?.[name];
}
