import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import type { Actor, AuditRecord } from "@/lib/audit/record";
import type { AlertEventInput } from "@/lib/alerts/emit";
import { consoleLog } from "@/utils/log";
import { mayContain } from "./contain-access";
import { AGENT_IDENTITY_SIGNALS } from "./signals";
import { isContainable, type DetectionDefinition, type DetectionMatch } from "./types";

// SHIELD: agent containment — a detection rule that pulls the kill switch of
// the gateway agent it matched, instead of waiting for someone to read the
// alert and pull it by hand.
//
// It reuses the kill switch (agent-authorization/profiles.ts killAgent): the
// agent's token, tool grants, data authorizations, elevations and mandates
// are revoked, decide.ts denies it from then on, and the kill-switch alert
// fires. Reinstating clears the switch; nothing it revoked comes back.
//
// What a match must be to contain anything:
//
// - The rule's matches name a gateway agent (isContainable): grouped by, or
//   for a sequence done by, the agent of a signal whose agent dimension is
//   an AgentIdentity id (gateway_tool_calls). Coding-agent traces, guard
//   decisions and the like name a client ("claude-code") that many people
//   run, never one enrolled agent, so they cannot contain.
// - The match resolves to exactly one AgentIdentity of the rule's own
//   database config. The lookup is by id and tenant: an id of another
//   tenant's agent is not found, never killed. None, or more than one, is
//   skipped with its reason; the alert is raised either way.
//
// Who acts: the person who last saved the rule (updatedByUserId, else its
// creator). store.ts assertContainAccess makes sure that an enabled
// containing rule was last written by someone holding the kill switch's
// permission; here that person must still hold it, in this environment, at
// the moment of the run, as an API key acts for its creator. Shield360 has no
// system user to record as killedByUserId, and a made-up one would hide whose
// authority it was. The kill reason names the rule, and the audit record's
// actor is the rule (a system actor), with the person beside it.
//
// The bounds: a group in its cooldown is not acted on (run.ts skips it); an
// agent already killed is left as it is; and a run that would kill more than
// MAX_CONTAINED_PER_RULE_RUN agents kills none of them and raises a critical
// alert instead. A rule that suddenly matches much of the fleet is far more
// likely wrong than the fleet compromised.
//
// Latency: rules run on their schedule (scheduleMinutes, at least 5), so an
// agent is contained minutes after it matched, not at once.

export const MAX_CONTAINED_PER_RULE_RUN = 10;
export const CONTAIN_HELD_ALERT_KIND = "detection.containment_held";

const AGENT_ID = /^[A-Za-z0-9_-]{1,64}$/;

export type ContainStatus = "contained" | "already_contained" | "skipped" | "held" | "failed";
export type ContainSkipReason = "unsupported" | "no_agent" | "ambiguous" | "not_found" | "authority_lapsed" | "unavailable";

export type ContainOutcome = { status: ContainStatus; reason?: ContainSkipReason; agentId?: string };

export type ContainRule = {
	id: string;
	name: string;
	version: number;
	organisationId: string;
	projectId: string;
	databaseConfigId: string;
	createdByUserId?: string | null;
	updatedByUserId?: string | null;
};

export type ContainDeps = {
	/** The agents of `tenantId` among `ids`, and whether each is already killed. */
	findAgents: (tenantId: string, ids: string[]) => Promise<{ id: string; killed: boolean }[]>;
	/** Whether `userId` may pull kill switches in `tenantId` now. */
	mayContain: (userId: string, tenantId: string) => Promise<boolean>;
	kill: (tenantId: string, agentId: string, userId: string, reason: string) => Promise<{ revoked: { grants: number; dataAuthorizations: number; mandates: number } }>;
	audit: (record: AuditRecord, actor: Actor) => Promise<void>;
};

/** The distinct agents a match is about. */
export function agentsOf(match: DetectionMatch): string[] {
	return Array.from(new Set(match.parts.filter((part) => part.dimension === "agent" && part.value).map((part) => part.value)));
}

/** Who the rule acts as: whoever last saved it, else whoever made it. */
export const actingUserOf = (rule: Pick<ContainRule, "createdByUserId" | "updatedByUserId">) => rule.updatedByUserId || rule.createdByUserId || null;

