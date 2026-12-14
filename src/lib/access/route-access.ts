import { isDeclared, permission } from "@/lib/rbac/catalog";
import { allowsOrganisationWide, currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";

// Route access: a route says which permission it needs, and the caller's role
// has to grant it.
//
// Refusals are deliberately plain — "your role does not allow this" and the
// permission's own words — because the person reading it is usually a
// colleague who needs to ask an administrator for the right role, not an
// attacker probing for what exists.

type RouteHandler = (
	request: any,
	context: any
) => Promise<Response> | Response;

export type RouteAccessKey = string;

function refusal(status: number, message: string) {
	return Response.json({ err: message }, { status });
}

/**
 * Checks one permission. Returns a response to send when the caller may not
 * proceed, or null when they may.
 */
export type RouteAccessOptions = {
	/**
	 * SHIELD: project roles — the route reaches data or settings of the whole
	 * organisation, so only the caller's organisation role is consulted; a
	 * project role neither widens nor narrows it.
	 */
	organisationWide?: boolean;
};

export async function requireRouteAccess(access: RouteAccessKey, request?: Request, options: RouteAccessOptions = {}) {
	// A route asking for a permission nobody can be granted would be
	// unreachable; that is a mistake in the route, not a refusal to explain to
	// the caller, so it is logged and treated as a refusal.
	if (!isDeclared(access)) {
		consoleLog(`Route asked for an undeclared permission: ${access}`);
		return refusal(403, "This is not available.");
	}
	// SHIELD: managed services — say which permission this route needs before
	// resolving who is asking, so the provider request guard can tell a POST
	// that only queries from one that changes something (lib/managed/request.ts).
	const { declareRouteAccess } = await import("@/lib/managed/request");
	await declareRouteAccess(access);
	const principal = await currentPrincipal(request);
	if (!principal) return refusal(401, "Sign in to continue.");
	if (!principal.organisationId) return refusal(403, "Join an organization to see this.");
	// A retired key stands for everything it covered before it was split, so a
	// route that still names one is answered the way it always was.
	const { PERMISSION_ALIASES, normalisePermission } = await import("@/lib/rbac/catalog");
	const wanted = PERMISSION_ALIASES[normalisePermission(access)] || [access];
	const grants = options.organisationWide ? principal : { permissions: principal.permissions };
	if (!wanted.every((key) => allowsOrganisationWide(grants, key))) {
		const what = permission(access);
		return refusal(403, `Your role does not allow this${what ? `: ${what.name.toLowerCase()}` : ""}. Ask an administrator.`);
	}
	// SHIELD: product modules — the organisation must hold the module the
	// request's path belongs to; inert where modules are not sold. See
	// lib/modules/enforcement.ts.
	if (request) {
		const { refuseMissingModule } = await import("@/lib/modules/enforcement");
		return refuseMissingModule(request, principal.organisationId, principal);
	}
	return null;
}

export function withRouteAccess<THandler extends RouteHandler>(
	access: RouteAccessKey,
	handler: THandler,
	options: {
		requireDbConfig?: boolean;
		/**
		 * SHIELD: a sold feature the organisation's plan must include
		 * (lib/rbac/entitlements.ts entitled(): 402 on the hosted SaaS when the
		 * plan leaves it out; always included where no plan provider is
		 * registered, self-hosted among them).
		 */
		feature?: string;
	} & RouteAccessOptions = {}
): THandler {
	const wrapped = async (request: Request, context: any) => {
		const denied = await requireRouteAccess(access, request, { organisationWide: options.organisationWide });
		if (denied) return denied;
		if (options.feature) {
			const { entitled } = await import("@/lib/rbac/entitlements");
			const notIncluded = await entitled(options.feature, request);
			if (notIncluded) return notIncluded;
		}
		// SHIELD: licensing — an unlicensed self-hosted deployment refuses changes
		// (never reads); inert elsewhere. See lib/licensing/enforcement.ts.
		const { refuseChangeForAccess } = await import("@/lib/licensing/enforcement");
		const unlicensed = await refuseChangeForAccess(request, access);
		if (unlicensed) return unlicensed;
		if (!options.requireDbConfig) return handler(request, context);
		// Loaded here rather than at the top: this module is imported by every
		// route, and the data-source check pulls in the session stack.
		const { withDbConfigAccess } = await import("@/lib/rbac/route");
		return withDbConfigAccess(handler)(request, context);
	};
	return wrapped as unknown as THandler;
}
