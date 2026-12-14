import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { isCaseId, parseCaseChange } from "@/lib/platform/cases/input";
import { changeCase, getCase } from "@/lib/platform/cases/records";
import { auditCase, caseFlags, failed } from "@/lib/platform/cases/routes";
import { nextCaseActions } from "@/lib/platform/cases/workflow";
import { userNames } from "@/lib/platform/governance/user-names";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: one security case.
//
// GET   /api/cases/<id> — the case, its evidence, its timeline (who did what,
//   when; comments), the steps it can take next and the names of the people
//   on it. Who it is about stays a pseudonym (POST /api/cases/reveal).
// PATCH /api/cases/<id> — { action: "update", title?, description?,
//   severity?, slaDueAt? }, { action: "assign", assigneeUserId }, or a step:
//   start, escalate (raiseFinding?: true raises a corrective-action finding,
//   which needs the permission to manage findings too), resolve
//   (resolution), dismiss (dismissReason, note), reopen. An illegal step is
//   refused (409).
//
// Both act on the caller's own database config: a case in another one is not
// found.

type Context = { params?: { id?: string } };

async function GETHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isCaseId(id)) return Response.json({ err: m.CASE_INVALID_ID }, { status: 400 });
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const found = await getCase(session.databaseConfigId, id);
		if (!found) return Response.json({ err: m.CASE_NOT_FOUND }, { status: 404 });
		const flags = await caseFlags(request);
		const names = await userNames([found.assigneeUserId, found.createdByUserId, ...found.events.map((e) => e.actorUserId), ...found.evidence.map((e) => e.addedByUserId)], { auditor: false });
		return Response.json({ data: { case: found, nextActions: nextCaseActions(found.status), names, ...flags } });
	} catch (err) {
		return failed(m.CASES_LOAD_FAILED, err);
	}
}

async function PATCHHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isCaseId(id)) return Response.json({ err: m.CASE_INVALID_ID }, { status: 400 });
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, change] = parseCaseChange(parsed.data);
	if (parseErr || !change) return Response.json({ err: parseErr }, { status: 400 });
	// Raising a corrective-action finding changes the findings register: it needs that permission too.
	if ("raiseFinding" in change && change.raiseFinding && !(await caseFlags(request)).canRaiseFinding) {
		return Response.json({ err: m.CASE_FINDING_NOT_ALLOWED }, { status: 403 });
	}
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	const action = `cases.${change.action}`;
	try {
		const [refusal, saved] = await changeCase(session.databaseConfigId, id, change, session.userId);
		if (refusal || !saved) return Response.json({ err: refusal?.err || m.OPERATION_FAILED }, { status: refusal?.status ?? 400 });
		if (saved.changed.length || saved.before.status !== saved.after.status || saved.findingId) {
			await auditCase(action, "security_case", id, {
				tenantId: session.databaseConfigId,
				status: saved.after.status,
				previousStatus: saved.before.status,
				changed: saved.changed.join(","),
				severity: saved.after.severity,
				slaDueAt: saved.after.slaDueAt,
				assigned: !!saved.after.assigneeUserId,
				dismissReason: saved.after.dismissReason ?? "",
				findingId: saved.findingId ?? "",
			});
		}
		return Response.json({ data: { case: saved.after, changed: saved.changed, findingId: saved.findingId } });
	} catch (err) {
		await auditCase(action, "security_case", id, { tenantId: session.databaseConfigId, outcome: "error" });
		return failed(m.CASE_SAVE_FAILED, err);
	}
}

export const GET = withResolvedParams(withRouteAccess("cases.read", GETHandler, { requireDbConfig: true }));
export const PATCH = withResolvedParams(withRouteAccess("cases.manage", PATCHHandler, { requireDbConfig: true }));
