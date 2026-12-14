import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { consoleLog } from "@/utils/log";
import type { AlertMessage } from "@/lib/alerts/channels/format";
import type { SendDeps } from "@/lib/alerts/channels/send";
import type { StepActions, StepContext, StepOutcome } from "./engine";
import { TICKET_CHANNEL_TYPES, type CaseSeverity, type RunContext } from "./shared";

// SHIELD: SOAR playbooks — the step catalog, each a thin wrapper over an
// action the product already has. Nothing here reaches a system the product
// does not already reach:
//
//   enrich_geo        the country and network owner Edge itself recorded for
//                     the client (shield360.edge.geo.country, .as.number)
//   enrich_intel      the environment's own threat-intel indicators
//   investigate       the analyst's "Investigate now" for an alert, or the AI
//                     investigator for a case, under their switches and caps
//   attack_story      the AI attack story of a case
//   contain_block /   a response action at Edge for a TTL, checked as an
//   contain_challenge attack story's "Block" is: never a private, too-wide,
//                     allow-listed or console address; one already in force
//                     is not doubled
//   contain_agent     the kill switch, recorded in the agent's stop record
//   revoke_agent_key  the agent model key Edge saw, revoked as by hand
//   notify / ticket   the alert channels' own sender (safe-fetch, signed
//                     webhooks); a ticket only to a webhook or PagerDuty channel
//   case              open, or attach to, a case; assign; set its severity
//
// What a step records is safe to show anyone who may read playbooks: channel
// names, reason codes, TTLs. An address is never written into a step's detail.

const done = (detail?: string, context?: Partial<RunContext>): StepOutcome => ({ status: "done", detail, ...(context ? { context } : {}) });
const skipped = (reason: string, context?: Partial<RunContext>): StepOutcome => ({ status: "skipped", reason, ...(context ? { context } : {}) });
const failed = (reason: string, detail?: string): StepOutcome => ({ status: "failed", reason, detail });

const AGENT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const SYSTEM_ACTOR = (ctx: StepContext) => ctx.actorUserId;

async function audit(ctx: StepContext, action: string, outcome: "success" | "failed", metadata: Record<string, unknown> = {}) {
	const { writeAuditEvent } = await import("@/lib/audit/record");
	await writeAuditEvent(
		{
			category: "change",
			action,
			outcome,
			targetType: "security_playbook",
			targetId: ctx.playbook.id,
			metadata: { projectId: ctx.playbook.projectId, runId: ctx.run.id, step: ctx.index + 1, ...(ctx.actorUserId ? { onBehalfOf: ctx.actorUserId } : {}), ...metadata },
		},
		{ actorType: "system", organisationId: ctx.playbook.organisationId, databaseConfigId: ctx.playbook.databaseConfigId }
	).catch((err: unknown) => consoleLog(`Playbook audit failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`));
}

async function alertOf(ctx: StepContext) {
	if (ctx.run.subject.type !== "alert") return null;
	return prisma.alertEvent.findFirst({
		where: { id: ctx.run.subject.id, organisationId: ctx.playbook.organisationId, OR: [{ projectId: ctx.playbook.projectId }, { projectId: null }] },
	});
}

/**
 * The client address a run is about: the trigger's own (a response action's
 * target, a threat-intel match's client), else the client Edge saw making a
 * RASP alert's attack, else the client a case is about. Never an address
 * from an alert's free text.
 */
