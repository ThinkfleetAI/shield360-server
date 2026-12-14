import getMessage from "@/constants/messages";
import { isValidId, type InputError } from "./model";

// SHIELD: external firewalls — what the routes share. Attaching a firewall,
// its credentials and the environments it serves are the organization's, so
// every route checks the organization role alone (organisationWide):
// reading needs collector.read, changing needs collector.manage, the same
// permission Edge's blocking and firewall settings need.

export const FIREWALL_READ = "collector.read";
export const FIREWALL_MANAGE = "collector.manage";
export const NO_STORE = { "Cache-Control": "private, no-store" };

export const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });
export const fail = (err: string, status: number, extra: Record<string, unknown> = {}) => json({ err, ...extra }, status);

/** The organization of the signed-in caller (the route has checked the permission already). */
export async function callerOrganisation(request: Request): Promise<{ organisationId: string; userId: string } | Response> {
	const { currentPrincipal } = await import("@/lib/rbac/permissions");
	const principal = await currentPrincipal(request);
	if (!principal?.organisationId) return fail(getMessage().UNAUTHORIZED_USER, 401);
	return { organisationId: principal.organisationId, userId: principal.userId ?? "" };
}

export async function canManageFirewalls(request: Request): Promise<boolean> {
	const { hasOrganisationWidePermission } = await import("@/lib/rbac/permissions");
	return hasOrganisationWidePermission(FIREWALL_MANAGE, request).catch(() => false);
}

export async function readJson(request: Request): Promise<{ ok: true; body: unknown } | { ok: false; response: Response }> {
	try {
		return { ok: true, body: await request.json() };
	} catch {
		return { ok: false, response: fail(getMessage().MALFORMED_INPUTS, 400) };
	}
}

export async function idParam(context: { params?: unknown }): Promise<string | null> {
	const params = (await Promise.resolve(context?.params)) as { id?: unknown } | undefined;
	return isValidId(params?.id) ? (params!.id as string) : null;
}

export function inputError(error: InputError) {
	return fail(getMessage().EXTFW_INPUT_ERROR(error.field, error.problem), 400, { field: error.field, problem: error.problem });
}
