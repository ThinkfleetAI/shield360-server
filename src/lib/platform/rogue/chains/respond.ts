import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import type { AlertEventInput } from "@/lib/alerts/emit";
import { consoleLog } from "@/utils/log";
import { allowListed, protectionOf, type Guard } from "@/lib/platform/response-rules/decide";
import { invalidateDelivery } from "@/lib/platform/response-rules/delivery-cache";
import { ACTIVE_OUTCOMES, RESPONSE_RULES_PATH } from "@/lib/platform/response-rules/shared";
import type { Environment } from "@/lib/platform/response-rules/store";
import { chainSentence } from "../explain";
import type { AiDefenseSettingsView } from "../shared";
import { linkResponse, type MergedChain } from "./store";
import type { LayerEnvironment } from "@/lib/platform/blocking/layers";

// SHIELD: AI Defense — "detect once, block everywhere" for external actors.
// A confirmed chain becomes a response action (response_actions), the record
// response rules already keep, so everything downstream is the path that
// exists: Edge's decisions check (every ~5 s, response-rules/delivery.ts)
// picks up a block or challenge at once, the TTL ends it, the Automatic
// responses tab shows it with Undo, Approve and Reject, the risk scores and
// SOAR playbooks see it. Nothing here talks to Edge directly.
//
// Guardrails, in order (the response rules' own, reused):
//   allow list     the environment's allow list and Edge's: never acted on
//   protection     private, loopback, reserved, wider than /24 or /48, an
//                  address people use the console from: alert only
//   verified bot   a client Edge reports as a crawler and never caught faking
//                  it: alert only
//   once           a chain already acted on is not acted on again while its
//                  action is in force or waiting; one undone or rejected by a
//                  person is never redone for that chain
//   cap            more than the run's room and none are taken (held, one
//                  critical alert)
//   mode           monitor records only; approve waits for a person; auto acts
//
// Fan-out: a block or challenge in force (auto mode, or a person's approval
// of a waiting one) then goes through block everywhere (blocking/service.ts
// blockEverywhere, origin "containment") for the same address, action and
// TTL, so the Defend SDK feed, RASP, external firewalls and host agents
// enforce it too. Edge's part is the response action above (the Edge layer
// finds it in force and links to it), so undoing either one ends both. One
// block per address and environment while it lasts; every fan-out is audited.
//
// A fast-path chain (a trap, RASP plus probing, machine-speed breadth) in
// auto mode is blocked with a short TTL (FAST_TTL_MINUTES, or the setting
// when shorter): it acts on less evidence, so it ends sooner.

export const CHAIN_RULE_ID = "ai_defense.attack_chain";
export const CHAIN_TRIGGER = "attack_chain";
export const FAST_TTL_MINUTES = 15;
export const CHAIN_BLOCKED_ALERT = "ai_security.attacker_contained";
export const CHAIN_PENDING_ALERT = "ai_security.attacker_containment_pending";
export const CHAIN_HELD_ALERT = "ai_security.containment_held";

const TACTIC: Record<string, string> = { recon: "TA0043", probing: "TA0001", exploitation: "TA0002", data_access: "TA0009", host_compromise: "TA0002" };

export const AI_DEFENSE_ACTOR = "shield360:ai-defense";

/**
 * `by` is a person's "Block this chain": the block is theirs (created by them,
 * never their own address), reaching only the environments the route has
 * already checked they hold collector.manage in (blocking/scope.ts resolveScope).
 * Without it the block is AI Defense's own, in the chain's environment.
 */
export type FanOutBy = { userId: string; callerAddress: string | null; environments: LayerEnvironment[] };
export type FanOutRequest = { env: Environment; actor: string; action: "block" | "challenge"; ttlMinutes: number; reason: string; now: Date; by?: FanOutBy };

export type RespondDeps = {
	guard: (env: Environment, now: Date) => Promise<Guard>;
	emit: (input: AlertEventInput) => Promise<unknown>;
	audit: (organisationId: string, action: string, targetId: string, metadata: Record<string, unknown>) => Promise<void>;
	/** Block everywhere for an address already enforced at Edge; the block's id, or null when one is already in force (or nothing to reach). */
	fanOut?: (request: FanOutRequest) => Promise<string | null>;
};

