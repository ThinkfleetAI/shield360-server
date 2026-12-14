import getMessage from "@/constants/messages";
import { isValidSignalRequest } from "@/helpers/server/signal-auth";
import { collectorSpanRules } from "@/lib/alerts/span-rules/record";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/internal/alerts/span-rules — the bundled collector's
// shield360enrich processor asks which single-span alert rules to check.
//
//   response  200 { version, rules: [{ id, databaseConfigId, conditions, groupBy }], limits }
//             304 when If-None-Match carries the current version
//
// Only the rules of the database configs whose database the bundled collector
// writes to (lib/platform/collector/bundled.ts): a collector never learns
// another tenant's rules. Authenticated by SHIELD360_SIGNAL_SECRET in the
// x-shield360-signal-secret header, compared in constant time; 403 without it
// or when no secret is configured. Asked every ~10 seconds, so it reads two
// small tables and nothing else.

export async function GET(request: Request) {
	const m = getMessage();
	if (!isValidSignalRequest(request)) return Response.json({ err: m.SPAN_SIGNAL_FORBIDDEN }, { status: 403 });
	try {
		const body = await collectorSpanRules();
		const etag = `"${body.version}"`;
		const headers = { ETag: etag, "Cache-Control": "private, no-store" };
		const match = request.headers.get("if-none-match");
		if (match && match.split(",").some((v) => v.trim() === etag)) return new Response(null, { status: 304, headers });
		return Response.json(body, { headers });
	} catch (err) {
		consoleLog(`Span rules could not be listed for the collector: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.SPAN_SIGNAL_FAILED }, { status: 500 });
	}
}