export async function targetOf(ctx: StepContext): Promise<string | null> {
	const s = ctx.run.subject;
	if (s.target) return s.target;
	if (s.type === "alert") {
		const alert = await alertOf(ctx);
		if (!alert) return null;
		const attrs = alert.attributes && typeof alert.attributes === "object" ? (alert.attributes as Record<string, unknown>) : {};
		if (typeof attrs.clientIp === "string" && attrs.clientIp) return attrs.clientIp;
		const { actorWindow, edgeFiltersFor, responseTarget } = await import("@/lib/platform/analyst/response");
		const target = responseTarget(alert);
		const filters = target ? edgeFiltersFor(target) : null;
		if (!filters) return null;
		const { readEdgeActors } = await import("@/lib/security/runtime-events/read");
		const { blockRefusal } = await import("@/lib/platform/edge/block-address");
		const actors = await readEdgeActors(ctx.playbook.databaseConfigId, actorWindow(alert, ctx.now), filters).catch(() => []);
		return actors.find((a) => !blockRefusal(a.address))?.address ?? null;
	}
	const caseId = s.caseId ?? ctx.context.caseId;
	if (caseId) {
		const { unsealSubject } = await import("@/lib/platform/cases/subjects");
		const row = await prisma.securityCase.findFirst({ where: { id: caseId, databaseConfigId: ctx.playbook.databaseConfigId }, select: { subjectType: true, subjectSealed: true, attackStory: { select: { targetSealed: true } } } });
		const story = row?.attackStory?.targetSealed ? unsealSubject(row.attackStory.targetSealed) : null;
		if (story) return story;
		if (row?.subjectType === "machine" && row.subjectSealed) {
			const raw = unsealSubject(row.subjectSealed);
			const { isAddressOrCidr } = await import("@/lib/platform/edge/waf-settings");
			if (raw && isAddressOrCidr(raw)) return raw;
		}
	}
	return null;
}

// ---------------------------------------------------------------- enrich

/** The country and network owner Edge last recorded for an address, from the last day of its requests. */
async function enrichGeo(ctx: StepContext): Promise<StepOutcome> {
	const target = await targetOf(ctx);
	if (!target) return skipped("no_target");
	const { clientNetworkOf } = await import("@/lib/security/risk/score");
	const { queryScopedTracesSql, traceReadScope } = await import("@/lib/platform/traces/clickhouse-read");
	const { EDGE_SERVICE } = await import("@/lib/security/edge-traffic/shared");
	const scope = await traceReadScope(ctx.playbook.databaseConfigId);
	const sa = (k: string) => `SpanAttributes['${k}']`;
	const sql = `SELECT any(${sa("shield360.edge.geo.country")}) AS country, any(toUInt32OrZero(${sa("shield360.edge.as.number")})) AS asn, any(${sa("shield360.edge.as.org")}) AS org FROM ${scope.table} WHERE Timestamp >= toDateTime64({start:UInt64}, 9) AND ServiceName = {service:String} AND (${sa("shield360.edge.client.ip")} = {ip:String} OR ${sa("shield360.edge.client.network")} = {net:String}) AND ${sa("shield360.edge.geo.country")} != ''`;
	const { data, err } = await queryScopedTracesSql(sql, scope, ctx.playbook.databaseConfigId, {
		query_params: { start: Math.floor((ctx.now.getTime() - 86_400_000) / 1000), service: EDGE_SERVICE, ip: target.split("/")[0], net: clientNetworkOf(target) ?? target },
		clickhouse_settings: { max_execution_time: 10 },
	});
	if (err) return failed("read_failed");
	const row = (Array.isArray(data) ? data[0] : null) as Record<string, unknown> | null;
	const country = typeof row?.country === "string" ? row.country.toUpperCase().slice(0, 2) : "";
	if (!country) return skipped("no_geo");
	const geo = { country, asn: Number(row?.asn) || 0, asOrg: typeof row?.org === "string" ? row.org.slice(0, 120) : "" };
	return done(getMessage().PB_DETAIL_GEO(geo.country, geo.asn ? `AS${geo.asn}` : ""), { geo });
}

