import getMessage from "@/constants/messages";
import { getVerifiedApiKey } from "@/helpers/server/api-key-binding";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { FEEDBACK_LIMITS, parseFeedback } from "@/lib/platform/feedback/model";
import { recordFeedback } from "@/lib/platform/feedback/store";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: user feedback.
//
// POST /api/feedback — an application (the SDKs' `feedback`) reports what one
// of its users thought of an AI response:
//
//   { traceId, spanId?, score: 1 | -1 | 1..5, scale?: "thumbs" | "stars",
//     comment?, userId?, tenantId?, metadata?, app?, release?, feedbackId? }
//
// Server side only: the environment's API key as a Bearer token, the same key
// the SDK exports telemetry with. Middleware verifies the key and binds its
// database config; here the key is looked up again and must name that same
// config, which is the tenant — nothing in the body can name another. There is
// no browser path: a public key in a web page would let anyone rate anything.
// Ids and lengths are checked and malformed JSON is a 400. What is kept is
// decided by the organisation's Data retention setting (feedback/store.ts).

const PER_MINUTE = Number(process.env.SHIELD360_FEEDBACK_PER_MINUTE) || 600;
const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
	const m = getMessage();
	const key = await getVerifiedApiKey(request);
	if (!key?.id || !isValidTenantId(key.databaseConfigId)) {
		return Response.json({ err: m.NO_API_KEY }, { status: 401, headers: NO_STORE });
	}

	const limit = await getLimiter().consume(`feedback:${key.id}`, PER_MINUTE, 60_000);
	if (!limit.allowed) {
		return Response.json(
			{ err: m.FEEDBACK_RATE_LIMITED },
			{ status: 429, headers: { ...NO_STORE, "Retry-After": String(Math.max(1, Math.ceil(limit.resetMs / 1000))) } }
		);
	}

	let body: unknown;
	try {
		const text = await request.text();
		if (text.length > FEEDBACK_LIMITS.bodyBytes) return Response.json({ err: m.FEEDBACK_TOO_LARGE }, { status: 413, headers: NO_STORE });
		body = JSON.parse(text);
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	}

	const parsed = parseFeedback(body);
	if (!parsed.ok) return Response.json({ err: m.FEEDBACK_INVALID(parsed.field) }, { status: 400, headers: NO_STORE });

	try {
		const { id, commentKept } = await recordFeedback(key.databaseConfigId, parsed.value);
		return Response.json({ id, commentKept }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Feedback could not be recorded: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.FEEDBACK_UNAVAILABLE }, { status: 503, headers: NO_STORE });
	}
}
