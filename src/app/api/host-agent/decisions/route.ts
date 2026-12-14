import getMessage from "@/constants/messages";
import { authenticateCollectorCached } from "@/lib/platform/edge/edge-auth-cache";
import { hostCaller, json } from "@/lib/platform/host-agent/http";
import { hostDecisions, hostOf } from "@/lib/platform/host-agent/store";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/host-agent/decisions — every few seconds, what this host
// must enforce: the environment's active single-address blocks (block
// everywhere, from any layer or person) and the actions people asked of this
// host. With the version it holds in If-None-Match the answer is 304 while
// nothing changed. Any failure is an error status, never an empty list: the
// host keeps what it has.

const MAX_TAG = 128;

export async function GET(request: Request) {
	const m = getMessage();
	const caller = await hostCaller(request, authenticateCollectorCached);
	if (caller instanceof Response) return caller;
	try {
		const host = await hostOf(caller);
		const d = await hostDecisions(host);
		const etag = `"${d.version}"`;
		const headers = { ETag: etag, "Cache-Control": "private, no-cache" };
		const held = request.headers.get("if-none-match");
		if (held && held.length <= MAX_TAG && held.split(",").some((t) => t.trim().replace(/^W\//, "") === etag)) return new Response(null, { status: 304, headers });
		return json(d, 200, headers);
	} catch {
		return json({ err: m.OPERATION_FAILED }, 500);
	}
}
