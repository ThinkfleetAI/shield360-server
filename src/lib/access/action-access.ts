/**
 * The shared half of the neutral access wrappers (memory, scanner,
 * governance): an action names a catalog permission, and the caller's role
 * (the project role where one applies) has to grant it before the handler
 * runs. Same pattern as connector-route.ts.
 */
import { requireRouteAccess } from "@/lib/access/route-access";
import { guardLicensedChange } from "@/lib/licensing/enforcement";

type RouteHandler = (request: any, context: any) => Promise<Response> | Response;

/**
 * Wraps a route handler: the role check (requireRouteAccess also checks the
 * organization, the managed-provider declaration and the module gate), then
 * the self-hosted licence check for `licenceAction`, then the handler.
 */
export function withActionAccess<THandler>(key: string, licenceAction: string, handler: THandler): THandler {
	const licensed = guardLicensedChange(licenceAction, handler) as unknown as RouteHandler;
	const wrapped = async (request: Request, context: any) => {
		const denied = await requireRouteAccess(key, request);
		if (denied) return denied;
		return licensed(request, context);
	};
	return wrapped as unknown as THandler;
}

/** Thrown by a library caller's check (Rex tools) when the role does not allow the action. */
export class ActionAccessDenied extends Error {
	readonly status: number;
	constructor(message: string, status: number) {
		super(message);
		this.name = "ActionAccessDenied";
		this.status = status;
	}
}

/** For library callers that do not go through an HTTP wrapper: throws when refused. */
export async function requireActionAccess(key: string): Promise<void> {
	const denied = await requireRouteAccess(key);
	if (!denied) return;
	let message = "This is not available.";
	try {
		const body = (await denied.clone().json()) as { err?: unknown };
		if (typeof body?.err === "string") message = body.err;
	} catch {
		// Keep the plain refusal.
	}
	throw new ActionAccessDenied(message, denied.status);
}
