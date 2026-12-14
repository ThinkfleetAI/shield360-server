import getMessage from "@/constants/messages";
import { authenticateCollector, COLLECTOR_TOKEN_HEADER } from "@/lib/platform/collector/enrollment";
import { parseEdgeHeartbeat, recordEdgeHeartbeat } from "@/lib/platform/edge/store";
// SHIELD: identity-aware access — an instance that cannot enforce sign-in on a covered route raises an alert.
import { alertOnSignInGap } from "@/lib/security/rules/sign-in-alert";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/edge/heartbeat — a Shield360 Edge instance reports its
// version, routes (names, whether AI, vendor), health and counters, with its
// own collector token. Only a device enrolled as an Edge instance may; the
// instance is found from the token, never from the body. Names and counts
// only.

const MAX_BODY = 64 * 1024;

export async function POST(request: Request) {
	const m = getMessage();
	const collector = await authenticateCollector(request.headers.get(COLLECTOR_TOKEN_HEADER));
	if (!collector) return Response.json({ err: m.COLLECTOR_TOKEN_REJECTED }, { status: 401 });
	if (collector.kind !== "edge") return Response.json({ err: m.EDGE_HEARTBEAT_NOT_EDGE }, { status: 403 });

	let body: unknown;
	try {
		const text = await request.text();
		if (text.length > MAX_BODY) return Response.json({ err: m.EDGE_HEARTBEAT_MALFORMED }, { status: 413 });
		body = JSON.parse(text);
	} catch {
		return Response.json({ err: m.EDGE_HEARTBEAT_MALFORMED }, { status: 400 });
	}
	const beat = parseEdgeHeartbeat(body);
	if (!beat) return Response.json({ err: m.EDGE_HEARTBEAT_MALFORMED }, { status: 400 });
	if (!(await recordEdgeHeartbeat(collector, beat))) {
		return Response.json({ err: m.EDGE_INSTANCE_NOT_FOUND }, { status: 404 });
	}
	await alertOnSignInGap(collector, beat);
	return Response.json({ ok: true });
}
