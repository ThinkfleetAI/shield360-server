import getMessage from "@/constants/messages";
import { ChargebackError, chargebackCaller, type ChargebackCaller } from "@/lib/platform/finance/chargeback/store";
import { consoleLog } from "@/utils/log";

// SHIELD: chargeback — what every Chargeback route does around its own work:
// place the caller in their organisation, turn a ChargebackError into its
// status, and never let an unexpected error's text reach the response.
// Authorisation is each route's withRouteAccess("costs.read" | "costs.manage",
// …, { organisationWide: true }): cost centres span the organisation's
// projects, so only the organisation role counts.

const NO_STORE = { "Cache-Control": "private, no-store" };

export function chargebackError(err: unknown): Response {
	if (err instanceof ChargebackError) return Response.json({ err: err.message }, { status: err.status });
	consoleLog(`Chargeback request failed: ${err instanceof Error ? err.message.slice(0, 300) : "error"}`);
	return Response.json({ err: getMessage().CHARGEBACK_REQUEST_FAILED }, { status: 500 });
}

export async function withChargebackCaller(request: Request, work: (caller: ChargebackCaller) => Promise<unknown>, status = 200): Promise<Response> {
	try {
		const caller = await chargebackCaller(request);
		return Response.json({ data: await work(caller) }, { status, headers: NO_STORE });
	} catch (err) {
		return chargebackError(err);
	}
}

export async function readChargebackJson(request: Request): Promise<[Response | null, unknown]> {
	try {
		return [null, await request.json()];
	} catch {
		return [Response.json({ err: getMessage().CHARGEBACK_INVALID_JSON }, { status: 400 }), null];
	}
}

export async function paramId(context: { params?: Record<string, string> | Promise<Record<string, string>> }): Promise<string | undefined> {
	const params = await context?.params;
	return params?.id;
}
