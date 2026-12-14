import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { transportCaller } from "@/lib/platform/governance/transports/caller";
import { parseTransportStep } from "@/lib/platform/governance/transports/input";
import { stepTransport } from "@/lib/platform/governance/transports/records";
import { isTransportId, MANAGER_ACTIONS } from "@/lib/platform/governance/transports/types";
import { withoutSnapshots } from "@/lib/platform/governance/transports/view";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/governance/transports/<id>/review — a manager's step on
// one transport: { action: "approve", reason? }, { action: "reject", reason },
// { action: "release" } or { action: "rollback", reason }. Needs
// transports.manage. Approving or rejecting is refused to the person who made
// the transport (separation of duties); an illegal step is refused (409).
//
// Release applies each item's approved state to the target environment
// through the artifact's own code (Prompt Hub and the environment's pin, the
// approved-model list, the enforcement-policy overrides); rollback restores
// the state before. Both stop without writing when the target was changed by
// other means (409), and while a change freeze is in force (423). Every step
// and every item's outcome is audited with ids, statuses and codes only.

type Context = { params?: { id?: string } | Promise<{ id?: string }> };

async function POSTHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = (await context?.params)?.id;
	if (!isTransportId(id)) return Response.json({ err: m.TRANSPORT_INVALID_ID }, { status: 400 });
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, step] = parseTransportStep(parsed.data);
	if (parseErr || !step) return Response.json({ err: parseErr }, { status: 400 });
	if (!(MANAGER_ACTIONS as readonly string[]).includes(step.action)) return Response.json({ err: m.TRANSPORT_INVALID_ACTION }, { status: 400 });

	const [denied, caller] = await transportCaller(request);
	if (denied) return denied;
	const action = `transport.${step.action}`;
	const tenantId = caller.databaseConfigId;
	try {
		const [refusal, saved] = await stepTransport(caller.scope, id, step, caller);
		if (refusal || !saved) {
			const reason = refusal?.status === 403 ? "not_allowed" : refusal?.code || "refused";
			if (refusal && refusal.status !== 400 && refusal.status !== 404) {
				const outcome = refusal.status === 500 ? "error" : "denied";
				await recordAuditEvent({ action, category: "change", targetType: "transport", targetId: id, metadata: { tenantId, outcome, reason } }).catch(() => undefined);
				for (const entry of refusal.log ?? []) {
					await recordAuditEvent({
						action: `transport.${step.action}.item`,
						category: "change",
						targetType: entry.artifactType,
						targetId: undefined,
						metadata: { tenantId, transportId: id, itemId: entry.itemId, outcome: entry.outcome === "failed" ? "error" : "denied", result: entry.outcome, code: entry.code },
					}).catch(() => undefined);
				}
			}
			if (refusal?.response) return refusal.response;
			return Response.json({ err: refusal?.err || m.OPERATION_FAILED, code: refusal?.code }, { status: refusal?.status ?? 400 });
		}
		await recordAuditEvent({
			action,
			category: "change",
			targetType: "transport",
			targetId: id,
			metadata: {
				tenantId,
				status: saved.after.status,
				previousStatus: saved.before.status,
				targetDatabaseConfigId: saved.after.targetDatabaseConfigId,
				items: saved.after.items.length,
			},
		});
		for (const entry of saved.run?.log ?? []) {
			await recordAuditEvent({
				action: `transport.${step.action}.item`,
				category: "change",
				targetType: entry.artifactType,
				targetId: saved.after.targetDatabaseConfigId,
				metadata: { tenantId, transportId: id, itemId: entry.itemId, outcome: entry.outcome === "failed" ? "error" : "success", result: entry.outcome, code: entry.code },
			});
		}
		return Response.json({ data: { transport: withoutSnapshots(saved.after), log: saved.run?.log ?? [] } });
	} catch (err) {
		consoleLog(`Transport step failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		await recordAuditEvent({ action, category: "change", targetType: "transport", targetId: id, metadata: { tenantId, outcome: "error" } }).catch(() => undefined);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const POST = withResolvedParams(withRouteAccess("transports.manage", POSTHandler, { requireDbConfig: true }));
