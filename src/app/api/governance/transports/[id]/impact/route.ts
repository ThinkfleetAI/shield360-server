import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { transportCaller } from "@/lib/platform/governance/transports/caller";
import { transportImpact } from "@/lib/platform/governance/transports/impact";
import { getTransport } from "@/lib/platform/governance/transports/records";
import { isTransportId } from "@/lib/platform/governance/transports/types";
import { consoleLog } from "@/utils/log";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/governance/transports/<id>/impact — what a transport
// touches in its target environment, read live: the services and API keys
// using each prompt or model, what an approved-model change would cost or
// save over a month at the last 7 days' calls, the latest evaluation of a
// prompt version, and how many computers a policy change reaches. Reads
// telemetry and costs, so it is not open to Auditors (lib/auditor/policy.ts
// lists the transport itself, not this).

type Context = { params?: { id?: string } | Promise<{ id?: string }> };

async function GETHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = (await context?.params)?.id;
	if (!isTransportId(id)) return Response.json({ err: m.TRANSPORT_INVALID_ID }, { status: 400 });
	const [denied, caller] = await transportCaller(request);
	if (denied) return denied;
	if (caller.auditor) return Response.json({ err: m.TRANSPORT_NOT_FOUND }, { status: 404 });
	try {
		const detail = await getTransport(caller.scope, id);
		if (!detail) return Response.json({ err: m.TRANSPORT_NOT_FOUND }, { status: 404 });
		return Response.json({ data: { impact: await transportImpact(detail) } }, { headers: { "Cache-Control": "private, no-store" } });
	} catch (err) {
		consoleLog(`Transport impact could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withResolvedParams(withRouteAccess("transports.read", GETHandler, { requireDbConfig: true }));