/** The live fan-out: one blockEverywhere call, scoped to the chain's environment. */
export async function fanOutChainBlock(request: FanOutRequest): Promise<string | null> {
	const { env, actor, action, ttlMinutes, reason, now, by } = request;
	const { actorValid } = await import("@/lib/platform/blocking/model");
	if (!actorValid({ kind: "ip", value: actor })) return null;
	const active = await prisma.blockAction.findFirst({
		where: { organisationId: env.organisationId, actorKind: "ip", actorValue: actor, databaseConfigIds: { has: env.databaseConfigId }, undoneAt: null, expiresAt: { gt: now } },
		select: { id: true },
	});
	if (active) return null;
	let environments: LayerEnvironment[];
	if (by) {
		// Only what the route authorized, and only the chain's own environment of the organization.
		environments = by.environments.filter((e) => e.organisationId === env.organisationId && e.databaseConfigId === env.databaseConfigId);
	} else {
		const { environmentsOf } = await import("@/lib/platform/blocking/scope");
		environments = await environmentsOf(env.organisationId, { ids: [env.databaseConfigId] });
	}
	if (!environments.length) return null;
	const { blockEverywhere } = await import("@/lib/platform/blocking/service");
	const view = await blockEverywhere({
		organisationId: env.organisationId,
		userId: by?.userId ?? AI_DEFENSE_ACTOR,
		callerAddress: by?.callerAddress ?? null,
		origin: "containment",
		environments,
		now,
		request: { actor: { kind: "ip", value: actor }, action, paths: [], scope: { kind: "environment" }, ttlMinutes: Math.max(1, ttlMinutes), widenPaths: false, reason: reason.slice(0, 300) },
	});
	return view.id;
}

export const liveRespondDeps: RespondDeps = {
	guard: async (env, now) => (await import("@/lib/platform/response-rules/store")).guardFor(env, now),
	emit: async (input) => (await import("@/lib/alerts/emit")).emitAlertEvent(input),
	audit: async (organisationId, action, targetId, metadata) => {
		const { writeAuditEvent } = await import("@/lib/audit/record");
		await writeAuditEvent({ category: "change", action, outcome: "success", targetType: "response_action", targetId, metadata }, { actorType: "system", actorId: "ai-defense", organisationId }).catch(() => undefined);
	},
	fanOut: fanOutChainBlock,
};

/** Fans one enforced chain action out; audited. Never throws: Edge already has it. */
async function fanOutAction(env: Environment, deps: RespondDeps, record: { id: string; target: string; action: "block" | "challenge"; ttlMinutes: number; stage: string }, now: Date, decidedBy: "rule" | "person", by?: FanOutBy): Promise<string | null> {
	if (!deps.fanOut) return null;
	try {
		const m = getMessage();
		const stage = m.AIDR_STAGE_LABELS[record.stage as keyof typeof m.AIDR_STAGE_LABELS] ?? record.stage;
		const blockId = await deps.fanOut({ env, actor: record.target, action: record.action, ttlMinutes: record.ttlMinutes, reason: m.AIDR_CHAIN_BLOCK_REASON(stage), now, ...(by ? { by } : {}) });
		if (blockId) await deps.audit(env.organisationId, "ai_defense.chain.block_everywhere", record.id, { databaseConfigId: env.databaseConfigId, projectId: env.projectId, blockId, action: record.action, ttlMinutes: record.ttlMinutes, decidedBy, ...(by ? { byUserId: by.userId } : {}) });
		return blockId;
	} catch (err) {
		consoleLog(`AI Defense could not block everywhere: ${err instanceof Error ? err.name : "error"}`);
		return null;
	}
}

/**
 * A person approved a waiting chain action (response-rules actOn "approve"):
 * now in force at Edge, it fans out like an automatic one. Other rules' actions are left alone.
 */
export async function fanOutApprovedAction(env: Environment, action: { id: string; ruleId: string; target: string; targetKind: string; outcome: string; ttlMinutes: number; aiVerdict: unknown }, now = new Date(), deps: RespondDeps = liveRespondDeps): Promise<string | null> {
	if (action.ruleId !== CHAIN_RULE_ID || action.targetKind !== "client_ip" || (action.outcome !== "blocked" && action.outcome !== "challenged")) return null;
	const verdict = action.aiVerdict && typeof action.aiVerdict === "object" ? (action.aiVerdict as { category?: unknown }) : {};
	const stage = Object.entries(TACTIC).find(([, id]) => id === verdict.category)?.[0] ?? "probing";
	return fanOutAction(env, deps, { id: action.id, target: action.target, action: action.outcome === "blocked" ? "block" : "challenge", ttlMinutes: action.ttlMinutes, stage }, now, "person");
}

export type ChainStep = { kind: "skip"; reason: string } | { kind: "act"; outcome: "monitored" | "pending_approval" | "blocked" | "challenged" | "alerted"; reason: string | null; ttlMinutes: number };

