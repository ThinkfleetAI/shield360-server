import { withRouteAccess } from "@/lib/access/route-access";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import getMessage from "@/constants/messages";
import { withAnalystScope } from "@/lib/platform/analyst/scope";
import { getLogPatternDigest } from "@/lib/platform/analyst/log-patterns/digest";
import { labelOnDemand } from "@/lib/platform/analyst/log-patterns/on-demand";
import { digestWindowOf } from "@/lib/platform/analyst/log-patterns/types";

export const dynamic = "force-dynamic";

// SHIELD: AI Defense — log patterns in real time.
//   GET  ?minutes=10|60|1440   new and bursting log templates in the caller's
//                              environment, with the analyst's labels (Postgres only)
//   POST { "action": "label" } the analyst labels the environment's pending
//                              templates now (a person asked: on demand), under
//                              the analyst's switch, plan allowance and caps
// The environment is the caller's own (analystScope), never one named by the request.

async function GETHandler(request: Request) {
	const minutes = digestWindowOf(new URL(request.url).searchParams.get("minutes"));
	return withAnalystScope(request, (scope) => getLogPatternDigest(scope, { windowMinutes: minutes }));
}

const malformed = () => Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 });

async function POSTHandler(request: Request) {
	let body: Record<string, unknown> | null;
	try {
		body = (await request.json()) as Record<string, unknown> | null;
	} catch {
		return malformed();
	}
	if (!body || typeof body !== "object" || Array.isArray(body) || body.action !== "label") return malformed();
	return withAnalystScope(request, (scope) => labelOnDemand(scope));
}

export const GET = withRouteAccess("logs.read", GETHandler, { requireDbConfig: true });
export const POST = withRouteAccess("logs.read", withDemoReadOnly(POSTHandler, { ai: true }), { requireDbConfig: true });
