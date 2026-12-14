import getMessage from "@/constants/messages";
import { recordAuditEvent } from "@/lib/audit/route";
import { withAddinAccess, type AddinCaller } from "@/lib/platform/office-addin/access";
import { MAX_CHECK_CHARS, evaluationModelFor, runContentCheck } from "@/lib/platform/office-addin/check";
import { approvedSources } from "@/lib/platform/office-addin/contexts";
import { parseHost } from "@/lib/platform/office-addin/sessions";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: Shield360 for Microsoft 365 — "Check this content".
//
// POST /api/office-addin/check { text, host }
//   Lists the claims in the text and judges each against the environment's
//   approved company sources (Context hub entries tagged approved-source), or
//   against established public knowledge when there are none, with the
//   environment's own evaluation model. Returns the claims with a verdict and
//   reason each. An AI check: the add-in says so, and lets the person report
//   a wrong answer (/api/office-addin/reports).
//
//   The text is sent to the model and nothing of it is kept. The audit log
//   records that a check ran, its counts and basis, never the text.
//   Each caller may run CHECKS_PER_WINDOW checks per window: every check is a
//   paid model call on the organisation's own key.

const CHECKS_PER_WINDOW = 30;
const WINDOW_MS = 10 * 60_000;

async function POSTHandler(request: Request, caller: AddinCaller) {
	const m = getMessage();
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const body = parsed.data;
	if (!body || typeof body !== "object" || Array.isArray(body)) return Response.json({ err: m.OFFICE_ADDIN_INVALID_BODY }, { status: 400 });
	const { text, host: rawHost } = body as Record<string, unknown>;
	if (typeof text !== "string" || !text.trim()) return Response.json({ err: m.OFFICE_ADDIN_TEXT_REQUIRED }, { status: 400 });
	if (text.length > MAX_CHECK_CHARS) return Response.json({ err: m.OFFICE_ADDIN_TEXT_TOO_LONG(MAX_CHECK_CHARS) }, { status: 400 });
	const host = parseHost(rawHost);

	const limit = await getLimiter().consume(`office-addin.check:${caller.userId}`, CHECKS_PER_WINDOW, WINDOW_MS);
	if (!limit.allowed) {
		return Response.json({ err: m.OFFICE_ADDIN_CHECK_BUSY }, { status: 429, headers: { "retry-after": String(Math.ceil(limit.resetMs / 1000)) } });
	}

	const model = await evaluationModelFor(caller.databaseConfigId);
	if (!model) return Response.json({ err: m.OFFICE_ADDIN_CHECK_NOT_CONFIGURED }, { status: 409 });

	try {
		const sources = await approvedSources(caller.databaseConfigId);
		const result = await runContentCheck(text, sources, model);
		if (!result) return Response.json({ err: m.OFFICE_ADDIN_CHECK_FAILED }, { status: 502 });
		const count = (verdict: string) => result.claims.filter((c) => c.verdict === verdict).length;
		await recordAuditEvent({
			action: "office_addin.check",
			category: "access",
			targetType: "content_check",
			metadata: {
				tenantId: caller.databaseConfigId,
				userId: caller.userId,
				via: caller.via,
				host,
				basis: result.basis,
				sources: result.sources.length,
				claims: result.claims.length,
				supported: count("supported"),
				unsupported: count("unsupported"),
				contradicted: count("contradicted"),
			},
		}).catch(() => undefined);
		return Response.json({ data: { ...result, checkedAt: new Date().toISOString(), kind: "ai_check" } }, { headers: { "Cache-Control": "no-store" } });
	} catch (err) {
		// The provider's message may echo the request; log its class only.
		consoleLog(`Office add-in content check failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.OFFICE_ADDIN_CHECK_FAILED }, { status: 502 });
	}
}

export const POST = withAddinAccess("evaluation.run", POSTHandler);