/** What to do about one confirmed chain. Pure (the previous action's outcome and the guard are read by the caller). */
export function decideChain(chain: Pick<MergedChain, "actor" | "confirmed" | "state" | "c">, previous: { outcome: string; expired: boolean } | null, activeElsewhere: boolean, guard: Guard, settings: Pick<AiDefenseSettingsView, "chainMode" | "chainAction" | "chainTtlMinutes">): ChainStep {
	if (!chain.confirmed) return { kind: "skip", reason: "not_confirmed" };
	if (previous) {
		if (previous.outcome === "undone" || previous.outcome === "rejected") return { kind: "skip", reason: "person_decided" };
		if (previous.outcome === "monitored" || previous.outcome === "pending_approval" || previous.outcome === "alerted" || previous.outcome === "skipped") return { kind: "skip", reason: "already_recorded" };
		if ((ACTIVE_OUTCOMES as readonly string[]).includes(previous.outcome) && !previous.expired) return { kind: "skip", reason: "in_force" };
	}
	if (activeElsewhere) return { kind: "skip", reason: "already_blocked" };
	const ttlMinutes = chain.c.fastPath ? Math.min(FAST_TTL_MINUTES, settings.chainTtlMinutes) : settings.chainTtlMinutes;
	if (allowListed("client_ip", chain.actor, guard.allow)) return { kind: "skip", reason: "allow_listed" };
	const protection = protectionOf(chain.actor, guard.protectedAddresses);
	const verifiedBot = chain.state.kinds.includes("bot") && !chain.state.fakeBot;
	if (protection || verifiedBot) return { kind: "act", outcome: settings.chainMode === "monitor" ? "monitored" : "alerted", reason: protection ?? "verified_agent", ttlMinutes };
	if (settings.chainMode === "monitor") return { kind: "act", outcome: "monitored", reason: chain.c.fastPath, ttlMinutes };
	if (settings.chainMode === "approve") return { kind: "act", outcome: "pending_approval", reason: chain.c.fastPath, ttlMinutes };
	return { kind: "act", outcome: settings.chainAction === "challenge" ? "challenged" : "blocked", reason: chain.c.fastPath, ttlMinutes };
}

export type ChainRunSummary = { monitored: number; pending: number; blocked: number; alerted: number; held: number; skipped: number };

