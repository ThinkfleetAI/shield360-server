import getMessage from "@/constants/messages";
import { MODULE_REQUIRED_CODE, ROLE_MODULE_REFUSED_CODE, type ModuleId } from "@/lib/modules/catalog";
import { modulesEnforced } from "@/lib/modules/entitlements";
import { usesBase316 } from "@/lib/base316/config";
import { licenseRequired } from "@/lib/licensing/required";
// SHIELD: role views — an Auditor's and finance staff's reach.
import { roleViewAllows, roleViewOf, roleViewRefusesApi, type RoleViewCaller } from "@/lib/modules/role-views";
import {
	discoveryModuleForApi,
	eitherModulesForApi,
	isFailClosedApiPath,
	isModuleExemptApi,
	isRuntimeApiPath,
	moduleForApiPath,
	sharedModulesForApi,
} from "@/lib/modules/routes";
// SHIELD: workspaces — a person's role (and groups) hold them to their workspaces.
import { workspacesReach } from "@/lib/workspaces/access";
import { workspacesOfCaller, type WorkspaceCaller } from "@/lib/workspaces/principal";

// SHIELD: product modules — where a route is refused because the organisation
// does not hold the module it belongs to.
//
// Choke points, all inert unless modules are sold here (the hosted SaaS, or
// self-hosted under licence; entitlements.ts):
//   - requireRouteAccess (lib/access/route-access.ts), which every permission
//     wrapper goes through — withRouteAccess, withPermission,
//     withCurrentOrganisationPermission, withEntitledPermission — asks
//     refuseMissingModule once the caller's role has passed;
//   - withAudit asks it before a change runs;
//   - the neutral connector, memory, scanner and governance access wrappers;
//   - withModuleAccess, for a route none of those reach.
// __tests__/lib/modules/route-module-coverage.test.ts fails for a route
// handler that reaches none of them.
//
// The module comes from the request's path (routes.ts), so the decision is
// the same whichever wrapper asks, and is made once per request. Routes on
// the runtime list (enforcement, SDK fetches, ingest) are never refused: a
// lapsed module stops people using its screens, not the protection or the
// evidence already flowing. Core routes are never refused, nor are the
// legal-hold routes that view, export or release an existing hold, or Rex's
// read of the model providers (MODULE_EXEMPT_API_ROUTES). The read-only routes of a module's discovery
// tier answer an organisation that discovers the module (Security for every
// hosted organisation, DISCOVERY_API_ROUTES).
//
// SHIELD: role views — the same choke points hold a person to their role's
// modules (role-views.ts): an Auditor to Compliance, finance staff away from
// Security and Compliance. That part answers 403, not an upsell; holds in every
// deployment, sold or not; goes before the legal-hold exemptions; and a project
// role cannot widen it.
//
// SHIELD: workspaces — the same again for the workspaces a person's role and
// groups grant (lib/workspaces/access.ts): a module none of their workspaces
// opens answers 403, in every deployment, before any plan check.

const decisions = new WeakMap<object, Promise<Response | null>>();

/** SHIELD: app limits — the hosted SaaS's channel (entitlements.ts moduleChannel), where shared routes open. */
const hostedChannel = () => !licenseRequired() && usesBase316();

function pathOf(request: Request): string | null {
	try {
		return new URL(request.url).pathname;
	} catch {
		return null;
	}
}

/** The refusal: 402 with `code: module_required` and the module, so the UI can offer it. */
export function moduleRequiredResponse(module: ModuleId): Response {
	const m = getMessage();
	const message = m.MODULE_REQUIRED(m.MODULE_NAME(module));
	return Response.json(
		{ err: message, error: message, code: MODULE_REQUIRED_CODE, module, upgrade: true },
		{ status: 402, headers: { "Cache-Control": "private, no-store" } }
	);
}

/** SHIELD: role views — the refusal: 403, since buying the module would not change the answer. */
export function roleModuleRefusedResponse(module: ModuleId): Response {
	const m = getMessage();
	const message = m.ROLE_MODULE_REFUSED(m.MODULE_NAME(module));
	return Response.json(
		{ err: message, error: message, code: ROLE_MODULE_REFUSED_CODE, module },
		{ status: 403, headers: { "Cache-Control": "private, no-store" } }
	);
}

