import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { changeFinding, getFinding, parseFindingChange } from "@/lib/platform/governance/findings";
import { isFindingId } from "@/lib/platform/governance/findings/types";
import { nextActions } from "@/lib/platform/governance/findings/workflow";
import { isAuditorPrincipal, userNames } from "@/lib/platform/governance/user-names";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: one finding.
//
// GET   /api/governance/findings/<id> — the finding, every step taken (who,
//   when, from which status to which), the actions it can take next and,
//   while its action awaits review, what the control history says.
//   Auditors may read it (lib/auditor/policy.ts).
// PATCH /api/governance/findings/<id> — { action: "update", ...details } to
//   change its details, or a step of the workflow: contain, record_root_cause,
//   plan_action, complete_action, verify_effectiveness, close, accept, reopen,
//   with what the step records. An illegal step is refused (409).
//
// Both act on the caller's own database config: a finding in another one is
// not found. A config id, or a different id, in the body is ignored.

type Context = { params?: { id?: string } };

async function GETHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isFindingId(id)) return Response.json({ err: m.FINDING_INVALID_ID }, { status: 400 });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const finding = await getFinding(tenantId, id);
		if (!finding) return Response.json({ err: m.FINDING_NOT_FOUND }, { status: 404 });
		const principal = await currentPrincipal(request);
		const canManage = !!principal && allows(principal.permissions, "compliance.findings.manage");
		// SHIELD: each step's actor by name; none for an Auditor (lib/platform/governance/user-names.ts).
		const names = await userNames(
			finding.events.map((e) => e.actorUserId),
			{ auditor: isAuditorPrincipal(principal) }
		);
		return Response.json({ data: { finding, nextActions: nextActions(finding.status), canManage, names } });
	} catch (err) {
		consoleLog(`Finding could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

async function PATCHHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isFindingId(id)) return Response.json({ err: m.FINDING_INVALID_ID }, { status: 400 });
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;

	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, change] = parseFindingChange(parsed.data);
	if (parseErr || !change) return Response.json({ err: parseErr }, { status: 400 });

	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;

	const action = `findings.${change.action}`;
	try {
		const [refusal, saved] = await changeFinding(session.databaseConfigId, id, change, session.userId);
		if (refusal || !saved) return Response.json({ err: refusal?.err || m.OPERATION_FAILED }, { status: refusal?.status ?? 400 });
		if (saved.changed.length || saved.before.status !== saved.after.status) {
			// The step, the statuses and the names of the fields set. Never the
			// text recorded (containment, root cause, action, reasons, owner,
			// approver): it may name a person, and the audit log outlives it.
			await recordAuditEvent({
				action,
				category: "change",
				targetType: "compliance_finding",
				targetId: id,
				metadata: {
					tenantId: session.databaseConfigId,
					status: saved.after.status,
					previousStatus: saved.before.status,
					changed: saved.changed.join(","),
					basis: saved.basis ?? "",
					severity: saved.after.severity,
					dueDate: saved.after.dueDate,
					effectivenessReviewAt: saved.after.effectivenessReviewAt ?? "",
					controls: saved.after.controlIds.join(","),
				},
			});
		}
		return Response.json({ data: { finding: saved.after, changed: saved.changed } });
	} catch (err) {
		consoleLog(`Finding could not be changed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		await recordAuditEvent({
			action,
			category: "change",
			targetType: "compliance_finding",
			targetId: id,
			metadata: { tenantId: session.databaseConfigId, outcome: "error" },
		}).catch(() => undefined);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withResolvedParams(withRouteAccess("compliance.read", GETHandler, { requireDbConfig: true }));
export const PATCH = withResolvedParams(withRouteAccess("compliance.findings.manage", PATCHHandler, { requireDbConfig: true }));