/** Acts on the confirmed chains of one environment. `room` is the run's remaining cap. Never throws for one chain. */
export async function respondToChains(env: Environment, chains: MergedChain[], settings: AiDefenseSettingsView, now: Date, room: number, deps: RespondDeps = liveRespondDeps): Promise<ChainRunSummary> {
	const summary: ChainRunSummary = { monitored: 0, pending: 0, blocked: 0, alerted: 0, held: 0, skipped: 0 };
	const confirmed = chains.filter((c) => c.confirmed);
	summary.skipped = chains.length - confirmed.length;
	if (!confirmed.length) return summary;
	const m = getMessage();
	const tenantId = env.databaseConfigId;
	const [previous, active, guard] = await Promise.all([
		prisma.responseAction.findMany({ where: { databaseConfigId: tenantId, id: { in: confirmed.map((c) => c.responseActionId).filter((x): x is string => !!x) } }, select: { id: true, outcome: true, expiresAt: true } }),
		prisma.responseAction.findMany({ where: { databaseConfigId: tenantId, targetKind: "client_ip", target: { in: confirmed.map((c) => c.actor) }, outcome: { in: [...ACTIVE_OUTCOMES, "pending_approval"] }, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }, select: { id: true, target: true } }),
		deps.guard(env, now),
	]);
	const prevById = new Map(previous.map((p) => [p.id, { outcome: p.outcome, expired: !!p.expiresAt && p.expiresAt <= now }]));
	const steps = confirmed.map((chain) => {
		const prev = chain.responseActionId ? (prevById.get(chain.responseActionId) ?? null) : null;
		const elsewhere = active.some((a) => a.target === chain.actor && a.id !== chain.responseActionId);
		return { chain, step: decideChain(chain, prev, elsewhere, guard, settings) };
	});
	const acting = steps.filter((s) => s.step.kind === "act" && (s.step.outcome === "blocked" || s.step.outcome === "challenged" || s.step.outcome === "pending_approval"));
	const held = acting.length > room;
	if (held) {
		summary.held = acting.length;
		await deps
			.emit({ organisationId: env.organisationId, projectId: env.projectId, databaseConfigId: tenantId, kind: CHAIN_HELD_ALERT, severity: "critical", title: m.AIDR_CHAIN_HELD_TITLE(acting.length, room), body: m.AIDR_HELD_BODY, link: RESPONSE_RULES_PATH, dedupeKey: `aid-chain-held:${tenantId}:${Math.floor(now.getTime() / 600_000)}`, attributes: { actors: acting.length, cap: room } })
			.catch(() => undefined);
	}
	for (const { chain, step } of steps) {
		if (step.kind === "skip") {
			summary.skipped += 1;
			continue;
		}
		const enforcing = step.outcome === "blocked" || step.outcome === "challenged";
		if (held && (enforcing || step.outcome === "pending_approval")) continue;
		try {
			const ttc = Math.max(0, now.getTime() - chain.detectedAt.getTime());
			const sentence = chainSentence({ actor: chain.actor, stage: chain.c.stage, pace: chain.c.pace, breadth: chain.c.breadth, mutation: chain.c.mutation, likelihood: chain.c.likelihood, reasons: chain.c.reasons, fastPath: chain.c.fastPath });
			const record = await prisma.responseAction.create({
				data: {
					organisationId: env.organisationId,
					projectId: env.projectId,
					databaseConfigId: tenantId,
					ruleId: CHAIN_RULE_ID,
					ruleName: m.AIDR_CHAIN_RULE_NAME,
					targetKind: "client_ip",
					target: chain.actor,
					trigger: CHAIN_TRIGGER,
					observed: Math.round(chain.c.likelihood * 100),
					threshold: Math.round(settings.chainThreshold * 100),
					windowSeconds: Math.min(3600, Math.max(1, Math.round((chain.state.lastMs - chain.state.firstMs) / 1000))),
					summary: { requests: chain.state.requests, not_found: chain.state.notFound, paths: chain.state.paths.length, waf: chain.state.wafEvents, rasp_findings: chain.state.raspFindings, decoys: chain.state.decoyHits + chain.state.trapHits, mutation: chain.c.mutation, time_to_contain_ms: ttc },
					intended: settings.chainAction,
					ttlMinutes: step.ttlMinutes,
					mode: settings.chainMode === "monitor" ? "monitor" : "enforce",
					outcome: step.outcome,
					reason: step.reason,
					decidedBy: "rule",
					aiVerdict: { isAttack: true, confidence: chain.c.likelihood, category: TACTIC[chain.c.stage] ?? chain.c.stage, reasoning: sentence.slice(0, 500), model: "shield360-ai-defense" },
					expiresAt: enforcing ? new Date(now.getTime() + step.ttlMinutes * 60_000) : null,
				},
				select: { id: true },
			});
			if (enforcing) {
				invalidateDelivery(tenantId);
				consoleLog(`AI Defense: attacker ${step.outcome} ${ttc} ms after detection (Edge applies it on its next decisions check, about 5 s).`);
			}
			await linkResponse(tenantId, chain.id, record.id, enforcing ? Math.min(ttc, 2_147_000_000) : null);
			if (enforcing) await fanOutAction(env, deps, { id: record.id, target: chain.actor, action: step.outcome === "blocked" ? "block" : "challenge", ttlMinutes: step.ttlMinutes, stage: chain.c.stage }, now, "rule");
			await import("@/lib/security/playbooks/hook")
				.then(({ playbooksOnResponseAction }) => playbooksOnResponseAction(env, { id: record.id, ruleName: m.AIDR_CHAIN_RULE_NAME, targetKind: "client_ip", target: chain.actor, trigger: CHAIN_TRIGGER, outcome: step.outcome }))
				.catch(() => undefined);
			await deps.audit(env.organisationId, `ai_defense.chain.${step.outcome}`, record.id, { databaseConfigId: tenantId, projectId: env.projectId, targetKind: "client_ip", target: chain.actor, stage: chain.c.stage, likelihood: chain.c.likelihood, fastPath: chain.c.fastPath ?? undefined, reason: step.reason ?? undefined, mode: settings.chainMode, timeToContainMs: enforcing ? ttc : undefined, expiresInMinutes: enforcing ? step.ttlMinutes : undefined });
			if (step.outcome === "monitored") summary.monitored += 1;
			else if (step.outcome === "pending_approval") summary.pending += 1;
			else if (step.outcome === "alerted") summary.alerted += 1;
			else summary.blocked += 1;
			if (step.outcome !== "monitored") {
				// No address in titles or attributes: they go to every channel.
				await deps
					.emit({
						organisationId: env.organisationId,
						projectId: env.projectId,
						databaseConfigId: tenantId,
						kind: step.outcome === "pending_approval" ? CHAIN_PENDING_ALERT : CHAIN_BLOCKED_ALERT,
						severity: enforcing ? "critical" : "warning",
						title: m.AIDR_CHAIN_ALERT_TITLE(m.AIDR_STAGE_LABELS[chain.c.stage], m.RESPONSE_OUTCOME_LABELS[step.outcome]),
						body: m.AIDR_CHAIN_ALERT_BODY(Math.round(chain.c.likelihood * 100), m.AIDR_PACE_LABELS[chain.c.pace], chain.c.breadth, chain.c.mutation),
						link: RESPONSE_RULES_PATH,
						dedupeKey: `aid-chain:${record.id}`,
						attributes: { stage: chain.c.stage, outcome: step.outcome, likelihood: chain.c.likelihood, fastPath: chain.c.fastPath ?? "none", timeToContainMs: ttc },
					})
					.catch(() => undefined);
			}
		} catch (err) {
			consoleLog(`AI Defense could not record a chain response: ${err instanceof Error ? err.name : "error"}`);
		}
	}
	return summary;
}

