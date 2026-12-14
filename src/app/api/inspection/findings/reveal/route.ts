import getMessage from "@/constants/messages";
import { withAccessLog } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { demoReadOnlyResponse, isDemoRequest } from "@/lib/demo/read-only";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { collectorReadError } from "@/lib/platform/collector/read-context";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { findRevealable, parseRevealTarget, revealFinding, revealKindOf } from "@/lib/platform/connectors/inspection/reveal";
import { effectiveRetention, isSecretKind } from "@/lib/platform/retention/model";
import { maskText } from "@/lib/platform/retention/sensitive";
import { getEnvironmentRetentionOverride, getOrganisationRetention } from "@/lib/platform/retention/store";
import prisma from "@/lib/prisma";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { entitled } from "@/lib/rbac/entitlements";
import { allowsOrganisationWide, currentPrincipal } from "@/lib/rbac/permissions";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: sensitive-value reveal — the audited reveal on the Sensitive data page.
//
// POST /api/inspection/findings/reveal  { subjectId, field, start, matchHash, reason }
//
// The full value behind one finding in the current project, where the
// organization keeps that kind of data unmasked (Data retention). Requires:
//   - "Reveal sensitive values" (compliance.reveal) in the person's role here,
//     and "Reveal card numbers" (compliance.reveal.secrets) for card numbers;
//   - on the hosted SaaS, the plan features for them (sensitive_value_reveal,
//     secret_value_reveal) — self-hosted includes them, and the licence's
//     Security module gates the route like every /api/inspection route;
//   - a reason, and no more than REVEALS_PER_HOUR reveals per person.
// Every call is recorded in the audit log with the finding and the reason —
// never the value — and a successful one raises a "Sensitive value revealed"
// alert event. Refused in the demo and in an organization being closed.

const NO_STORE = { "Cache-Control": "no-store" };
const REVEALS_PER_HOUR = 30;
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
	if (!target) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const reason = reasonOf(parsed.data);
	if (reason.length < MIN_REASON || reason.length > MAX_REASON) return Response.json({ err: m.SENSITIVE_REVEAL_REASON_REQUIRED }, { status: 400 });

	const principal = await currentPrincipal(request);
	if (!principal) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401 });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });

	const limited = await getLimiter().consume(`sensitive-reveal:${principal.userId}`, REVEALS_PER_HOUR, 3_600_000);
	if (!limited.allowed) return Response.json({ err: m.SENSITIVE_REVEAL_RATE_LIMITED }, { status: 429 });

	try {
		const finding = await findRevealable(tenantId, target);
		if (!finding) return Response.json({ err: m.SENSITIVE_REVEAL_NOT_FOUND }, { status: 404 });
		const kind = revealKindOf(finding.entity);
		if (!kind) return Response.json({ err: m.SENSITIVE_REVEAL_NOT_REVEALABLE }, { status: 409 });
		if (isSecretKind(kind)) {
			// The project role's permissions, as withRouteAccess checks compliance.reveal.
			if (!allowsOrganisationWide({ permissions: principal.permissions }, "compliance.reveal.secrets")) {
				return Response.json({ err: m.SENSITIVE_REVEAL_SECRETS_FORBIDDEN }, { status: 403 });
			}
			const notEntitled = await entitled("secret_value_reveal", request);
			if (notEntitled) return notEntitled;
		}

		const config = await prisma.databaseConfig.findUnique({ where: { id: tenantId }, select: { projectId: true, project: { select: { organisationId: true } } } });
		const organisationId = config?.project?.organisationId;
		if (!organisationId) return Response.json({ err: m.DATABASE_CONFIG_NOT_FOUND }, { status: 403 });
		// Read fresh, not from the ingest cache: a kind turned off stops reveals at once.
		const [organisation, environment] = await Promise.all([getOrganisationRetention(organisationId), getEnvironmentRetentionOverride(tenantId)]);
		const outcome = await revealFinding(tenantId, target, effectiveRetention(organisation.settings, environment.override), finding);
		if (!outcome.ok) {
			if (outcome.reason === "not_kept") return Response.json({ err: m.SENSITIVE_REVEAL_NOT_KEPT }, { status: 409 });
			if (outcome.reason === "not_found") return Response.json({ err: m.SENSITIVE_REVEAL_NOT_FOUND }, { status: 404 });
			if (outcome.reason === "not_revealable") return Response.json({ err: m.SENSITIVE_REVEAL_NOT_REVEALABLE }, { status: 409 });
			return Response.json({ err: m.SENSITIVE_REVEAL_GONE }, { status: 410 });
		}

		await emitAlertEvent({
			organisationId,
			projectId: config?.projectId ?? undefined,
			databaseConfigId: tenantId,
			kind: ALERT_KIND,
			severity: isSecretKind(outcome.kind) ? "warning" : "info",
			title: m.SENSITIVE_REVEAL_ALERT_TITLE(m.SENSITIVE_REVEAL_KIND_LABELS[outcome.kind] ?? outcome.kind),
			body: m.SENSITIVE_REVEAL_ALERT_BODY,
			link: "/sensitive-data",
			// One alert per person, finding and hour: repeated reveals are in the audit log.
			dedupeKey: `${ALERT_KIND}:${principal.userId}:${target.subjectId}:${target.start}`,
			attributes: { kind: outcome.kind, userId: principal.userId, subjectId: target.subjectId },
		}).catch(() => undefined);

		return Response.json({ data: { kind: outcome.kind, value: outcome.value } }, { headers: NO_STORE });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withAccessLog(
	"sensitive-data.value.reveal",
	withRouteAccess("compliance.reveal", POSTHandler, { requireDbConfig: true, feature: "sensitive_value_reveal" }),
	(body) => ({
		targetType: "finding",
		targetId: typeof body.subjectId === "string" ? body.subjectId.slice(0, 64) : undefined,
		// The reason someone typed, with anything sensitive in it tokenised. Never the value.
		metadata: { subjectId: body.subjectId, field: body.field, start: body.start, reason: maskText(reasonOf(body)).slice(0, MAX_REASON) },
	})
);
