import getMessage from "@/constants/messages";
import { authenticateCollector, COLLECTOR_TOKEN_HEADER } from "@/lib/platform/collector/enrollment";
import { edgeDeviceList } from "@/lib/platform/edge/devices";

export const dynamic = "force-dynamic";

// SHIELD: /api/edge/devices — an Edge instance reads the trusted device
// public keys its environment accepts (GET, with If-None-Match: 304 when
// unchanged), with its own collector token. Only an Edge device may. The
// environment comes from the token, never from the request. Public keys
// only; no user id or label leaves the console.

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
	const m = getMessage();
	const collector = await authenticateCollector(request.headers.get(COLLECTOR_TOKEN_HEADER));
	if (!collector) return Response.json({ err: m.COLLECTOR_TOKEN_REJECTED }, { status: 401 });
	if (collector.kind !== "edge") return Response.json({ err: m.EDGE_HEARTBEAT_NOT_EDGE }, { status: 403 });
	const list = await edgeDeviceList(collector.databaseConfigId);
	const etag = `"${list.version}"`;
	if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers: { ...NO_STORE, ETag: etag } });
	return Response.json(list, { headers: { ...NO_STORE, ETag: etag } });
}
