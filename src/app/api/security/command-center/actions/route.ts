import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { canSeeClientIps } from "@/lib/platform/edge/block-address";
import { invalid, malformed, NO_STORE, readJson, responseCaller } from "@/lib/platform/response-rules/http";
import { dismissQueued, placeBlock } from "@/lib/platform/security-command/act";
import { parseSccAct } from "@/lib/platform/security-command/shared";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: Security command center — POST /api/security/command-center/actions
//   { op: "block" | "challenge", target, ttlMinutes?, sourceActionId? }
//     a person's challenge or block of one client address or network, on the
//     response rules' list, for its TTL, with their guardrails (allow list,
//     private ranges, nothing wider than /24 or /48, addresses the
//     organization's people used in the last 7 days, the caller's own).
//     With sourceActionId: the approval of a queued record (would-block or a
//     below-threshold AI verdict); its client and TTL.
//   { op: "dismiss", actionId } — takes a queued record off the queue.
// Needs collector.manage, in the environment's own organization. Someone who
// may not see full client addresses may act only on networks (or approve a
// queued record they were shown masked). The audit
// record holds the client's network, not its address.

const STATUS = { invalid: 409, not_found: 404, mismatch: 409, conflict: 409, caller_address: 409, allow_listed: 409, protected: 409 } as const;

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await readJson(request);
	if (!parsed.ok) return malformed();
	const input = parseSccAct(parsed.body);
	if ("field" in input) return invalid(input.field);
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	try {
		if (input.op === "dismiss") {
			const result = await dismissQueued(caller.env, input.actionId, caller.userId);
			if (!result.ok) return Response.json({ err: m.SCC_ACT_REFUSED[result.reason], reason: result.reason }, { status: STATUS[result.reason], headers: NO_STORE });
			await recordAuditEvent({ action: "security_command.dismiss", targetType: "response_action", targetId: input.actionId, metadata: { tenantId: caller.env.databaseConfigId } }).catch(() => undefined);
			return Response.json({ data: { dismissed: true } }, { headers: NO_STORE });
		}
		// A full address only from someone who may see full addresses: no probing with one.
		if (!input.sourceActionId && !input.target.includes("/") && !(await canSeeClientIps(request))) return Response.json({ err: m.SCC_ACT_ADDRESS_HIDDEN }, { status: 403, headers: NO_STORE });
		const result = await placeBlock(caller.env, input, caller.userId, caller.callerAddress);
		if (!result.ok) return Response.json({ err: m.SCC_ACT_REFUSED[result.reason], reason: result.reason }, { status: STATUS[result.reason], headers: NO_STORE });
		await recordAuditEvent({
			action: `security_command.${input.op}`,
			targetType: "response_action",
			targetId: result.action.id,
			metadata: { tenantId: caller.env.databaseConfigId, network: result.network, ttlMinutes: input.ttlMinutes, existing: result.existing, fromQueue: !!input.sourceActionId },
		}).catch(() => undefined);
		return Response.json(
			{ data: { id: result.action.id, outcome: result.action.outcome, expiresAt: result.action.expiresAt, existing: result.existing } },
			{ status: result.existing ? 200 : 201, headers: NO_STORE }
		);
	} catch (err) {
		consoleLog(`Security command center action failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.SCC_ACT_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const POST = withAudit(withRouteAccess("collector.manage", POSTHandler, { requireDbConfig: true }));
