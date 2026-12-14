import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { maskAddress } from "@/lib/platform/analyst/case-investigation/attack-story/assemble";
import { blockRefusal } from "@/lib/platform/edge/block-address";
import { invalidateDelivery } from "@/lib/platform/response-rules/delivery-cache";
import { allowListed, protectionOf } from "@/lib/platform/response-rules/decide";
import { maskTarget } from "@/lib/platform/response-rules/judge";
import { ACTIVE_OUTCOMES, canonical, type ResponseActionView } from "@/lib/platform/response-rules/shared";
import { guardFor, toActionView, type Environment } from "@/lib/platform/response-rules/store";
import { invalidateSecurityCommand } from "@/lib/platform/security-command/read";

// SHIELD: Security command center — Block and Challenge from the live feed or
// the decision queue, as a person's decision on the response rules' own list
// (PR #944), with every guardrail it holds:
//
//   TTL           every block and challenge ends by itself (1 minute to 7 days)
//   allow list    the environment's and Edge's own allow list win
//   protection    no private, loopback or reserved address, nothing wider
//                 than /24 (IPv4) or /48 (IPv6), no address the
//                 organization's people used Shield360 from in the last 7
//                 days, and never the caller's own address
//
// Undo, approve and reject go through the response rules' own route
// (/api/response-rules/actions/<id>). "Dismiss" takes a monitored record or a
// below-threshold AI verdict off the queue: it sets the record's reason and
// never changes what the rule recorded.

export const SCC_RULE_ID = "command-center";

export type SccActRefusal = "invalid" | "not_found" | "mismatch" | "conflict" | "caller_address" | "allow_listed" | "protected";
export type SccActResult = { ok: true; action: ResponseActionView; existing: boolean; network: string } | { ok: false; reason: SccActRefusal };

/** Records a command-center decision may be taken from (the queue's would-block and AI kinds). */
const QUEUE_OUTCOMES = ["monitored", "alerted"];

export async function placeBlock(
	env: Environment,
	input: { op: "block" | "challenge"; target: string; ttlMinutes: number; sourceActionId: string | null },
	userId: string,
	callerAddress: string | null,
	now = new Date()
): Promise<SccActResult> {
	let target = input.target;
	let ttlMinutes = input.ttlMinutes;
	let source: Awaited<ReturnType<typeof prisma.responseAction.findFirst>> = null;
	if (input.sourceActionId) {
		source = await prisma.responseAction.findFirst({ where: { id: input.sourceActionId, databaseConfigId: env.databaseConfigId } });
		if (!source) return { ok: false, reason: "not_found" };
		// The decision is about that record's client, as the caller was shown it
		// (the address, or its network when masked): a different target is refused.
		if (source.targetKind !== "client_ip" || (canonical(source.target) !== canonical(target) && maskTarget("client_ip", source.target) !== target)) return { ok: false, reason: "mismatch" };
		target = source.target;
		ttlMinutes = source.ttlMinutes || ttlMinutes;
	}
	if (blockRefusal(target)) return { ok: false, reason: blockRefusal(target) === "invalid" ? "invalid" : "protected" };
	target = canonical(target);
	// Never the caller's own address, whatever the audit trail holds yet.
	if (callerAddress && !blockRefusal(callerAddress) && protectionOf(target, new Set([canonical(callerAddress)])) === "console_address") return { ok: false, reason: "caller_address" };
	const guard = await guardFor(env, now);
	if (allowListed("client_ip", target, guard.allow)) return { ok: false, reason: "allow_listed" };
	if (protectionOf(target, guard.protectedAddresses)) return { ok: false, reason: "protected" };

	const network = maskAddress(target);
	const decided = async () => {
		if (!source) return;
		await prisma.responseAction.updateMany({
			where: { id: source.id, databaseConfigId: env.databaseConfigId, outcome: { in: QUEUE_OUTCOMES }, reason: null },
			data: { reason: "approved", decidedByUserId: userId },
		});
	};
	// One in force already: a block covers a challenge; the same action is not doubled.
	const active = await prisma.responseAction.findFirst({
		where: { databaseConfigId: env.databaseConfigId, targetKind: "client_ip", target, outcome: { in: input.op === "block" ? ["blocked"] : [...ACTIVE_OUTCOMES] }, expiresAt: { gt: now } },
		orderBy: { createdAt: "desc" },
	});
	if (active) {
		await decided();
		invalidateSecurityCommand(env.databaseConfigId);
		return { ok: true, action: toActionView(active, now), existing: true, network };
	}
	const record = await prisma.responseAction.create({
		data: {
			organisationId: env.organisationId,
			projectId: env.projectId,
			databaseConfigId: env.databaseConfigId,
			ruleId: source?.ruleId ?? SCC_RULE_ID,
			ruleName: source?.ruleName ?? getMessage().SCC_RULE_NAME,
			targetKind: "client_ip",
			target,
			trigger: source?.trigger ?? "waf_matches",
			observed: source?.observed ?? 0,
			threshold: source?.threshold ?? 0,
			windowSeconds: source?.windowSeconds ?? 0,
			summary: {},
			intended: input.op,
			ttlMinutes,
			mode: "enforce",
			outcome: input.op === "block" ? "blocked" : "challenged",
			reason: null,
			decidedBy: "person",
			decidedByUserId: userId,
			expiresAt: new Date(now.getTime() + ttlMinutes * 60_000),
		},
	});
	await decided();
	invalidateDelivery(env.databaseConfigId);
	invalidateSecurityCommand(env.databaseConfigId);
	return { ok: true, action: toActionView(record, now), existing: false, network };
}

/** Takes a would-block record or a below-threshold AI verdict off the queue. */
export async function dismissQueued(env: Environment, actionId: string, userId: string): Promise<{ ok: true } | { ok: false; reason: "not_found" | "conflict" }> {
	const row = await prisma.responseAction.findFirst({ where: { id: actionId, databaseConfigId: env.databaseConfigId }, select: { id: true } });
	if (!row) return { ok: false, reason: "not_found" };
	const { count } = await prisma.responseAction.updateMany({
		where: { id: row.id, databaseConfigId: env.databaseConfigId, outcome: { in: QUEUE_OUTCOMES }, reason: null },
		data: { reason: "dismissed", decidedByUserId: userId },
	});
	if (!count) return { ok: false, reason: "conflict" };
	invalidateSecurityCommand(env.databaseConfigId);
	return { ok: true };
}