/** SHIELD: role views — a person's role limit cannot be checked, so the request waits rather than skips it. */
function roleCheckUnavailableResponse(): Response {
	const message = getMessage().ROLE_CHECK_UNAVAILABLE;
	return Response.json({ err: message, error: message }, { status: 503, headers: { "Cache-Control": "private, no-store", "Retry-After": "5" } });
}

/** SHIELD: role views — a path a role may not use inside a module it reaches; the module's name would mislead here. */
/** SHIELD: workspaces — the refusal for a module outside every workspace the person was given. */
export function workspaceRefusedResponse(module: ModuleId): Response {
	const m = getMessage();
	const message = m.WORKSPACE_REFUSED(m.MODULE_NAME(module));
	return Response.json(
		{ err: message, error: message, code: ROLE_MODULE_REFUSED_CODE, module, workspace: true },
		{ status: 403, headers: { "Cache-Control": "private, no-store" } }
	);
}

function roleApiRefusedResponse(): Response {
	const message = getMessage().ROLE_AREA_REFUSED;
	return Response.json({ err: message, error: message, code: ROLE_MODULE_REFUSED_CODE }, { status: 403, headers: { "Cache-Control": "private, no-store" } });
}

async function callerOf(request: Request) {
	const { currentPrincipal } = await import("@/lib/rbac/permissions");
	return currentPrincipal(request);
}

async function decide(request: Request, organisationId: string | null | undefined, known?: (RoleViewCaller & { organisationId?: string }) | null): Promise<Response | null> {
	const path = pathOf(request);
	if (!path) return null;
	const owner = moduleForApiPath(path);
	if (!owner || owner === "core" || isRuntimeApiPath(path)) return null;
	// SHIELD: role views — a lookup that fails is not "nobody": it says nothing
	// about the role, so it refuses here. No one signed in resolves to null.
	let caller = known as (RoleViewCaller & { organisationId?: string }) | null | undefined;
	if (!caller) {
		try {
			caller = await callerOf(request);
		} catch {
			return roleCheckUnavailableResponse();
		}
	}
	const roleView = roleViewOf(caller);
	if (roleView && !roleViewAllows(roleView, owner)) return roleModuleRefusedResponse(owner);
	if (roleView && roleViewRefusesApi(roleView, path)) return roleApiRefusedResponse();
	const method = request.method || "GET";

	// SHIELD: workspaces — a caller known only by role key is looked up for its grants.
	let holder = caller as WorkspaceCaller | null | undefined;
	if (holder && !holder.permissions && !holder.organisationPermissions) {
		try {
			holder = (await callerOf(request)) as WorkspaceCaller | null;
		} catch {
			return roleCheckUnavailableResponse();
		}
	}
	const workspaces = await workspacesOfCaller(holder);
	if (workspaces && !workspacesReach(workspaces, [owner, ...eitherModulesForApi(path, method), ...sharedModulesForApi(path, method)])) {
		return workspaceRefusedResponse(owner);
	}

	if (!modulesEnforced()) return null;
	const { holdsModule } = await import("@/lib/modules/entitlements");
	// Viewing, exporting and releasing an existing legal hold (routes.ts).
	if (isModuleExemptApi(path, method)) return null;

	let organisation = organisationId;
	if (organisation === undefined) organisation = caller?.organisationId ?? null;
	// No organisation: the route's own authentication answers that.
	if (!organisation) return null;

	// The discovery tier opens the module's read-only routes it names, and
	// nothing else of the module (routes.ts DISCOVERY_API_ROUTES).
	const discover = discoveryModuleForApi(path, method) === owner;
	const holds = await holdsModule(organisation, owner, isFailClosedApiPath(path) ? "deny" : "allow", { discover });
	if (holds) return null;
	// SHIELD: logs — a read a second module opens in full, on every channel
	// (routes.ts EITHER_MODULE_API_ROUTES).
	for (const either of eitherModulesForApi(path, method)) {
		if (await holdsModule(organisation, either, "allow")) return null;
	}
	// SHIELD: app limits (SaaS) — a route another module opens with a narrower
	// view the route serves itself (routes.ts SHARED_API_ROUTES). Hosted only.
	if (hostedChannel()) {
		for (const shared of sharedModulesForApi(path, method)) {
			if (await holdsModule(organisation, shared, "allow")) return null;
		}
	}
	return moduleRequiredResponse(owner);
}

