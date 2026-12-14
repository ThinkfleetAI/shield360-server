import getMessage from "@/constants/messages";
import { isValidSignalRequest } from "@/helpers/server/signal-auth";
import { parseMatchBatch, recordSpanMatches, SpanMatchError } from "@/lib/alerts/span-rules/record";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/internal/alerts/span-matches — the bundled collector's
// shield360enrich processor reports spans that matched single-span rules.
//
//   request   { matches: [{ ruleId, databaseConfigId, group, count, value, traceId, spanId }] }   at most 100
//   response  200 { accepted, rejected, limited }
//             400 malformed JSON or batch; 403 bad or missing secret; 413 too large
//
// A match is raised only when its rule is an enabled span rule of the named
// database config, that config belongs to the rule's project, and the config
// is the bundled collector's own; anything else is counted as rejected and
// raises nothing. Authenticated by SHIELD360_SIGNAL_SECRET (constant time).

const MAX_BODY_BYTES = 256 * 1024;

export async function POST(request: Request) {
	const m = getMessage();
	if (!isValidSignalRequest(request)) return Response.json({ err: m.SPAN_SIGNAL_FORBIDDEN }, { status: 403 });

	const declared = Number(request.headers.get("content-length") || 0);
	if (declared > MAX_BODY_BYTES) return Response.json({ err: m.SPAN_SIGNAL_INVALID_BODY }, { status: 413 });
	let body: unknown;
	try {
		const text = await request.text();
		if (text.length > MAX_BODY_BYTES) return Response.json({ err: m.SPAN_SIGNAL_INVALID_BODY }, { status: 413 });
		body = JSON.parse(text);
	} catch {
		return Response.json({ err: m.SPAN_SIGNAL_INVALID_JSON }, { status: 400 });
	}

	try {
		const matches = parseMatchBatch(body);
		return Response.json(await recordSpanMatches(matches, "collector"));
	} catch (err) {
		if (err instanceof SpanMatchError) return Response.json({ err: err.message }, { status: err.status });
		consoleLog(`Span rule matches could not be recorded: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.SPAN_SIGNAL_FAILED }, { status: 500 });
	}
}
