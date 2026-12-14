import getMessage from "@/constants/messages";
import { currentPrincipal, type Principal } from "@/lib/rbac/permissions";
import { changeControlErrorResponse } from "./store";

// SHIELD: change control — what the change-control routes share: the caller
// and their organisation (always the current one, never one named in the
// request), the route's id, a JSON body read safely, and errors as responses.

export type Viewer = Principal & { organisationId: string };

export async function viewerOf(request: Request): Promise<[Response, null] | [null, Viewer]> {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal) return [Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401 }), null];
	if (!principal.organisationId) return [Response.json({ err: m.NO_ORGANISATION_SELECTED }, { status: 403 }), null];
	return [null, principal as Viewer];
}

export async function routeId(context: { params?: Record<string, string> | Promise<Record<string, string>> }): Promise<string> {
	const params = await context?.params;
	return String(params?.id ?? "");
}

/** The body as a JSON object; no body is {}. A 400 for anything else. */
export async function readObjectBody(request: Request): Promise<[Response, null] | [null, Record<string, unknown>]> {
	const text = await request.text().catch(() => "");
	if (!text.trim()) return [null, {}];
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		return [Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 }), null];
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) return [Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 }), null];
	return [null, body as Record<string, unknown>];
}

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function answer(work: () => Promise<unknown>): Promise<Response> {
	try {
		const result = await work();
		if (result instanceof Response) return result;
		return Response.json(result, { headers: NO_STORE });
	} catch (err) {
		return changeControlErrorResponse(err);
	}
}
