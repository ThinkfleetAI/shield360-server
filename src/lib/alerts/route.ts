import getMessage from "@/constants/messages";
import { AlertError, alertScope, type AlertScope } from "@/lib/alerts/scope";
import { consoleLog } from "@/utils/log";

// What every Alerts route does around its own work: place the caller (their
// organisation, project and config), turn an AlertError into its status, and
// never let an unexpected error's text reach the response.
//
// Authorisation is not here: each route wraps its handler in
// withRouteAccess("alerts.read" | "alerts.manage", …) so the check is visible
// in the route itself and covered by the catalog test.

const NO_STORE = { "Cache-Control": "private, no-store" };

export function alertError(err: unknown): Response {
	if (err instanceof AlertError) return Response.json({ err: err.message }, { status: err.status });
	consoleLog(`Alerts request failed: ${err instanceof Error ? err.message.slice(0, 300) : "error"}`);
	return Response.json({ err: getMessage().ALERT_REQUEST_FAILED }, { status: 500 });
}

export async function withAlertScope(request: Request, work: (scope: AlertScope) => Promise<unknown>, status = 200): Promise<Response> {
	try {
		const scope = await alertScope(request);
		return Response.json({ data: await work(scope) }, { status, headers: NO_STORE });
	} catch (err) {
		return alertError(err);
	}
}

/** The request body as JSON, or a 400 saying it is not. */
export async function readJsonBody(request: Request): Promise<[Response | null, unknown]> {
	try {
		return [null, await request.json()];
	} catch {
		return [Response.json({ err: getMessage().ALERT_INVALID_JSON }, { status: 400 }), null];
	}
}

/** The `id` route param, from Next's context (a value or a promise of one). */
export async function routeId(context: { params?: Record<string, string> | Promise<Record<string, string>> }): Promise<string | undefined> {
	const params = await context?.params;
	return params?.id;
}

/**
 * SHIELD: a body that may be left out: none (or one that is not JSON, sent
 * without a JSON content type) reads as null; malformed JSON is a 400.
 */
export async function readOptionalJsonBody(request: Request): Promise<[Response | null, unknown]> {
	try {
		return [null, await request.json()];
	} catch {
		const type = request.headers?.get?.("content-type") || "";
		if (!type.toLowerCase().includes("json")) return [null, null];
		return [Response.json({ err: getMessage().ALERT_INVALID_JSON }, { status: 400 }), null];
	}
}