async function enrichIntel(ctx: StepContext): Promise<StepOutcome> {
	const values = [await targetOf(ctx), ctx.run.subject.indicator].filter((v): v is string => !!v);
	if (!values.length) return skipped("no_target", { intel: { matched: false, confidence: 0, sources: [], indicators: 0 } });
	const { lookupValues } = await import("@/lib/security/threat-intel/store");
	const found = (await lookupValues(ctx.playbook.databaseConfigId, values, ctx.now)).flatMap((r) => r.matches);
	const intel = { matched: found.length > 0, confidence: found.reduce((a, i) => Math.max(a, i.confidence), 0), sources: Array.from(new Set(found.map((i) => i.source))).slice(0, 5), indicators: found.length };
	const m = getMessage();
	return done(intel.matched ? m.PB_DETAIL_INTEL_HIT(intel.indicators, intel.confidence) : m.PB_DETAIL_INTEL_MISS, { intel });
}

async function investigate(ctx: StepContext): Promise<StepOutcome> {
	const actor = SYSTEM_ACTOR(ctx);
	if (!actor) return skipped("authority_lapsed");
	const caseId = ctx.run.subject.caseId ?? ctx.context.caseId;
	if (ctx.run.subject.type === "case" || (caseId && ctx.run.subject.type !== "alert")) {
		if (!caseId) return skipped("not_applicable");
		const { requestCaseInvestigation } = await import("@/lib/platform/analyst/case-investigation/queue");
		const refused = await requestCaseInvestigation(ctx.playbook.databaseConfigId, caseId, actor, "", ctx.now);
		if (refused) return skipped(refused.status === 409 ? "analyst_unavailable" : refused.status === 429 || refused.status === 402 ? "analyst_budget" : "not_found");
		await audit(ctx, "playbook.step.investigate", "success", { caseId });
		return done(getMessage().PB_DETAIL_INVESTIGATION);
	}
	const alert = await alertOf(ctx);
	if (!alert) return skipped("not_applicable");
	const { getAnalystSettings } = await import("@/lib/platform/analyst/settings");
	if (!(await getAnalystSettings(ctx.playbook.organisationId)).enabled) return skipped("analyst_unavailable");
	const { requestInvestigation } = await import("@/lib/platform/analyst/investigation/enqueue");
	const result = await requestInvestigation({ organisationId: ctx.playbook.organisationId, projectId: ctx.playbook.projectId }, alert.id, actor, ctx.now);
	if (!result.ok) return skipped(result.why === "already_done" || result.why === "already_queued" ? "already_investigated" : "analyst_unavailable");
	await audit(ctx, "playbook.step.investigate", "success", { alertId: alert.id });
	return done(getMessage().PB_DETAIL_INVESTIGATION);
}

async function attackStory(ctx: StepContext): Promise<StepOutcome> {
	const caseId = ctx.run.subject.caseId ?? ctx.context.caseId;
	if (!caseId) return skipped("no_case");
	const actor = SYSTEM_ACTOR(ctx);
	if (!actor) return skipped("authority_lapsed");
	const { requestAttackStory } = await import("@/lib/platform/analyst/case-investigation/attack-story/queue");
	const refused = await requestAttackStory(ctx.playbook.databaseConfigId, caseId, actor, 24, ctx.now);
	if (refused) return skipped(refused.status === 429 || refused.status === 402 ? "analyst_budget" : "analyst_unavailable");
	return done(getMessage().PB_DETAIL_STORY);
}

// ---------------------------------------------------------------- contain

