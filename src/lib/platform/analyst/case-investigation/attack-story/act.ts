import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { unsealSubject } from "@/lib/platform/cases/subjects";
import { blockRefusal } from "@/lib/platform/edge/block-address";
import { allowListed, protectionOf } from "@/lib/platform/response-rules/decide";
import { ACTIVE_OUTCOMES, canonical, type ResponseActionView, type ResponseTrigger } from "@/lib/platform/response-rules/shared";
import { guardFor, toActionView, type Environment } from "@/lib/platform/response-rules/store";
import { maskAddress } from "./assemble";
import type { StoryActInput } from "./input";
import type { StoryStage } from "./types";

export { parseStoryAct, type StoryActInput } from "./input";
import { parseStory } from "./view";

// SHIELD: AI attack story — "Block this" and "Challenge" on a step. The
// client is sent to Edge through the response rules' own list (PR #944), as
// a person's decision, with every guardrail they hold:
//
//   TTL           every block and challenge ends by itself
//   allow list    the environment's and Edge's own allow list win
//   protection    no private, loopback or reserved address, nothing wider
//                 than /24 (IPv4) or /48 (IPv6), no address the
//                 organization's people used Shield360 from in the last 7
//                 days, and never the caller's own address
//
// The record names no case: the response-rules list shows a person's block
// of an address, not who a case is about.

export const STORY_RULE_ID = "attack-story";

export type StoryActRefusal = "not_found" | "no_target" | "invalid" | "caller_address" | "allow_listed" | "protected";
export type StoryActResult = { ok: true; action: ResponseActionView; existing: boolean; network: string } | { ok: false; reason: StoryActRefusal };

const TRIGGER_OF: Partial<Record<StoryStage, ResponseTrigger>> = { recon: "path_scan", exploit: "waf_matches", outcome: "waf_matches", entry: "request_rate" };

export async function actOnStoryStep(env: Environment, caseId: string, input: StoryActInput, userId: string, callerAddress: string | null, now = new Date()): Promise<StoryActResult> {
	const row = await prisma.analystAttackStory.findFirst({ where: { caseId, databaseConfigId: env.databaseConfigId }, select: { story: true, targetSealed: true } });
	const story = parseStory(row?.story);
	const step = story?.steps.find((s) => s.id === input.stepId);
	if (!row || !story || !step) return { ok: false, reason: "not_found" };
	const raw = unsealSubject(row.targetSealed);
	if (!raw) return { ok: false, reason: "no_target" };
	if (blockRefusal(raw)) return { ok: false, reason: blockRefusal(raw) === "invalid" ? "invalid" : "protected" };
	const target = canonical(raw);
	// Never the caller's own address, whatever the audit trail holds yet.
	if (callerAddress && !blockRefusal(callerAddress) && protectionOf(target, new Set([canonical(callerAddress)])) === "console_address") return { ok: false, reason: "caller_address" };
	const guard = await guardFor(env, now);
	if (allowListed("client_ip", target, guard.allow)) return { ok: false, reason: "allow_listed" };
	if (protectionOf(target, guard.protectedAddresses)) return { ok: false, reason: "protected" };

	const outcome = input.action === "block" ? "blocked" : "challenged";
	const network = maskAddress(target);
	// One in force already: a block covers a challenge; the same action is not doubled.
	const active = await prisma.responseAction.findFirst({
		where: { databaseConfigId: env.databaseConfigId, targetKind: "client_ip", target, outcome: { in: input.action === "block" ? ["blocked"] : [...ACTIVE_OUTCOMES] }, expiresAt: { gt: now } },
		orderBy: { createdAt: "desc" },
	});
	if (active) return { ok: true, action: toActionView(active, now), existing: true, network };

	const record = await prisma.responseAction.create({
		data: {
			organisationId: env.organisationId,
			projectId: env.projectId,
			databaseConfigId: env.databaseConfigId,
			ruleId: STORY_RULE_ID,
			ruleName: getMessage().ATTACK_STORY_RULE_NAME,
			targetKind: "client_ip",
			target,
			trigger: TRIGGER_OF[step.stage] ?? "waf_matches",
			observed: step.evidence.length,
			threshold: 0,
			windowSeconds: 0,
			summary: {},
			intended: input.action,
			ttlMinutes: input.ttlMinutes,
			mode: "enforce",
			outcome,
			reason: null,
			decidedBy: "person",
			decidedByUserId: userId,
			expiresAt: new Date(now.getTime() + input.ttlMinutes * 60_000),
		},
	});
	return { ok: true, action: toActionView(record, now), existing: false, network };
}