export type ContainPlan = {
	/** Per match (by groupKey): what will happen, or `pending` with the agent to kill. */
	outcomes: Map<string, ContainOutcome & { pending?: boolean }>;
	/** Distinct agents the run would kill. */
	toKill: number;
	held: boolean;
	userId: string | null;
};

/**
 * What containing these matches would do, deciding nothing irreversible:
 * each match's agent resolved, the acting person's authority checked, and
 * the cap applied to the agents that would be killed.
 */
export async function planContainment(rule: ContainRule, definition: DetectionDefinition, matches: DetectionMatch[], deps: ContainDeps | undefined): Promise<ContainPlan> {
	const outcomes: ContainPlan["outcomes"] = new Map();
	const all = (outcome: ContainOutcome): ContainPlan => {
		for (const match of matches) outcomes.set(match.groupKey, outcome);
		return { outcomes, toKill: 0, held: false, userId: null };
	};
	if (!matches.length) return { outcomes, toKill: 0, held: false, userId: null };
	if (!isContainable(definition, AGENT_IDENTITY_SIGNALS)) return all({ status: "skipped", reason: "unsupported" });
	if (!deps) return all({ status: "skipped", reason: "unavailable" });
	const userId = actingUserOf(rule);
	if (!userId || !(await deps.mayContain(userId, rule.databaseConfigId).catch(() => false))) return all({ status: "skipped", reason: "authority_lapsed" });

	const wanted = new Map<string, string>();
	for (const match of matches) {
		const agents = agentsOf(match);
		if (!agents.length) outcomes.set(match.groupKey, { status: "skipped", reason: "no_agent" });
		else if (agents.length > 1) outcomes.set(match.groupKey, { status: "skipped", reason: "ambiguous" });
		else if (!AGENT_ID.test(agents[0])) outcomes.set(match.groupKey, { status: "skipped", reason: "not_found" });
		else wanted.set(match.groupKey, agents[0]);
	}
	const ids = Array.from(new Set(wanted.values()));
	const found = ids.length ? await deps.findAgents(rule.databaseConfigId, ids) : [];
	const byId = new Map(found.map((agent) => [agent.id, agent]));
	const toKill = new Set<string>();
	for (const [groupKey, agentId] of Array.from(wanted.entries())) {
		const agent = byId.get(agentId);
		if (!agent) outcomes.set(groupKey, { status: "skipped", reason: "not_found" });
		else if (agent.killed) outcomes.set(groupKey, { status: "already_contained", agentId });
		else {
			outcomes.set(groupKey, { status: "contained", agentId, pending: true });
			toKill.add(agentId);
		}
	}
	if (toKill.size > MAX_CONTAINED_PER_RULE_RUN) {
		for (const [groupKey, outcome] of Array.from(outcomes.entries())) if (outcome.pending) outcomes.set(groupKey, { status: "held", agentId: outcome.agentId });
		return { outcomes, toKill: toKill.size, held: true, userId };
	}
	return { outcomes, toKill: toKill.size, held: false, userId };
}

const actorOf = (rule: ContainRule): Actor => ({
	actorType: "system",
	actorId: rule.id,
	actorEmail: getMessage().DETECTION_CONTAIN_ACTOR(rule.name.slice(0, 120)),
	organisationId: rule.organisationId,
	databaseConfigId: rule.databaseConfigId,
});

/**
 * Carries out a planned containment for one match: kills its agent unless
 * this run already did. Never throws: a kill that fails is recorded as failed,
 * and the scan goes on.
 */