/** The response actions' guardrails for an address, then one in force for its TTL. */
async function containClient(ctx: StepContext, action: "block" | "challenge"): Promise<StepOutcome> {
	const raw = await targetOf(ctx);
	if (!raw) return skipped("no_target");
	const { blockRefusal } = await import("@/lib/platform/edge/block-address");
	const { canonical, ACTIVE_OUTCOMES } = await import("@/lib/platform/response-rules/shared");
	const { allowListed, protectionOf } = await import("@/lib/platform/response-rules/decide");
	const { guardFor } = await import("@/lib/platform/response-rules/store");
	if (blockRefusal(raw)) return skipped("protected_address");
	const target = canonical(raw);
	const env = { databaseConfigId: ctx.playbook.databaseConfigId, projectId: ctx.playbook.projectId, organisationId: ctx.playbook.organisationId };
	const guard = await guardFor(env, ctx.now);
	if (allowListed("client_ip", target, guard.allow)) return skipped("allow_listed");
	if (protectionOf(target, guard.protectedAddresses)) return skipped("protected_address");
	const ttlMinutes = ctx.step.ttlMinutes ?? 60;
	const m = getMessage();
	const active = await prisma.responseAction.findFirst({
		where: { databaseConfigId: env.databaseConfigId, targetKind: "client_ip", target, outcome: { in: action === "block" ? ["blocked"] : [...ACTIVE_OUTCOMES] }, expiresAt: { gt: ctx.now } },
		select: { id: true },
	});
	if (active) return skipped("already_contained");
	const approved = ctx.step.auto !== true;
	const trigger = ctx.run.subject.responseTrigger && /^[a-z_]{1,32}$/.test(ctx.run.subject.responseTrigger) ? ctx.run.subject.responseTrigger : "waf_matches";
	const record = await prisma.responseAction.create({
		data: {
			organisationId: env.organisationId,
			projectId: env.projectId,
			databaseConfigId: env.databaseConfigId,
			ruleId: PLAYBOOK_RULE_ID,
			ruleName: m.PB_RULE_NAME(ctx.playbook.name).slice(0, 120),
			targetKind: "client_ip",
			target,
			trigger,
			observed: 0,
			threshold: 0,
			windowSeconds: 0,
			summary: { runId: ctx.run.id },
			intended: action,
			ttlMinutes,
			mode: "enforce",
			outcome: action === "block" ? "blocked" : "challenged",
			reason: null,
			decidedBy: approved ? "person" : "rule",
			decidedByUserId: ctx.actorUserId,
			expiresAt: new Date(ctx.now.getTime() + ttlMinutes * 60_000),
		},
		select: { id: true },
	});
	const { invalidateDelivery } = await import("@/lib/platform/response-rules/delivery-cache");
	invalidateDelivery(env.databaseConfigId);
	await audit(ctx, `playbook.step.${action}`, "success", { responseActionId: record.id, target, expiresInMinutes: ttlMinutes, tenantId: env.databaseConfigId });
	return done(action === "block" ? m.PB_DETAIL_BLOCKED(ttlMinutes) : m.PB_DETAIL_CHALLENGED(ttlMinutes));
}

/** response_actions.rule_id of what a playbook did, so the response rules' list can name it. */
export const PLAYBOOK_RULE_ID = "playbook";

async function agentIdOf(ctx: StepContext): Promise<string | null> {
	if (ctx.run.subject.agentId && AGENT_ID.test(ctx.run.subject.agentId)) return ctx.run.subject.agentId;
	const alert = await alertOf(ctx);
	const attrs = alert?.attributes && typeof alert.attributes === "object" ? (alert.attributes as Record<string, unknown>) : {};
	return typeof attrs.agentId === "string" && AGENT_ID.test(attrs.agentId) ? attrs.agentId : null;
}

async function containAgent(ctx: StepContext): Promise<StepOutcome> {
	const agentId = await agentIdOf(ctx);
	if (!agentId) return skipped("no_agent");
	if (!ctx.actorUserId) return failed("authority_lapsed");
	const { liveContainDeps } = await import("@/lib/platform/detections/contain");
	const [agent] = await liveContainDeps.findAgents(ctx.playbook.databaseConfigId, [agentId]);
	if (!agent) return skipped("not_found");
	if (agent.killed) return skipped("already_contained");
	await liveContainDeps.kill(ctx.playbook.databaseConfigId, agent.id, ctx.actorUserId, getMessage().PB_CONTAIN_REASON(ctx.playbook.name.slice(0, 120)).slice(0, 500));
	await audit(ctx, "playbook.step.contain_agent", "success", { agentId: agent.id });
	return done(getMessage().PB_DETAIL_AGENT_STOPPED);
}

