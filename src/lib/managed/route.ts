import getMessage from "@/constants/messages";
import { currentPrincipal, type Principal } from "@/lib/rbac/permissions";
import { ManagedError } from "@/lib/managed/grants";
import { consoleLog } from "@/utils/log";

// SHIELD: managed services — what the /api/managed routes share.

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The route's [id], when it is one. */
export async function managedRouteId(context: { params?: Record<string, string> | Promise<Record<string, string>> }): Promise<string | null> {
	const params = await context?.params;
	const id = params?.id;
	return typeof id === "string" && ID.test(id) ? id : null;
}

/** The caller and their current organisation, or the refusal to send. */
export async function managedCaller(request: Request): Promise<[Response, null] | [null, Principal & { organisationId: string }]> {
	const principal = await currentPrincipal(request);
	if (!principal?.organisationId) return [Response.json({ err: getMessage().NOT_ORGANISATION_MEMBER }, { status: 403 }), null];
	return [null, principal as Principal & { organisationId: string }];
}

/** A ManagedError as its response; anything else logged and answered as a failure. */
export function managedFailure(err: unknown, what: string): Response {
	if (err instanceof ManagedError) return Response.json({ err: err.message }, { status: err.status });
	consoleLog(`${what}: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
}

/** SHIELD: managed tiers — a body that may be empty: `{}` when it is, the parsed JSON otherwise, or the 400 to send. */
export async function optionalJsonBody(request: Request): Promise<[Response, null] | [null, unknown]> {
	let text = "";
	try {
		text = await request.text();
	} catch {
		return [Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 }), null];
	}
	if (!text.trim()) return [null, {}];
	try {
		return [null, JSON.parse(text)];
	} catch {
		return [Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 }), null];
	}
}

/** SHIELD: managed tiers — the provider's staff member writing, under a current grant; or the 403 to send. */
export async function providerAuthorOf(caller: Principal & { organisationId: string }, refusal: string): Promise<[Response, null] | [null, { userId: string; name: string; providerKey: string; grantId: string | null }]> {
	if (!caller.provider || caller.provider.ended || !caller.provider.key) return [Response.json({ err: refusal }, { status: 403 }), null];
	const { getCurrentUser } = await import("@/lib/session");
	const user = await getCurrentUser().catch(() => null);
	const name = user?.name?.trim() || user?.email || getMessage().MANAGED_FINDING_UNNAMED_AUTHOR;
	return [null, { userId: caller.userId, name, providerKey: caller.provider.key, grantId: caller.provider.grantId }];
}
