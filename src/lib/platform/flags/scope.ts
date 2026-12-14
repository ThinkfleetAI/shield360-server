import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { consoleLog } from "@/utils/log";
import { FlagError } from "./errors";

// SHIELD: feature flags — who is asking, and which organisation, project and
// environment (database config) their flag requests act on.
//
// The config is the one the session (or a verified API key) resolves to,
// never an id from the request, and it must belong to a project of the
// caller's organisation. The route's own permission check runs first.

/** Neutral access keys (lib/rbac/catalog.ts declares them). */
export const FLAGS_READ = "flags.read";
export const FLAGS_MANAGE = "flags.manage";

export { FlagError };

export type FlagScope = {
	organisationId: string;
	projectId: string;
	databaseConfigId: string;
	userId: string;
	permissions: Set<string>;
	/** Presentation only; changing routes check the permission themselves. */
	canManage: boolean;
};

export async function flagScope(request: Request): Promise<FlagScope> {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal) throw new FlagError(m.UNAUTHORIZED_USER, 401);
	if (!principal.organisationId) throw new FlagError(m.NO_ORGANISATION_SELECTED, 403);
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		const unauthorised = tenantErr === "Unauthorized";
		throw new FlagError(unauthorised ? m.UNAUTHORIZED_USER : m.PROJECT_ACCESS_REQUIRED, unauthorised ? 401 : 403);
	}
	const config = await prisma.databaseConfig.findUnique({
		where: { id: tenantId },
		select: { projectId: true, project: { select: { organisationId: true } } },
	});
	if (!config?.projectId || config.project?.organisationId !== principal.organisationId) {
		throw new FlagError(m.PROJECT_ACCESS_REQUIRED, 403);
	}
	return {
		organisationId: principal.organisationId,
		projectId: config.projectId,
		databaseConfigId: tenantId,
		userId: principal.userId,
		permissions: principal.permissions,
		canManage: allows(principal.permissions, FLAGS_MANAGE),
	};
}

const NO_STORE = { "Cache-Control": "private, no-store" };

export function flagErrorResponse(err: unknown): Response {
	if (err instanceof FlagError) {
		return Response.json({ err: err.message, ...(err.detail ? { detail: err.detail } : {}) }, { status: err.status });
	}
	consoleLog(`Feature flag request failed: ${err instanceof Error ? err.name : "error"}`);
	return Response.json({ err: getMessage().FLAG_REQUEST_FAILED }, { status: 500 });
}

/** Runs `work` in the caller's scope; a Response it returns (frozen, submitted for approval) is sent as it is. */
export async function withFlagScope(request: Request, work: (scope: FlagScope) => Promise<unknown>, status = 200): Promise<Response> {
	try {
		const scope = await flagScope(request);
		const data = await work(scope);
		if (data instanceof Response) return data;
		return Response.json({ data }, { status, headers: NO_STORE });
	} catch (err) {
		return flagErrorResponse(err);
	}
}

/** The request body as a JSON object, or a 400 saying it is not one. */
export async function readFlagJson(request: Request): Promise<[Response | null, Record<string, unknown>]> {
	const text = await request.text().catch(() => "");
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		return [Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 }), {}];
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) return [Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 }), {}];
	return [null, body as Record<string, unknown>];
}

/** An optional JSON object body (a DELETE may carry a change comment): {} when empty, 400 when not an object. */
export async function readOptionalFlagJson(request: Request): Promise<[Response | null, Record<string, unknown>]> {
	const text = await request.text().catch(() => "");
	if (!text.trim()) return [null, {}];
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		return [Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 }), {}];
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) return [Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 }), {}];
	return [null, body as Record<string, unknown>];
}

export async function routeParam(context: { params?: Record<string, string> | Promise<Record<string, string>> }, name = "id"): Promise<string> {
	const params = await context?.params;
	return String(params?.[name] ?? "");
}

const FLAG_ID = /^[A-Za-z0-9_-]{1,64}$/;
export const isFlagId = (v: unknown): v is string => typeof v === "string" && FLAG_ID.test(v);