export async function containMatch(rule: ContainRule, plan: ContainPlan, match: DetectionMatch, deps: ContainDeps | undefined, killed: Set<string>): Promise<ContainOutcome | null> {
	const planned = plan.outcomes.get(match.groupKey);
	if (!planned) return null;
	if (!planned.pending || !planned.agentId) return { status: planned.status, ...(planned.reason ? { reason: planned.reason } : {}), ...(planned.agentId ? { agentId: planned.agentId } : {}) };
	const agentId = planned.agentId;
	if (killed.has(agentId)) return { status: "already_contained", agentId };
	if (!deps || !plan.userId) return { status: "skipped", reason: "unavailable", agentId };
	const m = getMessage();
	const metadata = { tenantId: rule.databaseConfigId, ruleId: rule.id, ruleVersion: rule.version, authorisedBy: plan.userId };
	try {
		const result = await deps.kill(rule.databaseConfigId, agentId, plan.userId, m.DETECTION_CONTAIN_REASON(rule.name.slice(0, 120), rule.version));
		killed.add(agentId);
		await deps
			.audit(
				{
					category: "change",
					action: "detection-rule.contain",
					outcome: "success",
					targetType: "agent_identity",
					targetId: agentId,
					metadata: { ...metadata, grants: result.revoked.grants, dataAuthorizations: result.revoked.dataAuthorizations, mandates: result.revoked.mandates },
				},
				actorOf(rule)
			)
			.catch(() => undefined);
		return { status: "contained", agentId };
	} catch (err) {
		consoleLog(`Detection rule ${rule.id} could not contain an agent: ${err instanceof Error ? err.name : "error"}`);
		await deps
			.audit({ category: "change", action: "detection-rule.contain", outcome: "failed", targetType: "agent_identity", targetId: agentId, metadata }, actorOf(rule))
			.catch(() => undefined);
		return { status: "failed", agentId };
	}
}

/** The loud refusal: the rule would have killed more agents than one run may, so it killed none. */
export async function reportHeld(rule: ContainRule, plan: ContainPlan, deps: ContainDeps | undefined, emit: (input: AlertEventInput) => Promise<unknown>, now: Date, windowBucket: number): Promise<void> {
	if (!plan.held) return;
	const m = getMessage();
	await emit({
		organisationId: rule.organisationId,
		projectId: rule.projectId,
		databaseConfigId: rule.databaseConfigId,
		kind: CONTAIN_HELD_ALERT_KIND,
		severity: "critical",
		title: m.DETECTION_CONTAIN_HELD_TITLE(rule.name.slice(0, 120)),
		body: m.DETECTION_CONTAIN_HELD_BODY(plan.toKill, MAX_CONTAINED_PER_RULE_RUN),
		link: `/rule-engine/detections/${encodeURIComponent(rule.id)}`,
		dedupeKey: `detection-contain-held:${rule.id}:${windowBucket}`,
		occurredAt: now,
		attributes: { ruleId: rule.id, ruleVersion: rule.version, agents: plan.toKill, cap: MAX_CONTAINED_PER_RULE_RUN },
	});
	await deps
		?.audit(
			{
				category: "change",
				action: "detection-rule.contain_held",
				outcome: "denied",
				targetType: "detection_rule",
				targetId: rule.id,
				metadata: { tenantId: rule.databaseConfigId, ruleVersion: rule.version, agents: plan.toKill, cap: MAX_CONTAINED_PER_RULE_RUN, ...(plan.userId ? { authorisedBy: plan.userId } : {}) },
			},
			actorOf(rule)
		)
		.catch(() => undefined);
}

// ----------------------------------------------------------------- live

/** Loaded when a rule contains, so the scan does not pull in the authorization stack otherwise. */
export const liveContainDeps: ContainDeps = {
	async findAgents(tenantId, ids) {
		const rows = await prisma.agentIdentity.findMany({
			// Always by tenant as well as id: another tenant's agent is not found.
			where: { databaseConfigId: tenantId, id: { in: ids } },
			select: { id: true, authorizationProfile: { select: { killedAt: true } } },
			take: ids.length,
		});
		return rows.map((row) => ({ id: row.id, killed: !!row.authorizationProfile?.killedAt }));
	},
	async mayContain(userId, tenantId) {
		const { principalForBoundConfig } = await import("@/lib/rbac/permissions");
		const principal = await principalForBoundConfig("user", userId, tenantId);
		return !!principal && mayContain(principal);
	},
	async kill(tenantId, agentId, userId, reason) {
		const { killAgent } = await import("@/lib/platform/agent-authorization/profiles");
		return killAgent(tenantId, agentId, userId, reason);
	},
	async audit(record, actor) {
		const { writeAuditEvent } = await import("@/lib/audit/record");
		await writeAuditEvent(record, actor);
	},
};
