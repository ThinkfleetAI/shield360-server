import getMessage from "@/constants/messages";
// A session request carries no config of its own: resolve the caller's current one (failing closed).
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { withRouteAccess } from "@/lib/access/route-access";
import { feedbackForTrace } from "@/lib/platform/feedback/read";
import { consoleLog } from "@/utils/log";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: user feedback on one trace, comments included as they were kept
// (only when the organisation stores free text). Comments are an end user's
// own words, so this asks for the permission to read request contents.

const TRACE_ID = /^[0-9a-fA-F]{32}$/;

async function GETHandler(request: Request, context: { params?: { traceId?: string } }) {
	const m = getMessage();
	const [authErr, tenantId] = await resolveCollectorTenant(request);
	if (authErr || !tenantId) return Response.json({ err: authErr || m.UNAUTHORIZED_USER }, { status: 401 });
	const traceId = String(context?.params?.traceId || "");
	if (!TRACE_ID.test(traceId)) return Response.json({ err: m.FEEDBACK_INVALID("traceId") }, { status: 400 });
	try {
		return Response.json({ feedback: await feedbackForTrace(tenantId, traceId) });
	} catch (err) {
		consoleLog(`Trace feedback could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.FEEDBACK_READ_UNAVAILABLE }, { status: 503 });
	}
}

export const GET = withResolvedParams(withRouteAccess("traces.read", GETHandler, { requireDbConfig: true }));
