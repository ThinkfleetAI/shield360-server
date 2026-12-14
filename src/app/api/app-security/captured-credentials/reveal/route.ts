import getMessage from "@/constants/messages";
import { recordAuditEvent, withAccessLog } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { demoReadOnlyResponse, isDemoRequest } from "@/lib/demo/read-only";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { isCredentialRef, revealCapturedCredential } from "@/lib/platform/capture/credentials";
import { readCapturePolicy } from "@/lib/platform/capture/store";
import { maskText } from "@/lib/platform/retention/sensitive";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: content capture — POST /api/app-security/captured-credentials/reveal
// { ref, reason }: the value of one credential Shield360 Edge captured, from
// the credential store, in the caller's current environment.
//
// Requires "View captured credentials" (compliance.reveal.credentials), which
// the Administrator role does not have, a reason (5 to 500 characters), and no
// more than REVEALS_PER_HOUR reveals per person. The reference resolves only
// in the environment it was made in, while the environment still keeps
// credentials and the credential is within its period. Every call is recorded
// (the access log, with the reference and the reason); a reveal is also
// recorded with the credential's kind and fingerprint token. Never the value,
// which goes only into this answer (no-store) and is never logged. Refused in
// the demo and in an organization being closed.

const NO_STORE = { "Cache-Control": "no-store", Pragma: "no-cache" };
const REVEALS_PER_HOUR = 20;
const MIN_REASON = 5;
const MAX_REASON = 500;

const field = (body: unknown, key: string): string => {
	const raw = body && typeof body === "object" ? (body as Record<string, unknown>)[key] : undefined;
	return typeof raw === "string" ? raw.trim() : "";
};

async function POSTHandler(request: Request) {
	const m = getMessage();
	if (await isDemoRequest(request)) return demoReadOnlyResponse();
	const readOnly = await refuseWhenReadOnly(request);
	if (readOnly) return readOnly;

	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const ref = field(parsed.data, "ref");
	if (!isCredentialRef(ref)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	const reason = field(parsed.data, "reason");
	if (reason.length < MIN_REASON || reason.length > MAX_REASON) return Response.json({ err: m.CAPTURED_CREDENTIAL_REASON_REQUIRED }, { status: 400, headers: NO_STORE });

	const principal = await currentPrincipal(request);
	if (!principal) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401, headers: NO_STORE });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403, headers: NO_STORE });

	const limited = await getLimiter().consume(`captured-credential-reveal:${principal.userId}`, REVEALS_PER_HOUR, 3_600_000);
	if (!limited.allowed) return Response.json({ err: m.CAPTURED_CREDENTIAL_RATE_LIMITED }, { status: 429, headers: NO_STORE });

	try {
		// Read fresh, not from the ingest cache: a switch turned off stops reveals at once.
		const { settings } = await readCapturePolicy(tenantId);
		const outcome = await revealCapturedCredential(tenantId, ref, settings);
		if (!outcome.ok) {
			if (outcome.reason === "not_kept") return Response.json({ err: m.CAPTURED_CREDENTIAL_NOT_KEPT }, { status: 409, headers: NO_STORE });
			if (outcome.reason === "unreadable") return Response.json({ err: m.CAPTURED_CREDENTIAL_GONE }, { status: 410, headers: NO_STORE });
			return Response.json({ err: m.CAPTURED_CREDENTIAL_NOT_FOUND }, { status: 404, headers: NO_STORE });
		}
		await recordAuditEvent({
			action: "captured_credential.reveal",
			category: "access",
			targetType: "captured_credential",
			targetId: ref,
			// The kind and the fingerprint token, and the reason with anything sensitive in it tokenized. Never the value.
			metadata: { tenantId, kind: outcome.kind, fingerprint: outcome.token, reason: maskText(reason).slice(0, MAX_REASON) },
		}).catch(() => undefined);
		return Response.json({ data: { kind: outcome.kind, token: outcome.token, value: outcome.value } }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Captured credential reveal failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.CAPTURED_CREDENTIAL_REVEAL_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const POST = withAccessLog(
	"captured_credential.reveal.request",
	withRouteAccess("compliance.reveal.credentials", POSTHandler, { requireDbConfig: true }),
	(body) => ({
		targetType: "captured_credential",
		targetId: typeof body.ref === "string" ? body.ref.slice(0, 64) : undefined,
		// The reference and the reason someone typed, tokenized. Never the value.
		metadata: { ref: typeof body.ref === "string" ? body.ref.slice(0, 64) : undefined, reason: maskText(field(body, "reason")).slice(0, MAX_REASON) },
	})
);
