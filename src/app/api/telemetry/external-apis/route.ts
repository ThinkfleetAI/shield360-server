import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { alertError } from "@/lib/alerts/route";
import { externalApiCaller, SERVICE_NAME } from "@/lib/external-apis/caller";
import { readExternalApis } from "@/lib/external-apis/read";
import { isExternalApiRange } from "@/lib/external-apis/shared";

export const dynamic = "force-dynamic";

// SHIELD: external APIs — every third-party host the caller's project's
// services called in the range (a day at most): calls, errors, latency,
// status codes, callers and, for a caller who reads costs, an estimated cost.
// GET /api/telemetry/external-apis?range=15m|1h|6h|24h&service=<app>&errors=1

const NO_STORE = { "Cache-Control": "private, no-store" };

async function GETHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const range = params.get("range") ?? "1h";
	const service = params.get("service") || null;
	const errors = params.get("errors");
	if (!isExternalApiRange(range) || (service !== null && !SERVICE_NAME.test(service)) || (errors !== null && errors !== "1" && errors !== "0")) {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	}
	try {
		const { caller } = await externalApiCaller(request);
		const data = await readExternalApis(caller, { range, service, errorsOnly: errors === "1" });
		return Response.json({ data }, { headers: NO_STORE });
	} catch (err) {
		return alertError(err);
	}
}

export const GET = withRouteAccess("observability.read", GETHandler);
