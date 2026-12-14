import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { alertError } from "@/lib/alerts/route";
import { externalApiCaller, SERVICE_NAME } from "@/lib/external-apis/caller";
import { readExternalApi } from "@/lib/external-apis/read";
import { isExternalApiRange, normalizeHost } from "@/lib/external-apis/shared";

export const dynamic = "force-dynamic";

// SHIELD: external APIs — one host: calls, errors and latency over time, its
// endpoints, status codes, calling services and the slowest failing and
// successful calls with their traces, in the caller's project.
// GET /api/telemetry/external-apis/detail?host=api.stripe.com&range=1h&service=<app>

const NO_STORE = { "Cache-Control": "private, no-store" };

async function GETHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const host = normalizeHost(params.get("host"));
	const range = params.get("range") ?? "1h";
	const service = params.get("service") || null;
	if (!host || !isExternalApiRange(range) || (service !== null && !SERVICE_NAME.test(service))) {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	}
	try {
		const { caller } = await externalApiCaller(request);
		return Response.json({ data: await readExternalApi(caller, host, { range, service }) }, { headers: NO_STORE });
	} catch (err) {
		return alertError(err);
	}
}

export const GET = withRouteAccess("observability.read", GETHandler);
