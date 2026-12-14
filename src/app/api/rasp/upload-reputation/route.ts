import getMessage from "@/constants/messages";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { ReputationUnavailable, reputationVerdict } from "@/lib/security/uploads/reputation";
import { reputationCredentials } from "@/lib/security/uploads/store";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: uploads — hash reputation for the SDKs' deep scan
// (sdk/rasp/README.md `deepScan.reputation`).
//
// POST /api/rasp/upload-reputation { sha256 } — Bearer API key only; the key's
// own environment is the tenant. Only a hash arrives here, never a file.
// Answers { verdict: malicious | suspicious | clean | unknown } from the
// provider the environment configured, with its key (never returned, never
// logged). 404 when no provider is set, 503 when the provider cannot answer
// (the SDK's fail mode then decides), 429 past the rate limit.

const PER_MINUTE = Number(process.env.SHIELD360_UPLOAD_REPUTATION_PER_MINUTE) || 600;
const SHA = /^[0-9a-f]{64}$/;
const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
	const m = getMessage();
	const [authErr, auth] = await resolveRequestAuth(request);
	const tenantId = auth?.databaseConfigId;
	if (authErr || !auth || auth.via !== "apiKey" || !isValidTenantId(tenantId)) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401, headers: NO_STORE });
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const sha256 = typeof (parsed.data as Record<string, unknown>).sha256 === "string" ? ((parsed.data as Record<string, unknown>).sha256 as string).toLowerCase() : "";
	if (!SHA.test(sha256)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	const limit = await getLimiter().consume(`uploads:reputation:${tenantId}`, PER_MINUTE, 60_000);
	if (!limit.allowed) return Response.json({ err: m.RASP_CONFIG_RATE_LIMITED }, { status: 429, headers: { ...NO_STORE, "Retry-After": String(Math.max(1, Math.ceil(limit.resetMs / 1000))) } });
	try {
		const creds = await reputationCredentials(tenantId as string);
		if (!creds) return Response.json({ verdict: "unknown", configured: false }, { status: 404, headers: NO_STORE });
		return Response.json({ verdict: await reputationVerdict(tenantId as string, creds, sha256) }, { headers: NO_STORE });
	} catch (err) {
		if (!(err instanceof ReputationUnavailable)) {
			const { consoleLog } = await import("@/utils/log");
			consoleLog(`Upload reputation lookup failed: ${err instanceof Error ? err.name : "error"}`);
		}
		return Response.json({ err: m.RASP_CONFIG_UNAVAILABLE }, { status: 503, headers: NO_STORE });
	}
}
