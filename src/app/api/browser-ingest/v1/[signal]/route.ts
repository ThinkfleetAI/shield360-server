import { browserIngest, browserPreflight } from "@/lib/platform/browser-rum/ingest";
import { consoleLog } from "@/utils/log";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: browser monitoring (RUM) — POST /api/browser-ingest/v1/{traces,logs}?key=<public browser key>
//
// Public: called by the Web SDK from customers' pages, with a public browser
// key whose origin allow-list the Origin header must match. No session is
// read and a secret API key is refused. See lib/platform/browser-rum/ingest.ts.

type Context = { params: Promise<{ signal: string }> | { signal: string } };

async function OPTIONSRoute(request: Request, context: Context) {
	const { signal } = await context.params;
	return browserPreflight(request, signal);
}

async function POSTRoute(request: Request, context: Context) {
	const { signal } = await context.params;
	try {
		return await browserIngest(request, signal);
	} catch (err) {
		consoleLog(`Browser ingest failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ error: "unavailable" }, { status: 503, headers: { "Retry-After": "5", "Cache-Control": "no-store" } });
	}
}

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const OPTIONS = withResolvedParams(OPTIONSRoute);

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const POST = withResolvedParams(POSTRoute);
