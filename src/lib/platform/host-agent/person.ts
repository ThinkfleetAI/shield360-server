import getMessage from "@/constants/messages";
import { PolicyError, policyScope } from "@/lib/platform/sequence-policies/scope";
import { NO_STORE } from "./http";

// SHIELD: host agent — what the person-facing routes share. The environment is
// the caller's current one (checked to belong to their organization by
// policyScope); nothing in the request names one.

export type PersonScope = { organisationId: string; projectId: string; databaseConfigId: string; userId: string };

export async function personScope(request: Request): Promise<PersonScope | Response> {
	const m = getMessage();
	try {
		const s = await policyScope(request);
		const { currentPrincipal } = await import("@/lib/rbac/permissions");
		const principal = await currentPrincipal(request);
		if (!principal?.userId) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401, headers: NO_STORE });
		return { organisationId: s.organisationId, projectId: s.projectId, databaseConfigId: s.databaseConfigId, userId: principal.userId };
	} catch (err) {
		if (err instanceof PolicyError) return Response.json({ err: err.message }, { status: err.status, headers: NO_STORE });
		throw err;
	}
}

export async function routeParams(context: unknown): Promise<Record<string, unknown>> {
	return ((await Promise.resolve((context as { params?: unknown })?.params)) ?? {}) as Record<string, unknown>;
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;
export const isId = (v: unknown): v is string => typeof v === "string" && ID.test(v);