async function revokeAgentKey(ctx: StepContext): Promise<StepOutcome> {
	const keyId = ctx.run.subject.agentKeyId;
	if (!keyId || !AGENT_ID.test(keyId)) return skipped("no_agent_key");
	if (!ctx.actorUserId) return failed("authority_lapsed");
	const key = await prisma.agentModelKey.findFirst({ where: { id: keyId, databaseConfigId: ctx.playbook.databaseConfigId }, select: { id: true, agentId: true, revokedAt: true } });
	if (!key) return skipped("not_found");
	if (key.revokedAt) return skipped("already_contained");
	const { revokeModelKey } = await import("@/lib/platform/agent-keys/keys");
	await revokeModelKey(ctx.playbook.databaseConfigId, key.agentId, key.id, ctx.actorUserId, getMessage().PB_CONTAIN_REASON(ctx.playbook.name.slice(0, 120)), ctx.now);
	await audit(ctx, "playbook.step.revoke_agent_key", "success", { agentId: key.agentId, keyId: key.id });
	return done(getMessage().PB_DETAIL_KEY_REVOKED);
}

// ---------------------------------------------------------------- channels

async function messageFor(ctx: StepContext, ticket: boolean): Promise<AlertMessage> {
	const m = getMessage();
	const s = ctx.run.subject;
	const { absoluteLink, appBaseUrl } = await import("@/lib/alerts/channels/format");
	const project = await prisma.project.findUnique({ where: { id: ctx.playbook.projectId }, select: { name: true } }).catch(() => null);
	const facts: Record<string, string | number | boolean> = { playbook: ctx.playbook.name.slice(0, 120), trigger: s.kind.slice(0, 64), runId: ctx.run.id };
	if (ctx.context.geo?.country) facts.country = ctx.context.geo.country;
	if (ctx.context.geo?.asn) facts.asn = ctx.context.geo.asn;
	if (ctx.context.intel) {
		facts.threatIntelMatch = ctx.context.intel.matched;
		if (ctx.context.intel.matched) facts.threatIntelConfidence = ctx.context.intel.confidence;
	}
	if (ctx.context.caseId) facts.caseId = ctx.context.caseId;
	return {
		deliveryId: `pb_${ctx.run.id}_${ctx.index}`,
		alertId: s.id,
		kind: ticket ? "playbook.ticket" : "playbook.notify",
		severity: s.severity,
		status: "firing",
		action: "fire",
		title: (ticket ? m.PB_TICKET_TITLE(s.title) : m.PB_MESSAGE_TITLE(ctx.playbook.name, s.title)).slice(0, 300),
		body: m.PB_MESSAGE_BODY(m.PB_TRIGGER_LABELS[s.type === "alert" ? "detection" : s.type === "case" ? "case_opened" : s.type === "risk" ? "risk_threshold" : "response_rule"] ?? s.kind),
		url: absoluteLink(s.link, appBaseUrl()),
		firedAt: ctx.now.toISOString(),
		resolvedAt: null,
		occurrences: 1,
		value: null,
		projectId: ctx.playbook.projectId,
		projectName: project?.name ?? null,
		attributes: facts,
	};
}

async function sendStep(ctx: StepContext, ticket: boolean, sendDeps: SendDeps): Promise<StepOutcome> {
	const channel = ctx.step.channelId
		? await prisma.alertChannel.findFirst({
				where: { id: ctx.step.channelId, organisationId: ctx.playbook.organisationId, enabled: true },
				select: { id: true, organisationId: true, name: true, type: true, config: true, secret: true },
			})
		: null;
	if (!channel) return failed("channel_missing");
	if (ticket && !(TICKET_CHANNEL_TYPES as readonly string[]).includes(channel.type)) return failed("channel_not_ticketing");
	const { sendToChannel } = await import("@/lib/alerts/channels/send");
	const result = await sendToChannel(channel, await messageFor(ctx, ticket), sendDeps);
	if (result.ok) return done(getMessage().PB_DETAIL_SENT(channel.name.slice(0, 80)));
	if (result.skipped) return skipped("send_skipped");
	// The sender's error is already free of the channel's secret and URL.
	return failed("send_failed", result.error?.slice(0, 200));
}

