import getMessage from "@/constants/messages";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { etagMatches, rulesFeed } from "@/lib/platform/flags/rules";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: feature flags — GET /api/flags/rules, for SDKs.
//
// Authenticated with the environment's API key (Bearer), like the SDK prompt
// and vault routes: the middleware verifies the key and names its database
// config, and resolveRequestAuth checks the key again. A session is refused:
// the answer is the key's own environment and nothing else. The SDK polls,
// sending back the ETag; an unchanged environment answers 304 with no body.

export async function GET(request: Request) {
	const m = getMessage();
	const [authErr, auth] = await resolveRequestAuth(request);
	if (authErr || !auth || auth.via !== "apiKey" || !auth.databaseConfigId) {
		return Response.json({ err: m.FLAG_RULES_API_KEY_REQUIRED }, { status: 401 });
	}
	try {
		const { feed, etag } = await rulesFeed(auth.databaseConfigId);
		const headers = { ETag: etag, "Cache-Control": "private, no-cache" };
		if (etagMatches(request.headers.get("if-none-match"), etag)) return new Response(null, { status: 304, headers });
		return Response.json(feed, { headers });
	} catch (err) {
		consoleLog(`Feature flag rules request failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.FLAG_REQUEST_FAILED }, { status: 500 });
	}
}
