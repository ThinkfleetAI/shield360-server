import getMessage from "@/constants/messages";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { explainKeyRefusal, keyRefusalResponse } from "@/lib/platform/api-keys/refusal";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { BEHAVIOR_LIMITS } from "@/lib/security/rasp/behavior";
import { parseBehaviorReport } from "@/lib/security/rasp/behavior-ingest";
import { ingestBehaviorReport } from "@/lib/security/rasp/behavior-store";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// POST /api/app-security/rasp/behavior
//   { app, version, app_version?, environment?, observations: [{ route, category, shape, count, first_seen }], dropped? }
//
// SHIELD: behavior profiles — where an app's SDK reports the shapes it saw
// at its sinks (sdk/rasp/README.md "Behavior profiles"). Bearer API key
// only, as RASP events (app/api/guard/events): the key's own environment is
// the tenant and nothing in the body can name another. At most 64 KB and 500
// observations; malformed JSON or any malformed observation is 400 and
// nothing is kept. A runtime route: never refused for a missing module.
// An app whose behavior profile is off keeps nothing (the answer says so).

const PER_MINUTE = Number(process.env.SHIELD360_RASP_BEHAVIOR_PER_MINUTE) || 600;
const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
	const m = getMessage();
	const [authErr, auth] = await resolveRequestAuth(request);
	const tenantId = auth?.databaseConfigId;
	if (authErr || !auth || auth.via !== "apiKey" || !isValidTenantId(tenantId)) {
		const bearer = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
		return keyRefusalResponse(auth?.via === "apiKey" ? "unknown" : await explainKeyRefusal(bearer));
	}

	const limit = await getLimiter().consume(`rasp:behavior:${tenantId}`, PER_MINUTE, 60_000);
	if (!limit.allowed) {
		return Response.json({ err: m.RASP_BEHAVIOR_RATE_LIMITED }, { status: 429, headers: { ...NO_STORE, "Retry-After": String(Math.max(1, Math.ceil(limit.resetMs / 1000))) } });
	}

	let payload: unknown;
	try {
		const declared = Number(request.headers.get("content-length") || 0);
		if (declared > BEHAVIOR_LIMITS.bodyBytes) return Response.json({ err: m.RASP_BEHAVIOR_TOO_LARGE }, { status: 413, headers: NO_STORE });
		const text = await request.text();
		if (Buffer.byteLength(text, "utf8") > BEHAVIOR_LIMITS.bodyBytes) return Response.json({ err: m.RASP_BEHAVIOR_TOO_LARGE }, { status: 413, headers: NO_STORE });
		payload = JSON.parse(text);
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	}
	const parsed = parseBehaviorReport(payload);
	if (!parsed.ok) {
		return Response.json({ err: m.RASP_BEHAVIOR_REPORT_ERRORS[parsed.error] || m.MALFORMED_INPUTS, ...(parsed.index !== undefined ? { index: parsed.index } : {}) }, { status: 400, headers: NO_STORE });
	}
	try {
		const result = await ingestBehaviorReport(tenantId as string, parsed.report);
		return Response.json(
			{ accepted: result.accepted, ignored: result.ignored, dropped: result.dropped, ...(result.profileVersion !== null ? { profile_version: result.profileVersion } : {}), ...(result.relearn ? { relearn: true } : {}) },
			{ headers: NO_STORE }
		);
	} catch (err) {
		consoleLog(`RASP behavior report not stored: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.RASP_BEHAVIOR_UNAVAILABLE }, { status: 503, headers: NO_STORE });
	}
}
