import { withRouteAccess } from "@/lib/access/route-access";
import { readWalkState, repoConnectorsFor } from "@/lib/platform/ai-code/run";
import { parseObject } from "@/lib/platform/connectors/pull/secrets";
import { scannerRepoKey } from "@/lib/platform/connectors/scanner/target";
import { aiCodeRequestContext } from "../context";

export const dynamic = "force-dynamic";

// GET /api/ai-code/repos — the repositories this project's connectors point
// at, and when each was last walked. Nothing secret: the token stays on the
// connector.

async function GETHandler(request: Request) {
	const context = await aiCodeRequestContext(request);
	if (context.denied) return context.denied;
	const rows = await repoConnectorsFor(context.projectId!, context.environment!);
	const data = rows.map((row) => ({
		connectorId: row.id,
		name: row.name,
		repoKey: scannerRepoKey(String(parseObject(row.settings).target || "")),
		state: readWalkState(row.metadata),
	}));
	return Response.json({ data });
}

export const GET = withRouteAccess("ai_code.read", GETHandler, { requireDbConfig: true });
