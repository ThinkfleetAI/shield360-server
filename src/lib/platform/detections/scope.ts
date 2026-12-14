import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { consoleLog } from "@/utils/log";
import { signalByKey } from "./signals";
// SHIELD: agent containment — a rule that pulls kill switches needs the kill switch's permission.
import { mayContain } from "./contain-access";
import { signalsOf, type DetectionDefinition } from "./types";

// SHIELD: who is asking, and which organisation, project and database config
// their detection-rule requests act on — as sequence policies decide it.
//
// The config is the one the session (or a verified API key) resolves to,
// never an id from the request, and it must belong to a project of the
// caller's organisation. The route's own permission check runs first; this
// adds the per-signal check, so a rule cannot read what its author could not
// (audit events need the audit permission, guard decisions data protection…).

export const DETECTION_READ = "collector.read";
export const DETECTION_MANAGE = "rule_engine.configure";


export class DetectionError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly detail?: { code?: string; path?: string }
	) {
		super(message);
	}
}

export type DetectionScope = {
	organisationId: string;
	projectId: string;
	databaseConfigId: string;
	userId: string;
	permissions: Set<string>;
	/** Presentation only; changing routes check the permission themselves. */
	canManage: boolean;
	/** SHIELD: agent containment — may turn containment on (presentation; parseRuleFor enforces it). */
	canContain: boolean;
};

export async function detectionScope(request: Request): Promise<DetectionScope> {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal) throw new DetectionError(m.UNAUTHORIZED_USER, 401);
	if (!principal.organisationId) throw new DetectionError(m.NO_ORGANISATION_SELECTED, 403);

	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		const unauthorised = tenantErr === "Unauthorized";
		throw new DetectionError(unauthorised ? m.UNAUTHORIZED_USER : m.PROJECT_ACCESS_REQUIRED, unauthorised ? 401 : 403);
	}
	const config = await prisma.databaseConfig.findUnique({
		where: { id: tenantId },
		select: { projectId: true, project: { select: { organisationId: true } } },
	});
	if (!config?.projectId || config.project?.organisationId !== principal.organisationId) {
		throw new DetectionError(m.PROJECT_ACCESS_REQUIRED, 403);
	}
	return {
		organisationId: principal.organisationId,
		projectId: config.projectId,
		databaseConfigId: tenantId,
		userId: principal.userId,
		permissions: principal.permissions,
		canManage: allows(principal.permissions, DETECTION_MANAGE),
		canContain: mayContain(principal),
	};
}

/** Refuses a definition over a signal the caller may not read. */
export function assertSignalAccess(scope: Pick<DetectionScope, "permissions">, definition: DetectionDefinition) {
	for (const key of signalsOf(definition)) {
		const signal = signalByKey(key);
		if (!signal || !allows(scope.permissions, signal.permission)) {
			throw new DetectionError(getMessage().DETECTION_SIGNAL_FORBIDDEN, 403);
		}
	}
}

const NO_STORE = { "Cache-Control": "private, no-store" };

export function detectionErrorResponse(err: unknown): Response {
	if (err instanceof DetectionError) {
		return Response.json({ err: err.message, ...(err.detail ? { detail: err.detail } : {}) }, { status: err.status });
	}
	consoleLog(`Detection request failed: ${err instanceof Error ? err.name : "error"}`);
	return Response.json({ err: getMessage().DETECTION_REQUEST_FAILED }, { status: 500 });
}

export async function withDetectionScope(request: Request, work: (scope: DetectionScope) => Promise<unknown>, status = 200): Promise<Response> {
	try {
		const scope = await detectionScope(request);
		const data = await work(scope);
		// SHIELD: change control — a change stopped by a freeze or submitted for approval answers as it is.
		if (data instanceof Response) return data;
		return Response.json({ data }, { status, headers: NO_STORE });
	} catch (err) {
		return detectionErrorResponse(err);
	}
}

/**
 * SHIELD: change control — an optional body (a DELETE's change comment). A
 * request that says it sends JSON must send valid JSON (400 otherwise); one
 * that sends none reads as {}.
 */
export async function readOptionalDetectionJson(request: Request): Promise<[Response | null, unknown]> {
	const type = request.headers?.get?.("content-type") || "";
	if (!type.toLowerCase().includes("json")) return [null, {}];
	return readDetectionJson(request);
}

/** The request body as JSON, or a 400 saying it is not. */
export async function readDetectionJson(request: Request): Promise<[Response | null, unknown]> {
	try {
		return [null, await request.json()];
	} catch {
		return [Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 }), null];
	}
}

export async function routeParam(context: { params?: Record<string, string> | Promise<Record<string, string>> }, name = "id"): Promise<string | undefined> {
	const params = await context?.params;
	return params?.[name];
}

const RULE_ID = /^[A-Za-z0-9_-]{1,64}$/;
export const isRuleId = (v: unknown): v is string => typeof v === "string" && RULE_ID.test(v);
