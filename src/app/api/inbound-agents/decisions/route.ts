import getMessage from "@/constants/messages";
import { parseReport, writeReports } from "@/lib/platform/inbound-agents/report";
import { inboundKey } from "@/lib/platform/inbound-agents/sdk-auth";
import { INBOUND_LIMITS } from "@/lib/platform/inbound-agents/types";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: inbound agents.
//
// POST /api/inbound-agents/decisions — an SDK verifier (`report`) sends up to
// 100 check results: { "decisions": [result, …] }, each result as the SDK
// returns it plus `at` and, optionally, `route`, `method` and `receiver`.
// They go to the inbound decision log of the API key's own environment.
// Every field is checked; malformed JSON, a bad result or too many results is
// a 400 and nothing is written. Never kept: a passport, a header, a body or a
// route's query string. Bearer API key only; rate limited per key.

const PER_MINUTE = Number(process.env.SHIELD360_INBOUND_DECISIONS_PER_MINUTE) || 300;
const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
	const m = getMessage();
	const ctx = await inboundKey(request, "decisions", PER_MINUTE);
	if (ctx.denied) return ctx.denied;

	let body: unknown;
	try {
		const text = await request.text();
		if (text.length > INBOUND_LIMITS.bodyBytes) return Response.json({ err: m.INBOUND_AGENTS_REPORT_TOO_LARGE }, { status: 413, headers: NO_STORE });
		body = JSON.parse(text);
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	}

	const parsed = parseReport(body);
	if (!parsed.ok) {
		const err = parsed.error === "batch" ? m.INBOUND_AGENTS_REPORT_TOO_MANY(INBOUND_LIMITS.batch) : m.INBOUND_AGENTS_REPORT_INVALID(parsed.error, parsed.index);
		return Response.json({ err }, { status: 400, headers: NO_STORE });
	}

	try {
		const accepted = await writeReports(ctx.tenantId, parsed.reports);
		return Response.json({ accepted }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Inbound agent decisions could not be recorded: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.INBOUND_AGENTS_REPORT_UNAVAILABLE }, { status: 503, headers: NO_STORE });
	}
}
