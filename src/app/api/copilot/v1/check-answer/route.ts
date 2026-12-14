import getMessage from "@/constants/messages";
import { checkAnswer, CHECK_LIMITS, parseCheckInput } from "@/lib/platform/copilot/check-answer";
import { copilotRoute, jsonObject } from "@/lib/platform/copilot/route";

export const dynamic = "force-dynamic";

// POST /api/copilot/v1/check-answer — SHIELD: "Check this answer". Whether
// each sentence of an answer is supported by the sources sent with it.
// Neither the answer nor the sources are stored or logged; the audit record
// holds the verdict and counts.

const MAX_BODY = CHECK_LIMITS.answer * 2 + CHECK_LIMITS.sources * CHECK_LIMITS.source * 2 + 16_384;

export const POST = copilotRoute("copilot.check_answer", "access", async ({ request }) => {
	const m = getMessage();
	const body = await jsonObject(request, MAX_BODY);
	if (!body) return { status: 400, body: { err: m.MALFORMED_INPUTS } };
	const [err, input] = parseCheckInput(body);
	if (err || !input) return { status: 400, body: { err } };
	const result = checkAnswer(input);
	return { status: 200, body: result, audit: { verdict: result.verdict, claims: result.claims.length, sources: input.sources.length } };
});
