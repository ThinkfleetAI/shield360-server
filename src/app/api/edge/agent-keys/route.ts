import getMessage from "@/constants/messages";
import { authenticateCollector, COLLECTOR_TOKEN_HEADER } from "@/lib/platform/collector/enrollment";
import { edgeKeyList, recordModelKeysUsed } from "@/lib/platform/agent-keys/keys";

export const dynamic = "force-dynamic";

// SHIELD: /api/edge/agent-keys — an Edge instance reads the agent model keys
// its environment accepts (GET, with If-None-Match: 304 when unchanged) and
// says which it saw used (POST { used: [ids] }), with its own collector
// token. Only an Edge device may. The environment comes from the token,
// never from the request. Keys are sent as sha256 hashes only.

const MAX_BODY = 256 * 1024;
const NO_STORE = { "Cache-Control": "private, no-store" };

async function edgeOf(request: Request) {
	const m = getMessage();
	const collector = await authenticateCollector(request.headers.get(COLLECTOR_TOKEN_HEADER));
	if (!collector) return { refused: Response.json({ err: m.COLLECTOR_TOKEN_REJECTED }, { status: 401 }) };
	if (collector.kind !== "edge") return { refused: Response.json({ err: m.EDGE_HEARTBEAT_NOT_EDGE }, { status: 403 }) };
	return { collector };
}

export async function GET(request: Request) {
	const { collector, refused } = await edgeOf(request);
	if (refused) return refused;
	const list = await edgeKeyList(collector.databaseConfigId);
	const etag = `"${list.version}"`;
	if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers: { ...NO_STORE, ETag: etag } });
	return Response.json(list, { headers: { ...NO_STORE, ETag: etag } });
}

export async function POST(request: Request) {
	const m = getMessage();
	const { collector, refused } = await edgeOf(request);
	if (refused) return refused;
	let body: unknown;
	try {
		const text = await request.text();
		if (text.length > MAX_BODY) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 413 });
		body = JSON.parse(text);
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	if (!body || typeof body !== "object" || !Array.isArray((body as { used?: unknown }).used)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const updated = await recordModelKeysUsed(collector.databaseConfigId, (body as { used: unknown[] }).used);
	return Response.json({ updated }, { headers: NO_STORE });
}
