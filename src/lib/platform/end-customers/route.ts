import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";

// SHIELD: cost per end customer — what every Customers route does around its
// own work: place the caller (organisation, project, environment) from the
// session, never from the body; parse JSON strictly (400 when it is not);
// and never let an unexpected error's text reach the response.
//
// Authorisation is not here: each route wraps its handler in
// withRouteAccess("costs.read" | "costs.manage", …).

const NO_STORE = { "Cache-Control": "private, no-store" };

export class CustomerRouteError extends Error {
	constructor(
		message: string,
		readonly status: number
	) {
		super(message);
	}
}

export type CustomerCaller = { organisationId: string; projectId: string; databaseConfigId: string; userId: string | null };

export async function customerCaller(request: Request): Promise<CustomerCaller> {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal) throw new CustomerRouteError(m.UNAUTHORIZED_USER, 401);
	if (!principal.organisationId) throw new CustomerRouteError(m.NO_ORGANISATION_SELECTED, 403);
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		const unauthorised = tenantErr === "Unauthorized";
		throw new CustomerRouteError(unauthorised ? m.UNAUTHORIZED_USER : m.PROJECT_ACCESS_REQUIRED, unauthorised ? 401 : 403);
	}
	const config = await prisma.databaseConfig.findUnique({
		where: { id: tenantId },
		select: { projectId: true, project: { select: { organisationId: true } } },
	});
	if (!config?.projectId || config.project?.organisationId !== principal.organisationId) {
		throw new CustomerRouteError(m.PROJECT_ACCESS_REQUIRED, 403);
	}
	return { organisationId: principal.organisationId, projectId: config.projectId, databaseConfigId: tenantId, userId: principal.userId ?? null };
}

export function customerRouteError(err: unknown): Response {
	if (err instanceof CustomerRouteError) return Response.json({ err: err.message }, { status: err.status });
	consoleLog(`Customers request failed: ${err instanceof Error ? err.message.slice(0, 300) : "error"}`);
	return Response.json({ err: getMessage().END_CUSTOMERS_REQUEST_FAILED }, { status: 500 });
}

export async function withCustomerCaller(request: Request, work: (caller: CustomerCaller) => Promise<unknown>, status = 200): Promise<Response> {
	try {
		const caller = await customerCaller(request);
		return Response.json({ data: await work(caller) }, { status, headers: NO_STORE });
	} catch (err) {
		return customerRouteError(err);
	}
}

/** The request body as a JSON object, or a 400 saying it is not one. */
export async function readJsonObject(request: Request): Promise<[Response | null, Record<string, unknown>]> {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return [Response.json({ err: getMessage().END_CUSTOMERS_INVALID_JSON }, { status: 400 }), {}];
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return [Response.json({ err: getMessage().END_CUSTOMERS_INVALID_JSON }, { status: 400 }), {}];
	}
	return [null, body as Record<string, unknown>];
}

export const badRequest = (message: string) => new CustomerRouteError(message, 400);
