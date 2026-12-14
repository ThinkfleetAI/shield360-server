import getMessage from "@/constants/messages";
import { authenticateCollector, COLLECTOR_TOKEN_HEADER } from "@/lib/platform/collector/enrollment";
import { listFlaggedClients, parseFlaggedReport, recordFlaggedClients } from "@/lib/platform/edge/flagged-clients";

export const dynamic = "force-dynamic";

// SHIELD: /api/edge/flagged-clients — an Edge instance reports clients that
// touched a decoy (POST) and reads its environment's list (GET), with its own
// collector token. Only an Edge device may. The environment comes from the
// token, never from the request.

const MAX_BODY = 64 * 1024;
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
	return Response.json({ clients: await listFlaggedClients(collector.databaseConfigId) }, { headers: NO_STORE });
}

export async function POST(request: Request) {
	const m = getMessage();
	const { collector, refused } = await edgeOf(request);
	if (refused) return refused;
	let body: unknown;
	try {
		const text = await request.text();
		if (text.length > MAX_BODY) return Response.json({ err: m.EDGE_FLAGGED_MALFORMED }, { status: 413 });
		body = JSON.parse(text);
	} catch {
		return Response.json({ err: m.EDGE_FLAGGED_MALFORMED }, { status: 400 });
	}
	const clients = parseFlaggedReport(body);
	if (!clients) return Response.json({ err: m.EDGE_FLAGGED_MALFORMED }, { status: 400 });
	await recordFlaggedClients(collector.databaseConfigId, clients);
	return Response.json({ clients: await listFlaggedClients(collector.databaseConfigId) }, { headers: NO_STORE });
}
