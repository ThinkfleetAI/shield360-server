import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { transportCaller, userNames } from "@/lib/platform/governance/transports/caller";
import { parseTransportStep } from "@/lib/platform/governance/transports/input";
import { getTransport, stepTransport } from "@/lib/platform/governance/transports/records";
import { isTransportId, REQUESTER_ACTIONS } from "@/lib/platform/governance/transports/types";
import { withoutSnapshots } from "@/lib/platform/governance/transports/view";
import { nextActions } from "@/lib/platform/governance/transports/workflow";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: one transport.
//
// GET   /api/governance/transports/<id> — the transport with its items (the
//   target's state before and after each), every step taken, its release
//   log, and the steps the caller may take next. A transport of another
//   project is not found. Auditors may read it (lib/auditor/policy.ts).
// PATCH /api/governance/transports/<id> — the requester's own steps:
//   { action: "submit" } or { action: "withdraw" }.

type Context = { params?: { id?: string } | Promise<{ id?: string }> };

async function idOf(context: Context) {
	const params = await context?.params;
	return params?.id;
}

async function GETHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = await idOf(context);
	if (!isTransportId(id)) return Response.json({ err: m.TRANSPORT_INVALID_ID }, { status: 400 });
	const [denied, caller] = await transportCaller(request);
	if (denied) return denied;
	try {
		const detail = await getTransport(caller.scope, id);
		if (!detail) return Response.json({ err: m.TRANSPORT_NOT_FOUND }, { status: 404 });
		const names = await userNames([detail.requesterUserId, detail.approverUserId, detail.releasedByUserId, detail.rolledBackByUserId, ...detail.events.map((e) => e.actorUserId)], caller);
		return Response.json({
			data: {
				transport: detail,
				nextActions: caller.auditor ? [] : nextActions(detail.status, detail.requesterUserId, caller),
				names,
				canManage: caller.canManage,
				own: detail.requesterUserId === caller.userId,
				auditor: caller.auditor,
			},
		});
	} catch (err) {
		consoleLog(`Transport could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

async function PATCHHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = await idOf(context);
	if (!isTransportId(id)) return Response.json({ err: m.TRANSPORT_INVALID_ID }, { status: 400 });
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, step] = parseTransportStep(parsed.data);
	if (parseErr || !step) return Response.json({ err: parseErr }, { status: 400 });
	if (!(REQUESTER_ACTIONS as readonly string[]).includes(step.action)) return Response.json({ err: m.TRANSPORT_INVALID_ACTION }, { status: 400 });

	const [denied, caller] = await transportCaller(request);
	if (denied) return denied;
	const action = `transport.${step.action}`;
	try {
		const [refusal, saved] = await stepTransport(caller.scope, id, step, caller);
		if (refusal || !saved) return Response.json({ err: refusal?.err || m.OPERATION_FAILED }, { status: refusal?.status ?? 400 });
		await recordAuditEvent({
			action,
			category: "change",
			targetType: "transport",
			targetId: id,
			metadata: { tenantId: caller.databaseConfigId, status: saved.after.status, previousStatus: saved.before.status },
		});
		return Response.json({ data: { transport: withoutSnapshots(saved.after) } });
	} catch (err) {
		consoleLog(`Transport could not be changed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		await recordAuditEvent({ action, category: "change", targetType: "transport", targetId: id, metadata: { tenantId: caller.databaseConfigId, outcome: "error" } }).catch(() => undefined);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withResolvedParams(withRouteAccess("transports.read", GETHandler, { requireDbConfig: true }));
export const PATCH = withResolvedParams(withRouteAccess("transports.request", PATCHHandler, { requireDbConfig: true }));
