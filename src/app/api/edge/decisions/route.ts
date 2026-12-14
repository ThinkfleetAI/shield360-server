import getMessage from "@/constants/messages";
import { COLLECTOR_TOKEN_HEADER } from "@/lib/platform/collector/enrollment";
import { authenticateCollectorCached } from "@/lib/platform/edge/edge-auth-cache";
import { EDGE_DECISIONS_EVERY_SECONDS, edgeDecisionsVersion } from "@/lib/platform/response-rules/delivery";
import asaw from "@/utils/asaw";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/edge/decisions — the version of an Edge instance's access
// lists (lib/platform/response-rules/delivery.ts), asked every few seconds
// with the instance's own collector token. Only an Edge device may; the
// environment comes from the token, never from the request. With the version
// it holds in If-None-Match the answer is 304 while nothing changed. Any
// failure is an error status, never an empty answer: Edge then keeps the
// lists it has.

const MAX_TAG = 128;

export async function GET(request: Request) {
	const m = getMessage();
	const collector = await authenticateCollectorCached(request.headers.get(COLLECTOR_TOKEN_HEADER));
	if (!collector) return Response.json({ err: m.COLLECTOR_TOKEN_REJECTED }, { status: 401 });
	if (collector.kind !== "edge") return Response.json({ err: m.EDGE_HEARTBEAT_NOT_EDGE }, { status: 403 });
	const [err, version] = await asaw(edgeDecisionsVersion(collector.databaseConfigId));
	if (err || typeof version !== "string") return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	const etag = `"${version}"`;
	const headers = { ETag: etag, "Cache-Control": "private, no-cache" };
	const held = request.headers.get("if-none-match");
	if (held && held.length <= MAX_TAG && held.split(",").some((t) => t.trim().replace(/^W\//, "") === etag)) {
		return new Response(null, { status: 304, headers });
	}
	return Response.json({ version, everySeconds: EDGE_DECISIONS_EVERY_SECONDS }, { headers });
}
