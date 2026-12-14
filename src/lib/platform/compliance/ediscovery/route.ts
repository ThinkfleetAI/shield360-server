import getMessage from "@/constants/messages";
import { ediscoveryActor, openCase, type EdiscoveryActor, type OpenedCase } from "@/lib/platform/compliance/ediscovery/access";
import { consoleLog } from "@/utils/log";

// SHIELD: eDiscovery — what every eDiscovery route does first: find the
// signed-in person and their environment, then the case they named. The
// permission itself is checked by the route's wrapper (withRouteAccess).

type Params = { id?: string; setId?: string };
export type CaseContext = { params?: Params | Promise<Params> };

export async function paramsOf(context: CaseContext | undefined): Promise<Params> {
	return ((await context?.params) || {}) as Params;
}

/** The actor and case, or the response that refuses them. */
export async function resolveCase(request: Request, context: CaseContext | undefined): Promise<[Response, null, null] | [null, EdiscoveryActor, OpenedCase]> {
	const m = getMessage();
	const actor = await ediscoveryActor(request);
	if (!actor) return [Response.json({ err: m.EDISCOVERY_FORBIDDEN }, { status: 403 }), null, null];
	const { id } = await paramsOf(context);
	const c = await openCase(actor, id);
	if (!c) return [Response.json({ err: m.EDISCOVERY_CASE_NOT_FOUND }, { status: 404 }), null, null];
	return [null, actor, c];
}

const CONFLICTS = new Set(["case_closed", "hold_in_other_case", "set_full"]);
const NOT_FOUND = new Set(["hold_not_found", "member_not_found", "set_not_found", "search_not_found"]);

/** A refusal from the eDiscovery library, in the reader's words. */
export function refusal(code: string): Response {
	const status = CONFLICTS.has(code) ? 409 : NOT_FOUND.has(code) ? 404 : 400;
	return Response.json({ err: getMessage().EDISCOVERY_ERROR(code), code }, { status });
}

export function failed(what: string, err: unknown): Response {
	consoleLog(`eDiscovery: ${what} failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
}