// ---------------------------------------------------------------- case

const CASE_OF_SEVERITY: Record<string, CaseSeverity> = { critical: "critical", warning: "high", info: "medium" };

async function caseStep(ctx: StepContext): Promise<StepOutcome> {
	const actor = SYSTEM_ACTOR(ctx);
	if (!actor) return skipped("authority_lapsed");
	const tenant = ctx.playbook.databaseConfigId;
	const m = getMessage();
	const records = await import("@/lib/platform/cases/records");
	const existing = ctx.run.subject.caseId ?? ctx.context.caseId ?? null;
	let caseId: string | null = null;
	if (ctx.step.caseAction === "attach" || (existing && ctx.run.subject.type === "case")) {
		if (!existing) return skipped("no_case");
		caseId = existing;
		await records.addComment(tenant, caseId, m.PB_CASE_COMMENT(ctx.playbook.name.slice(0, 120)), actor).catch(() => undefined);
	} else {
		const severity = ctx.step.caseSeverity ?? CASE_OF_SEVERITY[ctx.run.subject.severity] ?? "medium";
		const target = await targetOf(ctx);
		const title = m.PB_CASE_TITLE(ctx.run.subject.title).slice(0, 200);
		if (target) {
			const opened = await records.openCaseForEdgeClient(tenant, { client: target, title, severity, facts: { rule: ctx.playbook.name.slice(0, 120), category: ctx.run.subject.kind.slice(0, 64) }, occurredAt: ctx.now }, actor, ctx.now);
			caseId = opened?.id ?? null;
		}
		if (!caseId) {
			const [refusal, views] = await records.createCases(tenant, { title, description: m.PB_CASE_DESCRIPTION(ctx.playbook.name.slice(0, 120)), severity, assigneeUserId: null, slaDueAt: null, group: "single", evidence: [] }, actor, { now: ctx.now });
			if (refusal || !views[0]) return failed("case_failed");
			caseId = views[0].id;
		}
	}
	if (!caseId) return failed("case_failed");
	if (ctx.step.caseSeverity && ctx.step.caseAction === "attach") await records.changeCase(tenant, caseId, { action: "update", severity: ctx.step.caseSeverity }, actor).catch(() => undefined);
	if (ctx.step.assigneeUserId) {
		const assigned = await records.changeCase(tenant, caseId, { action: "assign", assigneeUserId: ctx.step.assigneeUserId }, actor).catch(() => null);
		if (!assigned || assigned[0]) return done(m.PB_DETAIL_CASE_UNASSIGNED, { caseId });
	}
	await audit(ctx, "playbook.step.case", "success", { caseId });
	return done(ctx.step.caseAction === "attach" ? m.PB_DETAIL_CASE_ATTACHED : m.PB_DETAIL_CASE_OPENED, { caseId });
}

/** The catalog; `sendDeps` reaches the channel sender (tests give it a resolver and a fetch). */
export function stepActions(sendDeps: SendDeps = {}): StepActions {
	return {
		enrich_geo: enrichGeo,
		enrich_intel: enrichIntel,
		investigate,
		attack_story: attackStory,
		contain_block: (ctx) => containClient(ctx, "block"),
		contain_challenge: (ctx) => containClient(ctx, "challenge"),
		contain_agent: containAgent,
		revoke_agent_key: revokeAgentKey,
		notify: (ctx) => sendStep(ctx, false, sendDeps),
		ticket: (ctx) => sendStep(ctx, true, sendDeps),
		case: caseStep,
	};
}

export const liveStepActions: StepActions = stepActions();