/**
 * SHIELD: app limits (SaaS) — the module whose full view this request is
 * NOT getting: its owner, when the organisation reaches it only through a
 * shared route (routes.ts SHARED_API_ROUTES) and the route must serve the
 * narrower view. Null for the full view: modules not sold here, not a shared
 * route, the owner held, or modules unreadable (as screens, allow).
 */
export async function narrowedModuleFor(request: Request, organisationId: string | null | undefined): Promise<ModuleId | null> {
	if (!hostedChannel() || !organisationId) return null;
	const path = pathOf(request);
	if (!path) return null;
	const owner = moduleForApiPath(path);
	if (!owner || owner === "core" || !sharedModulesForApi(path, request.method || "GET").length) return null;
	const { holdsModule } = await import("@/lib/modules/entitlements");
	return (await holdsModule(organisationId, owner, "allow")) ? null : owner;
}

/**
 * A 402 when the organisation does not hold the module this request's path
 * belongs to, and a 403 when the person's role does not reach it (role-views.ts),
 * else null. `organisationId` is the caller's organisation when the caller
 * already knows it, and `caller` the signed-in principal; otherwise they are
 * resolved from the request.
 */
export function refuseMissingModule(request: Request, organisationId?: string | null, caller?: RoleViewCaller | null): Promise<Response | null> {
	if (!request || typeof request !== "object") return Promise.resolve(null);
	let pending = decisions.get(request);
	if (!pending) {
		pending = decide(request, organisationId, caller).catch(() => null);
		decisions.set(request, pending);
	}
	return pending;
}

/**
 * SHIELD: query engine — the decision above for a module a request names in
 * its body rather than its path (a query's data sources, lib/query/access.ts):
 * the person's role view and workspaces must reach the module (403), and the
 * organisation must hold it where modules are sold (402). Not knowing is not
 * permission: a failed lookup refuses.
 */
export async function refuseModuleForCaller(
	module: ModuleId,
	caller: (RoleViewCaller & WorkspaceCaller & { organisationId?: string | null }) | null
): Promise<Response | null> {
	if (!caller) return roleCheckUnavailableResponse();
	const roleView = roleViewOf(caller);
	if (roleView && !roleViewAllows(roleView, module)) return roleModuleRefusedResponse(module);
	let workspaces: Awaited<ReturnType<typeof workspacesOfCaller>>;
	try {
		workspaces = await workspacesOfCaller(caller);
	} catch {
		return roleCheckUnavailableResponse();
	}
	if (workspaces && !workspacesReach(workspaces, [module])) return workspaceRefusedResponse(module);
	if (!modulesEnforced() || !caller.organisationId) return null;
	const { holdsModule } = await import("@/lib/modules/entitlements");
	return (await holdsModule(caller.organisationId, module, "deny")) ? null : moduleRequiredResponse(module);
}

/**
 * A 402 when the organisation does not hold `module`, else null: for a part of
 * a core route that belongs to a module (a value in the body rather than a
 * path, such as data retention's EU AI Act logs preset). Inert where modules
 * are not sold; an unreadable answer allows, as for any screen.
 */
export async function refuseWithoutModule(organisationId: string, module: ModuleId): Promise<Response | null> {
	if (!modulesEnforced()) return null;
	const { holdsModule } = await import("@/lib/modules/entitlements");
	return (await holdsModule(organisationId, module, "allow")) ? null : moduleRequiredResponse(module);
}

type RouteHandler = (request: any, context: any) => Promise<Response> | Response;

/** The module gate on its own, for a route no permission wrapper reaches. */
export function withModuleAccess<THandler>(handler: THandler): THandler {
	const inner = handler as unknown as RouteHandler;
	const wrapped = async (request: Request, context: any) => {
		const refused = await refuseMissingModule(request);
		if (refused) return refused;
		return inner(request, context);
	};
	return wrapped as unknown as THandler;
}

/**
 * For the neutral access wrappers that are identity functions in CE. Always
 * the gate, even where modules are not sold: role views hold everywhere.
 */
export function guardModule<THandler>(handler: THandler): THandler {
	if (typeof handler !== "function") return handler;
	return withModuleAccess(handler);
}
