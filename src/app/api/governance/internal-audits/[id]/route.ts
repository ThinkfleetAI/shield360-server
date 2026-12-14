import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { changeAudit, getAudit, nextAuditSteps, organisationMembers, parseAuditChange, raiseAuditFinding } from "@/lib/platform/governance/management-system";
import { isRecordId } from "@/lib/platform/governance/management-system/types";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: one internal audit.
//
// GET   /api/governance/internal-audits/<id> — the audit, every control in
//   scope with its conclusion, and the step it can take next.
//   Auditors may read it (lib/auditor/policy.ts).
// PATCH /api/governance/internal-audits/<id> —
//   { action: "update", ...details, overrideReason? } while planned;
//   { action: "start", overrideReason? } planned → in progress;
//   { action: "conclude", conclusions: [{ controlId, conclusion, note? }], summary? } while in progress;
//   { action: "report", summary? } in progress → reported, once every control in scope is concluded;
//   { action: "raise_finding", controlId, severity?, dueDate?, owner? } — a
//     finding (source internal audit) from a nonconformity, once.
//   An illegal step is refused (409).
//
// Both act on the caller's own database config: an audit in another one is
// not found. A config id in the body is ignored.

type Context = { params?: { id?: string } };

async function GETHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isRecordId(id)) return Response.json({ err: m.MS_INVALID_ID }, { status: 400 });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const audit = await getAudit(tenantId, id);
		if (!audit) return Response.json({ err: m.AUDIT_NOT_FOUND }, { status: 404 });
		const principal = await currentPrincipal(request);
		const canManage = !!principal && allows(principal.permissions, "compliance.reviews.manage");
		return Response.json({ data: { audit, nextSteps: nextAuditSteps(audit.status), canManage, members: canManage ? await organisationMembers(tenantId) : [] } });
	} catch (err) {
		consoleLog(`Internal audit could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

async function PATCHHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isRecordId(id)) return Response.json({ err: m.MS_INVALID_ID }, { status: 400 });
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;

	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, change] = parseAuditChange(parsed.data);
	if (parseErr || !change) return Response.json({ err: parseErr }, { status: 400 });

	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;

	const action = `internal_audits.${change.action}`;
	const tenantId = session.databaseConfigId;
	try {
		if (change.action === "raise_finding") {
			const [refusal, raised] = await raiseAuditFinding(tenantId, id, change, session.userId);
			if (refusal || !raised) return Response.json({ err: refusal?.err || m.OPERATION_FAILED }, { status: refusal?.status ?? 400 });
			// Ids and codes. Never the note, which is free text.
			await recordAuditEvent({
				action,
				category: "change",
				targetType: "internal_audit",
				targetId: id,
				metadata: { tenantId, status: raised.audit.status, controlId: change.controlId, conclusion: raised.conclusion, findingId: raised.finding.id },
			});
			await recordAuditEvent({
				action: "findings.create",
				category: "change",
				targetType: "compliance_finding",
				targetId: raised.finding.id,
				metadata: {
					tenantId,
					source: raised.finding.source,
					sourceRecordId: id,
					severity: raised.finding.severity,
					status: raised.finding.status,
					framework: raised.finding.framework,
					controls: raised.finding.controlIds.join(","),
					dueDate: raised.finding.dueDate,
					hasOwner: !!raised.finding.owner,
				},
			});
			return Response.json({ data: { audit: raised.audit, finding: raised.finding } }, { status: 201 });
		}
		const [refusal, saved] = await changeAudit(tenantId, id, change, session.userId);
		if (refusal || !saved) {
			return Response.json({ err: refusal?.err || m.OPERATION_FAILED, ...(refusal && "conflicts" in refusal && refusal.conflicts ? { conflicts: refusal.conflicts } : {}) }, { status: refusal?.status ?? 400 });
		}
		if (saved.changed.length || saved.before.status !== saved.after.status) {
			// The step, the statuses, the names of the fields set and counts.
			// Never the text recorded (title, scope, criteria, notes, summary,
			// names, reason): it may name a person, and the audit log outlives it.
			await recordAuditEvent({
				action,
				category: "change",
				targetType: "internal_audit",
				targetId: id,
				metadata: {
					tenantId,
					status: saved.after.status,
					previousStatus: saved.before.status,
					changed: saved.changed.join(","),
					framework: saved.after.framework,
					plannedDate: saved.after.plannedDate,
					conclusions: change.action === "conclude" ? change.conclusions.length : 0,
					independenceConflicts: saved.after.independenceConflicts.length,
					independenceOverridden: !!saved.after.independenceOverrideReason,
				},
			});
		}
		return Response.json({ data: { audit: saved.after, changed: saved.changed } });
	} catch (err) {
		consoleLog(`Internal audit could not be changed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		await recordAuditEvent({ action, category: "change", targetType: "internal_audit", targetId: id, metadata: { tenantId, outcome: "error" } }).catch(() => undefined);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withResolvedParams(withRouteAccess("compliance.read", GETHandler, { requireDbConfig: true }));
export const PATCH = withResolvedParams(withRouteAccess("compliance.reviews.manage", PATCHHandler, { requireDbConfig: true }));