export type BlockResult = { ok: true; responseActionId: string; blockId: string | null } | { ok: false; reason: "not_found" | "caller_address" | "allow_listed" | "protected" | "in_force" };

/**
 * A person's "contain" on a chain ("Block this chain"): a block or challenge
 * (the setting) for the setting's TTL, through the same guarded record, then
 * fanned out through block everywhere as that person (origin "containment"),
 * so the Defend SDK feed, RASP, external firewalls and host agents enforce it
 * too, with the same TTL, undo (either one ends both) and audit. Never the
 * caller's own address, an allow-listed one or a protected one. The route has
 * checked who may: collector.manage in the environment's project, as every
 * other blockEverywhere caller (`environments` is what that check resolved).
 */
export async function blockChainNow(env: Environment, chainId: string, userId: string, callerAddress: string | null, settings: AiDefenseSettingsView, now = new Date(), deps: RespondDeps = liveRespondDeps, environments: LayerEnvironment[] = []): Promise<BlockResult> {
	const m = getMessage();
	const chain = await prisma.attackChain.findFirst({ where: { id: chainId, databaseConfigId: env.databaseConfigId } });
	if (!chain) return { ok: false, reason: "not_found" };
	const guard = await deps.guard(env, now);
	if (callerAddress && protectionOf(chain.actor, new Set([callerAddress])) === "console_address") return { ok: false, reason: "caller_address" };
	if (allowListed("client_ip", chain.actor, guard.allow)) return { ok: false, reason: "allow_listed" };
	if (protectionOf(chain.actor, guard.protectedAddresses)) return { ok: false, reason: "protected" };
	const active = await prisma.responseAction.findFirst({ where: { databaseConfigId: env.databaseConfigId, targetKind: "client_ip", target: chain.actor, outcome: { in: [...ACTIVE_OUTCOMES] }, expiresAt: { gt: now } }, select: { id: true } });
	if (active) return { ok: false, reason: "in_force" };
	const outcome = settings.chainAction === "challenge" ? "challenged" : "blocked";
	const record = await prisma.responseAction.create({
		data: {
			organisationId: env.organisationId,
			projectId: env.projectId,
			databaseConfigId: env.databaseConfigId,
			ruleId: CHAIN_RULE_ID,
			ruleName: m.AIDR_CHAIN_RULE_NAME,
			targetKind: "client_ip",
			target: chain.actor,
			trigger: CHAIN_TRIGGER,
			observed: Math.round(chain.likelihood * 100),
			threshold: Math.round(settings.chainThreshold * 100),
			windowSeconds: Math.min(3600, Math.max(1, Math.round((chain.lastSeen.getTime() - chain.firstSeen.getTime()) / 1000))),
			summary: { paths: chain.breadth, mutation: chain.mutation },
			intended: settings.chainAction,
			ttlMinutes: settings.chainTtlMinutes,
			mode: "enforce",
			outcome,
			reason: null,
			decidedBy: "person",
			decidedByUserId: userId,
			expiresAt: new Date(now.getTime() + settings.chainTtlMinutes * 60_000),
		},
		select: { id: true },
	});
	invalidateDelivery(env.databaseConfigId);
	await linkResponse(env.databaseConfigId, chain.id, record.id, null);
	const blockId = await fanOutAction(env, deps, { id: record.id, target: chain.actor, action: settings.chainAction === "challenge" ? "challenge" : "block", ttlMinutes: settings.chainTtlMinutes, stage: chain.stage }, now, "person", { userId, callerAddress, environments });
	return { ok: true, responseActionId: record.id, blockId };
}
