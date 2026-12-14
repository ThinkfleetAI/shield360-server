// SHIELD: NAIC AIS Program — what the routes share: the caller and their
// organisation (always the current one, never one named in the request), the
// route's id, a JSON body read safely (malformed: 400), refusals and errors
// as responses. The permission itself is checked by withRouteAccess on each
// route; these only resolve who is asking.

import getMessage from "@/constants/messages";
import { allowsOrganisationWide, currentPrincipal, type Principal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";
import type { Refusal } from "./store";
import { isRecordId } from "./types";

/** Reading the program, and changing it. Existing keys: no new permission. */
export const AIS_READ_ACCESS = "compliance.read";
export const AIS_MANAGE_ACCESS = "compliance.soa.manage";
/** Linking a management review to a governance body changes the review. */
export const AIS_REVIEWS_ACCESS = "compliance.reviews.manage";

export const ROUTE_OPTIONS = { organisationWide: true } as const;

export type Viewer = Principal & { organisationId: string };

export async function viewerOf(request: Request): Promise<[Response, null] | [null, Viewer]> {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal) return [Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401 }), null];
	if (!principal.organisationId) return [Response.json({ err: m.NO_ORGANISATION_SELECTED }, { status: 403 }), null];
	return [null, principal as Viewer];
}

/** The user who made a change; null for an API key. */
export const actorOf = (viewer: Viewer) => (viewer.kind === "user" ? viewer.userId : null);

export const canManage = (viewer: Viewer) => allowsOrganisationWide(viewer, AIS_MANAGE_ACCESS);

/** The route's [id], when it is a record id; null otherwise. */
export async function routeId(context: { params?: Record<string, string> | Promise<Record<string, string>> }, key = "id"): Promise<string | null> {
	const params = await context?.params;
	const id = params?.[key];
	return isRecordId(id) ? id : null;
}

/** The body as a JSON object; no body is {}. A 400 for anything else. */
export async function readObjectBody(request: Request): Promise<[Response, null] | [null, Record<string, unknown>]> {
	const m = getMessage();
	const text = await request.text().catch(() => "");
	if (!text.trim()) return [null, {}];
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		return [Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 }), null];
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) return [Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 }), null];
	return [null, body as Record<string, unknown>];
}

export const NO_STORE = { "Cache-Control": "private, no-store" };

export const badRequest = (err: string) => Response.json({ err }, { status: 400 });
export const refused = (r: Refusal) => Response.json({ err: r.err }, { status: r.status });
export const notFound = (err: string) => Response.json({ err }, { status: 404 });

/** Runs the route's work; an unexpected error is logged (message only) and answered 500. */
export async function answer(what: string, work: () => Promise<Response>): Promise<Response> {
	try {
		return await work();
	} catch (err) {
		consoleLog(`AIS program ${what} failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
	}
}
