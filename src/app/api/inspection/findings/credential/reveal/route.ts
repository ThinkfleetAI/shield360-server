import getMessage from "@/constants/messages";
import { withAccessLog, recordAuditEvent } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { demoReadOnlyResponse, isDemoRequest } from "@/lib/demo/read-only";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { readCapturePolicy } from "@/lib/platform/capture/store";
import { getGuardFingerprintKey } from "@/lib/platform/collector/policy";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { revealFindingCredential } from "@/lib/platform/connectors/inspection/credential-reveal";
import { parseRevealTarget } from "@/lib/platform/connectors/inspection/reveal";
import { maskText } from "@/lib/platform/retention/sensitive";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: credential findings — POST /api/inspection/findings/credential/reveal
// { subjectId, field, start, matchHash, reason }: the credential behind one
// Sensitive data finding, from Shield360's credential store, in the caller's
// current environment. Never from the text it was found in.
//
// The same rules as the Edge capture reveal (captured-credentials/reveal):
// "View captured credentials" (compliance.reveal.credentials), which the
// Administrator role does not have; a reason (5 to 500 characters); no more
// than REVEALS_PER_HOUR reveals per person, shared with that reveal; the
// environment still stores credentials and the credential is within its
// period. Every call is recorded (the access log, with the finding and the
// reason); a reveal is also recorded with the credential's kind and
// fingerprint token, and raises a "Sensitive value revealed" alert event.
// Never the value, which goes only into this answer (no-store). Refused in
// the demo and in an organization being closed.

const NO_STORE = { "Cache-Control": "no-store", Pragma: "no-cache" };
const REVEALS_PER_HOUR = 20;
const MIN_REASON = 5;
const MAX_REASON = 500;
const ALERT_KIND = "sensitive_value.revealed";

const reasonOf = (body: unknown): string => {
	const raw = body && typeof body === "object" ? (body as Record<string, unknown>).reason : undefined;
	return typeof raw === "string" ? raw.trim() : "";
};

async function POSTHandler(request: Request) {
	const m = getMessage();
	if (await isDemoRequest(request)) return demoReadOnlyResponse();
	const readOnly = await refuseWhenReadOnly(request);
	if (readOnly) return readOnly;

	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const target = parseRevealTarget(parsed.data);
	if (!target) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	const reason = reasonOf(parsed.data);
	if (reason.length < MIN_REASON || reason.length > MAX_REASON) return Response.json({ err: m.CAPTURED_CREDENTIAL_REASON_REQUIRED }, { status: 400, headers: NO_STORE });

	const principal = await currentPrincipal(request);
	if (!principal) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401, headers: NO_STORE });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403, headers: NO_STORE });

	// The same budget as the Edge capture reveal: one person, one hourly allowance of credentials.
	const limited = await getLimiter().consume(`captured-credential-reveal:${principal.userId}`, REVEALS_PER_HOUR, 3_600_000);
	if (!limited.allowed) return Response.json({ err: m.CAPTURED_CREDENTIAL_RATE_LIMITED }, { status: 429, headers: NO_STORE });

	try {
		// Read fresh, not from the ingest cache: a switch turned off stops reveals at once.
		const { organisationId, settings } = await readCapturePolicy(tenantId);
		const outcome = await revealFindingCredential(tenantId, target, settings, getGuardFingerprintKey);
		if (!outcome.ok) {
			if (outcome.reason === "not_found") return Response.json({ err: m.SENSITIVE_REVEAL_NOT_FOUND }, { status: 404, headers: NO_STORE });
			if (outcome.reason === "not_credential") return Response.json({ err: m.SENSITIVE_REVEAL_NOT_REVEALABLE }, { status: 409, headers: NO_STORE });
			if (outcome.reason === "not_kept") return Response.json({ err: m.FINDING_CREDENTIAL_NOT_KEPT }, { status: 409, headers: NO_STORE });
			if (outcome.reason === "not_captured") return Response.json({ err: m.FINDING_CREDENTIAL_NOT_CAPTURED }, { status: 404, headers: NO_STORE });
			if (outcome.reason === "unreadable") return Response.json({ err: m.CAPTURED_CREDENTIAL_GONE }, { status: 410, headers: NO_STORE });
			return Response.json({ err: m.SENSITIVE_REVEAL_GONE }, { status: 410, headers: NO_STORE });
		}
		await recordAuditEvent({
			action: "captured_credential.reveal",
			category: "access",
			targetType: "finding",
			targetId: target.subjectId,
			// The finding, the credential's kind and fingerprint token, and the reason tokenized. Never the value.
			metadata: {
				tenantId,
				via: "sensitive_data_finding",
				subjectId: target.subjectId,
				field: target.field,
				start: target.start,
				kind: outcome.kind,
				fingerprint: outcome.token,
				reason: maskText(reason).slice(0, MAX_REASON),
			},
		}).catch(() => undefined);
		if (organisationId) {
			await emitAlertEvent({
				organisationId,
				databaseConfigId: tenantId,
				kind: ALERT_KIND,
				severity: "warning",
				title: m.SENSITIVE_REVEAL_ALERT_TITLE(m.FINDING_CREDENTIAL_KIND_LABEL),
				body: m.SENSITIVE_REVEAL_ALERT_BODY,
				link: "/sensitive-data",
				// One alert per person, finding and hour: repeated reveals are in the audit log.
				dedupeKey: `${ALERT_KIND}:${principal.userId}:${target.subjectId}:${target.start}`,
				attributes: { kind: "credential", userId: principal.userId, subjectId: target.subjectId },
			}).catch(() => undefined);
		}
		return Response.json({ data: { kind: outcome.kind, token: outcome.token, value: outcome.value } }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Finding credential reveal failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.CAPTURED_CREDENTIAL_REVEAL_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const POST = withAccessLog(
	"sensitive-data.credential.reveal",
	withRouteAccess("compliance.reveal.credentials", POSTHandler, { requireDbConfig: true }),
	(body) => ({
		targetType: "finding",
		targetId: typeof body.subjectId === "string" ? body.subjectId.slice(0, 64) : undefined,
		// The finding and the reason someone typed, tokenized. Never the value.
		metadata: {
			subjectId: typeof body.subjectId === "string" ? body.subjectId.slice(0, 64) : undefined,
			field: typeof body.field === "string" ? body.field.slice(0, 64) : undefined,
			start: typeof body.start === "number" ? body.start : undefined,
			reason: maskText(reasonOf(body)).slice(0, MAX_REASON),
		},
	})
);
