import {
	AuditCategory,
	organisationOfConfig,
	outcomeOf,
	resolveActor,
	writeAuditEvent,
} from "@/lib/audit/record";

// Audit wrappers for API routes.
//
//   withAudit(handler)            — records changes: who changed what, when,
//                                   and whether it worked.
//   withAccessLog(action, handler) — records reads of sensitive data: who
//                                   looked at what, when.
//
// Both record after the handler has answered and never change its answer.
// SHIELD: the one exception — withAudit refuses a change to an organisation
// that is closing (read-only until its data is deleted); see
// lib/offboarding/read-only.ts. Likewise a self-hosted deployment whose
// licence has lapsed; see lib/licensing/enforcement.ts.

type RouteHandler = (
	request: any,
	context: any
) => Promise<Response> | Response;

export type DirectAuditEvent = {
	action: string;
	/** Defaults to "access" for reads (an action ending in .read), else "change". */
	category?: AuditCategory;
	targetType?: string;
	targetId?: string;
	metadata?: Record<string, unknown>;
};

const VERBS: Record<string, string> = {
	POST: "create",
	PUT: "update",
	PATCH: "update",
	DELETE: "delete",
};

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function paramValues(context: any): string[] {
	const params = context?.params;
	if (!params || typeof params !== "object") return [];
	return Object.values(params).flatMap((v) => (Array.isArray(v) ? v : [v])).map(String);
}

/**
 * What a route acted on, from its path: `/api/api-key/abc` with `{ id: "abc" }`
 * is the `api-key` abc. Ids come from the route's own params, so a path segment
 * is only ever treated as an id when the router says it is one.
 */
export function describeRoute(pathname: string, context: any) {
	const ids = paramValues(context);
	const segments = pathname.split("/").filter(Boolean);
	if (segments[0] === "api") segments.shift();
	const resource = segments.filter((s) => !ids.includes(s));
	const targetId = segments.filter((s) => ids.includes(s)).join("/") || undefined;
	return { resource: resource.join(".") || "root", targetType: resource[0], targetId };
}

/** The request's path, or "" for anything that is not a well-formed request. */
function pathOf(request: Request): string {
	try {
		return new URL(request.url).pathname;
	} catch {
		return "";
	}
}

const methodOf = (request: Request) => (typeof request?.method === "string" ? request.method.toUpperCase() : "POST");

async function record(
	category: AuditCategory,
	action: string,
	request: Request,
	status: number,
	extra: { targetType?: string; targetId?: string; metadata?: Record<string, unknown> } = {}
) {
	// Recording never gets in the way of the answer.
	try {
		const actor = await resolveActor(request);
		await writeAuditEvent(
			{
				category,
				action,
				outcome: outcomeOf(status),
				method: methodOf(request),
				path: pathOf(request) || undefined,
				status,
				...extra,
			},
			actor,
			request
		);
	} catch {
		// writeAuditEvent logs its own failures; this covers resolving the actor.
	}
}

/** Records every change a route makes. Reads through it are not recorded. */
export function withAudit<THandler extends RouteHandler>(handler: THandler): THandler {
	const wrapped = async (request: Request, context: any) => {
		const method = methodOf(request);
		if (READ_METHODS.has(method)) return handler(request, context);
		const { resource, targetType, targetId } = describeRoute(pathOf(request), context);
		const action = `${resource}.${VERBS[method] || method.toLowerCase()}`;
		// SHIELD: a closing organisation is read-only.
		const { refuseWhenReadOnly } = await import("@/lib/offboarding/read-only");
		const refused = await refuseWhenReadOnly(request);
		if (refused) {
			await record("change", action, request, refused.status, { targetType, targetId });
			return refused;
		}
		// SHIELD: a self-hosted deployment without a current licence is read-only
		// for admin changes; inert elsewhere (see lib/licensing/enforcement.ts).
		const { refuseWhenLicenseReadOnly } = await import("@/lib/licensing/enforcement");
		const unlicensed = await refuseWhenLicenseReadOnly(request);
		if (unlicensed) {
			await record("change", action, request, unlicensed.status, { targetType, targetId });
			return unlicensed;
		}
		// SHIELD: product modules — no change to a module the organisation does
		// not hold; inert where modules are not sold (lib/modules/enforcement.ts).
		const { refuseMissingModule } = await import("@/lib/modules/enforcement");
		const withoutModule = await refuseMissingModule(request);
		if (withoutModule) {
			await record("change", action, request, withoutModule.status, { targetType, targetId });
			return withoutModule;
		}
		let response: Response;
		try {
			response = await handler(request, context);
		} catch (err) {
			await record("change", action, request, 500, { targetType, targetId });
			throw err;
		}
		await record("change", action, request, response.status, { targetType, targetId });
		return response;
	};
	return wrapped as unknown as THandler;
}

export type AccessDescription = {
	targetType?: string;
	targetId?: string;
	metadata?: Record<string, unknown>;
};

/**
 * Records who read sensitive data. `describe` names what was looked at from
 * the request body (a person, a computer, the filters) — never the data
 * returned.
 */
export function withAccessLog<THandler extends RouteHandler>(
	action: string,
	handler: THandler,
	describe?: (body: Record<string, unknown>, context: any) => AccessDescription
): THandler {
	const wrapped = async (request: Request, context: any) => {
		let body: Record<string, unknown> = {};
		if (!READ_METHODS.has(methodOf(request))) {
			try {
				body = ((await request.clone().json()) || {}) as Record<string, unknown>;
			} catch {
				// No body, or not JSON.
			}
		}
		const response = await handler(request, context);
		let described: AccessDescription = {};
		try {
			described = describe ? describe(body, context) : {};
		} catch {
			// A description is a courtesy; the record is written without it.
		}
		await record("access", action, request, response.status, described);
		return response;
	};
	return wrapped as unknown as THandler;
}

/** The window and scope a report was read with, for access records. */
export function reportScope(body: Record<string, unknown>): AccessDescription {
	const limit = (body.timeLimit || {}) as { start?: unknown; end?: unknown };
	const userName = typeof body.userName === "string" ? body.userName : undefined;
	const hostName = typeof body.hostName === "string" ? body.hostName : undefined;
	return {
		targetType: userName ? "person" : hostName ? "computer" : undefined,
		targetId: userName || hostName,
		metadata: {
			from: typeof limit.start === "string" ? limit.start : undefined,
			to: typeof limit.end === "string" ? limit.end : undefined,
			userName,
			hostName,
			dataset: typeof body.dataset === "string" ? body.dataset : undefined,
		},
	};
}

/** A change made outside a wrapped route, e.g. from a library function. */
export async function recordAuditEvent(event: DirectAuditEvent): Promise<void> {
	const actor = await resolveActor();
	// Library callers often know the tenant when no session does (an API key,
	// a scheduled job): place the record in that tenant's organisation.
	const tenant = event.metadata?.tenantId;
	if (!actor.organisationId && typeof tenant === "string" && tenant) {
		actor.databaseConfigId = tenant;
		actor.organisationId = await organisationOfConfig(tenant).catch(() => undefined);
	}
	const reported = String(event.metadata?.outcome ?? "");
	await writeAuditEvent(
		{
			category: event.category ?? (/\.read$/.test(event.action) ? "access" : "change"),
			action: event.action,
			outcome: reported === "error" ? "failed" : reported === "denied" ? "denied" : "success",
			targetType: event.targetType,
			targetId: event.targetId,
			metadata: event.metadata,
		},
		actor
	);
}
