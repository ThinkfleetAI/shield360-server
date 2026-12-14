import getMessage from "@/constants/messages";
import { clientAddress } from "@/lib/ratelimit/client-ip";
import { BLOCK_PERMISSION, environmentsOf, mayBlockIn, type ScopePrincipal } from "./scope";
import type { BlockRow } from "./service";

// SHIELD: block everywhere — what the routes share. The caller is the
// signed-in principal of the current organization; the current environment
// (when one is selected) is the session's, never named by the request.

export const NO_STORE = { "Cache-Control": "private, no-store" };
export const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });
export const fail = (err: string, status: number, extra: Record<string, unknown> = {}) => json({ err, ...extra }, status);

export type BlockCaller = ScopePrincipal & { currentDatabaseConfigId: string | null; callerAddress: string | null };

export async function blockCaller(request: Request): Promise<BlockCaller | Response> {
	const m = getMessage();
	const { currentPrincipal } = await import("@/lib/rbac/permissions");
	const principal = await currentPrincipal(request);
	if (!principal?.organisationId || !principal.userId) return fail(m.UNAUTHORIZED_USER, 401);
	let currentDatabaseConfigId: string | null = null;
	try {
		const { requireCollectorSession } = await import("@/lib/platform/collector/session");
		const [denied, session] = await requireCollectorSession();
		if (!denied && session) currentDatabaseConfigId = session.databaseConfigId;
	} catch {
		currentDatabaseConfigId = null;
	}
	return {
		userId: principal.userId,
		organisationId: principal.organisationId,
		permissions: principal.permissions,
		organisationPermissions: principal.organisationPermissions,
		projectId: principal.projectId,
		currentDatabaseConfigId,
		callerAddress: clientAddress(request.headers) ?? null,
	};
}

export async function readJson(request: Request): Promise<{ ok: true; body: unknown } | { ok: false }> {
	try {
		return { ok: true, body: await request.json() };
	} catch {
		return { ok: false };
	}
}

/**
 * May the caller act on an existing block (see it, undo it, retry it)? Only
 * with the block permission everywhere it reached: from the organization role
 * for an organization-wide block, in each project otherwise.
 */
export async function mayActOnBlock(caller: BlockCaller, row: BlockRow): Promise<boolean> {
	const { allows, grantsInProjects } = await import("@/lib/rbac/permissions");
	if (row.scope === "organization") return allows(caller.organisationPermissions ?? caller.permissions, BLOCK_PERMISSION);
	const environments = await environmentsOf(caller.organisationId, { ids: row.databaseConfigIds });
	if (!environments.length) return allows(caller.organisationPermissions ?? caller.permissions, BLOCK_PERMISSION);
	return mayBlockIn(caller, environments, { allows, grantsInProjects });
}

export async function routeParams(context: unknown): Promise<Record<string, unknown>> {
	return ((await Promise.resolve((context as { params?: unknown })?.params)) ?? {}) as Record<string, unknown>;
}
