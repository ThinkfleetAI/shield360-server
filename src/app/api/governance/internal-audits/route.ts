import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { readSoaEntries } from "@/lib/platform/governance/controls/soa";
import { packOf } from "@/lib/platform/governance/findings/input";
import { buildProgramme, createAudit, listAudits, organisationMembers, parseAuditCreate, parseProgrammeFramework, readSettings } from "@/lib/platform/governance/management-system";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: internal audits (ISO/IEC 42001 clause 9.2).
//
// GET  /api/governance/internal-audits?framework=iso_42001
//   The environment's audits, latest planned first; the audit programme for
//   the framework (audits per year, when each control was last audited, and
//   those not audited within the audit frequency); the settings; and, for a
//   role that may change them, the organisation's members for the forms.
//   Auditors may read it (lib/auditor/policy.ts).
// POST /api/governance/internal-audits
//   { title, framework, controlIds?, scope?, criteria?, plannedDate,
//     leadAuditorUserId?, leadAuditorName?, overrideReason? } — plan an audit.
//   A lead auditor who owns a control or finding in scope is refused (409,
//   with the conflicts) unless overrideReason says why they may audit it.
//
// Both act on the caller's own database config; a config id in the request
// is ignored. Planning one needs a signed-in user, not an API key.

async function GETHandler(request: Request) {
	const m = getMessage();
	const [frameworkErr, framework] = parseProgrammeFramework(new URL(request.url).searchParams);
	if (frameworkErr) return Response.json({ err: frameworkErr }, { status: 400 });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const now = new Date();
		const [{ audits, programme }, settings, principal] = await Promise.all([listAudits(tenantId, now), readSettings(tenantId, now), currentPrincipal(request)]);
		// Whether to offer the forms. Every change checks the permission itself.
		const canManage = !!principal && allows(principal.permissions, "compliance.reviews.manage");
		const pack = packOf(framework);
		// SHIELD: controls the Statement of Applicability excludes are never due for audit.
		const soa = pack ? ((await readSoaEntries(tenantId, [pack]))[pack.framework] ?? {}) : {};
		const notApplicable = new Set(Object.values(soa).filter((e) => e.applicability === "not_applicable").map((e) => e.controlId));
		return Response.json({
			data: {
				audits,
				programme: pack ? buildProgramme(pack, programme, settings.auditFrequencyMonths, now, notApplicable) : null,
				settings,
				canManage,
				members: canManage ? await organisationMembers(tenantId) : [],
			},
		});
	} catch (err) {
		consoleLog(`Internal audits could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;

	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, input] = parseAuditCreate(parsed.data);
	if (parseErr || !input) return Response.json({ err: parseErr }, { status: 400 });

	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;

	try {
		const [refusal, audit] = await createAudit(session.databaseConfigId, input, session.userId);
		if (refusal || !audit) {
			return Response.json({ err: refusal?.err || m.OPERATION_FAILED, ...(refusal && "conflicts" in refusal && refusal.conflicts ? { conflicts: refusal.conflicts } : {}) }, { status: refusal?.status ?? 400 });
		}
		// Ids, codes and dates. Not the title, scope, criteria, names or reason:
		// they are free text that may name a person, and the audit log outlives them.
		await recordAuditEvent({
			action: "internal_audits.create",
			category: "change",
			targetType: "internal_audit",
			targetId: audit.id,
			metadata: {
				tenantId: session.databaseConfigId,
				status: audit.status,
				framework: audit.framework,
				controls: audit.controlsInScope,
				plannedDate: audit.plannedDate,
				leadAuditorUserId: audit.leadAuditorUserId ?? "",
				independenceConflicts: audit.independenceConflicts.length,
				independenceOverridden: !!audit.independenceOverrideReason,
			},
		});
		return Response.json({ data: { audit } }, { status: 201 });
	} catch (err) {
		consoleLog(`Internal audit could not be planned: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		await recordAuditEvent({
			action: "internal_audits.create",
			category: "change",
			targetType: "internal_audit",
			metadata: { tenantId: session.databaseConfigId, outcome: "error" },
		}).catch(() => undefined);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("compliance.read", GETHandler, { requireDbConfig: true });
export const POST = withRouteAccess("compliance.reviews.manage", POSTHandler, { requireDbConfig: true });
