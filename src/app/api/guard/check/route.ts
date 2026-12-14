import getMessage from "@/constants/messages";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { checkText, compatFields, GUARD_CHECK_MAX_CHARS, isInjectionSource } from "@/lib/security/guard/check";
import { recordGuardCheck } from "@/lib/security/guard/check-events";
import { appNameOf, isValidAppName } from "@/lib/security/app-identity";
import { guardCheckPolicy } from "@/lib/security/guard/check-policy";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// POST /api/guard/check
//
// Checks one piece of text for prompt injection, secrets and personal data
// before an app sends it to a model, and answers with what the environment's
// policy says to do. Authenticated with a Shield360 API key, whose binding
// decides the environment: nothing in the body can choose another.
//
//   request   { input, source?, inputType?, app?, databaseConfigId? }
//   response  { verdict, categories, findings, redacted?, rulesVersion,
//               latencyMs, action, text?, reason? }
//
// SHIELD: security per app — `app` is the app's service.name, the name its
// telemetry uses, so the decision shows on that app's Security tab. Without
// it the `source` label stands for the app.
//
// The text is never stored or logged. `redacted` goes back to the caller
// only; what is recorded is the decision (lib/security/guard/check-events.ts).

const MAX_BODY_BYTES = 512 * 1024;
const PER_MINUTE = Number(process.env.SHIELD360_GUARD_CHECK_PER_MINUTE) || 600;
const CLIENT_LABEL = /^[A-Za-z0-9._-]{1,64}$/;
const NO_STORE = { "Cache-Control": "no-store" };

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
	Response.json(body, { status, headers: { ...NO_STORE, ...headers } });

export async function POST(request: Request) {
	const started = Date.now();
	const m = getMessage();

	const [authErr, auth] = await resolveRequestAuth(request);
	const tenantId = auth?.databaseConfigId;
	if (authErr || !auth || auth.via !== "apiKey" || !isValidTenantId(tenantId)) {
		return json({ err: m.GUARD_CHECK_API_KEY_REQUIRED }, 401);
	}

	const limit = await getLimiter().consume(`guard:check:${tenantId}`, PER_MINUTE, 60_000);
	if (!limit.allowed) {
		return json({ err: m.GUARD_CHECK_RATE_LIMITED }, 429, { "Retry-After": String(Math.max(1, Math.ceil(limit.resetMs / 1000))) });
	}

	const declared = Number(request.headers?.get?.("content-length"));
	if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
		return json({ err: m.GUARD_CHECK_TOO_LARGE(GUARD_CHECK_MAX_CHARS) }, 413);
	}

	let body: Record<string, unknown>;
	try {
		const raw = await request.text();
		if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) {
			return json({ err: m.GUARD_CHECK_TOO_LARGE(GUARD_CHECK_MAX_CHARS) }, 413);
		}
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
		body = parsed as Record<string, unknown>;
	} catch {
		return json({ err: m.MALFORMED_INPUTS }, 400);
	}

	const { input, source, inputType, app, databaseConfigId } = body;
	if (databaseConfigId !== undefined && databaseConfigId !== tenantId) {
		return json({ err: m.GUARD_CHECK_WRONG_ENVIRONMENT }, 403);
	}
	if (typeof input !== "string" || !input.length) {
		return json({ err: m.GUARD_CHECK_INPUT_REQUIRED }, 400);
	}
	if (input.length > GUARD_CHECK_MAX_CHARS) {
		return json({ err: m.GUARD_CHECK_TOO_LARGE(GUARD_CHECK_MAX_CHARS) }, 413);
	}
	if (source !== undefined && (typeof source !== "string" || !CLIENT_LABEL.test(source))) {
		return json({ err: m.GUARD_CHECK_INVALID_FIELD("source") }, 400);
	}
	if (app !== undefined && !isValidAppName(app)) {
		return json({ err: m.GUARD_CHECK_INVALID_FIELD("app") }, 400);
	}
	if (inputType !== undefined && !isInjectionSource(inputType)) {
		return json({ err: m.GUARD_CHECK_INVALID_FIELD("inputType") }, 400);
	}
	const type = isInjectionSource(inputType) ? inputType : "prompt";
	const client = typeof source === "string" ? source.toLowerCase() : "api";
	const appName = isValidAppName(app) ? app : appNameOf(source);

	let policy;
	try {
		policy = await guardCheckPolicy(tenantId as string);
	} catch (err) {
		consoleLog(`guard check policy read failed: ${err instanceof Error ? err.name : "error"}`);
		return json({ err: m.GUARD_CHECK_UNAVAILABLE }, 503);
	}

	const result = checkText(input, policy, type);
	// Recorded in the background, as the MCP gateway records: the caller is
	// waiting on the verdict, not on the write. recordGuardCheck never rejects.
	void recordGuardCheck({ tenantId: tenantId as string, client, app: appName, inputType: type, policy, result });

	const { verdict, categories, findings, redacted, rulesVersion } = result;
	return json({
		verdict,
		categories,
		findings,
		...(redacted !== undefined ? { redacted } : {}),
		rulesVersion,
		latencyMs: Date.now() - started,
		...compatFields(result),
	});
}
