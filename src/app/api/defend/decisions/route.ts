import getMessage from "@/constants/messages";
import { moduleJobGate } from "@/lib/modules/jobs";
import { edgeDecisionsVersion, EDGE_DECISIONS_EVERY_SECONDS } from "@/lib/platform/response-rules/delivery";
import { defendKey, NO_STORE } from "@/lib/security/defend/http";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: Defend — the decisions feed. GET /api/defend/decisions returns
// { version, everySeconds }: the version of the environment's access lists
// (response-rule blocks and challenges, trap blocks, "Block this IP"), the
// same value Edge's decisions refresh reads. A Defend SDK checks it every few
// seconds and reads its signed policy again only when it differs from the
// policy's listsVersion. Cheap: cached per server (delivery-cache), ETag 304.
// Bearer project API key only.

const PER_MINUTE = Number(process.env.SHIELD360_DEFEND_DECISIONS_PER_MINUTE) || 6000;

export async function GET(request: Request) {
	const ctx = await defendKey(request, "decisions", PER_MINUTE);
	if (ctx.denied) return ctx.denied;
	try {
		const managed = await moduleJobGate("security").allowsConfig(ctx.tenantId);
		const version = managed ? await edgeDecisionsVersion(ctx.tenantId) : "";
		const etag = `"${version || "none"}"`;
		const headers = { "Cache-Control": "private, no-cache", ETag: etag };
		if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
		return Response.json({ version, everySeconds: EDGE_DECISIONS_EVERY_SECONDS }, { headers });
	} catch (err) {
		consoleLog(`Defend decisions unavailable: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: getMessage().DEFEND_POLICY_UNAVAILABLE }, { status: 503, headers: NO_STORE });
	}
}
