import getMessage from "@/constants/messages";
import { looksLikeOfficeAddinToken } from "@/constants/office-addin";
import { requireRouteAccess } from "@/lib/access/route-access";
import { isDeclared, permission } from "@/lib/rbac/catalog";
import { allows, currentPrincipal, principalForBoundConfig } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { findAddinSession } from "./sessions";

// SHIELD: Shield360 for Microsoft 365 — who is calling an add-in route.
//
// Three kinds of caller reach /api/office-addin/*:
//   - a person's add-in sign-in token (sessions.ts): acts as that person in
//     the environment they connected, with their role there, checked again on
//     every request, so a role change or leaving the organisation takes effect
//     at once;
//   - a project API key (pilots): acts as the key's creator in the key's
//     environment, as every Bearer-key route does;
//   - a browser session: the person in their current environment.
// Each route names the permission it needs; nothing is allowed by default.
// The environment is never taken from the request.

export type AddinCaller = {
	via: "addin" | "api_key" | "session";
	userId: string;
	databaseConfigId: string;
	permissions: Set<string>;
};

type Handler = (request: Request, caller: AddinCaller, context: any) => Promise<Response> | Response;

const refuse = (status: number, err: string) => Response.json({ err }, { status });

function bearerOf(request: Request): string {
	const header = request.headers.get("authorization") || "";
	return header.startsWith("Bearer ") ? header.slice(7).trim() : "";
}

async function asAddinUser(request: Request, access: string, token: string): Promise<Response | AddinCaller> {
	const m = getMessage();
	const session = await findAddinSession(token);
	if (!session) return refuse(401, m.OFFICE_ADDIN_SIGN_IN_AGAIN);
	const principal = await principalForBoundConfig("user", session.userId, session.databaseConfigId);
	if (!principal?.organisationId) return refuse(401, m.OFFICE_ADDIN_SIGN_IN_AGAIN);
	if (!allows(principal.permissions, access)) return refuse(403, m.OFFICE_ADDIN_ROLE_REFUSED(permission(access)?.name.toLowerCase() || ""));
	// The organisation must hold the module; inert where modules are not sold.
	const { refuseMissingModule } = await import("@/lib/modules/enforcement");
	const withoutModule = await refuseMissingModule(request, principal.organisationId);
	if (withoutModule) return withoutModule;
	return { via: "addin", userId: session.userId, databaseConfigId: session.databaseConfigId, permissions: principal.permissions };
}

async function asKeyOrSession(request: Request, access: string): Promise<Response | AddinCaller> {
	const m = getMessage();
	// Permission (the key's creator's, or the signed-in person's) and module.
	const denied = await requireRouteAccess(access, request);
	if (denied) return denied;
	const [authErr, auth] = await resolveRequestAuth(request);
	if (authErr || !auth?.userId) return refuse(401, m.UNAUTHORIZED_USER);
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) return refuse(tenantErr === "Unauthorized" ? 401 : 403, tenantErr || m.DATABASE_CONFIG_NOT_FOUND);
	const principal = await currentPrincipal(request);
	return { via: auth.via === "apiKey" ? "api_key" : "session", userId: auth.userId, databaseConfigId: tenantId, permissions: principal?.permissions ?? new Set() };
}

const isCaller = (value: Response | AddinCaller): value is AddinCaller => !!value && typeof (value as AddinCaller).databaseConfigId === "string" && (value as AddinCaller).permissions instanceof Set;

/** Resolves the caller and checks `access`, then runs the handler with them. */
export function withAddinAccess<T extends Handler>(access: string, handler: T) {
	return async (request: Request, context?: any): Promise<Response> => {
		const m = getMessage();
		if (!isDeclared(access)) return refuse(403, m.OFFICE_ADDIN_ROLE_REFUSED(""));
		const token = bearerOf(request);
		const caller = token && looksLikeOfficeAddinToken(token) ? await asAddinUser(request, access, token) : await asKeyOrSession(request, access);
		if (!isCaller(caller)) return caller;
		// A self-hosted deployment without a current licence refuses changes
		// (never reads); inert elsewhere.
		const { refuseChangeForAccess } = await import("@/lib/licensing/enforcement");
		const unlicensed = await refuseChangeForAccess(request, access);
		if (unlicensed) return unlicensed;
		return handler(request, caller, context);
	};
}
