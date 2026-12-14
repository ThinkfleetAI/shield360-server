import { issueChallenge } from "@/lib/platform/bot-check/challenge";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: Shield360 Bot Check — GET /api/bot-check/challenge?sitekey=<public key>.
//
// Public: no session needed, open to any origin with no credentials, so a
// sandboxed frame (Origin: null) can call it, called by the widget from the
// customer's page. `hostname` is the page's own claim, read only when the
// browser cannot say. The Shield360-Agent header is allowed so an agent can
// present its passport. Rate limited per address; nothing is stored.

const CORS = {
	"Access-Control-Allow-Origin": "*",
	"Access-Control-Allow-Methods": "GET, OPTIONS",
	"Access-Control-Allow-Headers": "Shield360-Agent",
	"Access-Control-Max-Age": "600",
};

export function OPTIONS() {
	return new Response(null, { status: 204, headers: CORS });
}

export async function GET(request: Request) {
	const headers = { ...CORS, "Cache-Control": "no-store" };
	try {
		const answer = await issueChallenge(request);
		return Response.json(answer.body, { status: answer.status, headers: answer.retryAfter ? { ...headers, "Retry-After": String(answer.retryAfter) } : headers });
	} catch (err) {
		consoleLog(`Bot check challenge failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ error: "internal-error" }, { status: 500, headers });
	}
}
