import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { consoleLog } from "@/utils/log";
import { isAlertSeverity } from "@/lib/alerts/kinds";
import type { AlertMessage } from "@/lib/alerts/channels/format";
import type { SendDeps } from "@/lib/alerts/channels/send";
import type { StepActions, StepContext, StepOutcome } from "@/lib/automation/engine";

// SHIELD: automation workflows — the step catalog, each a thin wrapper over
// an action the product already has. Nothing here reaches a new system:
//
//   notify         sendToChannel, the alert channels' own sender (Slack,
//                  Teams, email, PagerDuty, webhook), through safe-fetch.
//   webhook        the same, to a webhook channel only: signed with the
//                  channel's secret (X-Shield360-Signature), https only, every
//                  address resolved and private or metadata ones refused.
//   open_incident  openIncidentFor, as an anomaly rule's auto-action opens one.
//   investigate    the analyst's "Investigate now" for an alert, under its
//                  switch, model, budget and hourly cap; Rex's summary for a
//                  problem, saved on the problem.
//   contain_agent  the kill switch (agent authorization), recorded in the
//                  agent's signed stop record like any manual stop.
//   edge_block     the Edge deny list, with the address Edge itself saw
//                  attacking (never one from the alert's text), refused for
//                  private and too-wide ranges as by hand.
//
// What a step records is safe to show anyone who may read workflows: channel
// names, reason codes, never a secret, a URL or an address.

type AlertRow = NonNullable<Awaited<ReturnType<typeof prisma.alertEvent.findFirst>>>;

const AGENT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const done = (detail?: string): StepOutcome => ({ status: "done", detail });
const skipped = (reason: string): StepOutcome => ({ status: "skipped", reason });
const failed = (reason: string, detail?: string, retry?: boolean): StepOutcome => ({ status: "failed", reason, detail, retry });

async function alertOf(ctx: StepContext): Promise<AlertRow | null> {
	if (ctx.run.subject.type !== "alert") return null;
	return prisma.alertEvent.findFirst({
		where: {
			id: ctx.run.subject.id,
			organisationId: ctx.workflow.organisationId,
			OR: [{ projectId: ctx.workflow.projectId }, { projectId: null }],
		},
	});
}

async function audit(ctx: StepContext, action: string, outcome: "success" | "failed", metadata: Record<string, unknown> = {}) {
	const { writeAuditEvent } = await import("@/lib/audit/record");
	await writeAuditEvent(
		{
			category: "change",
			action,
			outcome,
			targetType: "automation_workflow",
			targetId: ctx.workflow.id,
			metadata: { projectId: ctx.workflow.projectId, runId: ctx.run.id, step: ctx.index + 1, ...(ctx.actorUserId ? { onBehalfOf: ctx.actorUserId } : {}), ...metadata },
		},
		{ actorType: "system", organisationId: ctx.workflow.organisationId, databaseConfigId: ctx.workflow.databaseConfigId }
	).catch((err: unknown) => consoleLog(`Automation audit failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`));
}

// ----------------------------------------------------------------- channels

async function messageFor(ctx: StepContext): Promise<AlertMessage | null> {
	const m = getMessage();
	const deliveryId = `wf_${ctx.run.id}_${ctx.index}`;
	const action = ctx.run.event === "resolved" ? "resolve" : "fire";
	const trigger = `${m.AUTOMATION_TRIGGER_LABELS[ctx.run.subject.type === "problem" ? "problem" : "alert"]} ${m.AUTOMATION_EVENT_LABELS[ctx.run.event] || ctx.run.event}`;
	const project = await prisma.project.findUnique({ where: { id: ctx.workflow.projectId }, select: { name: true } }).catch(() => null);
	if (ctx.run.subject.type === "alert") {
		const alert = await alertOf(ctx);
		if (!alert) return null;
		const { buildMessage } = await import("@/lib/alerts/delivery");
		const message = buildMessage(alert, action, deliveryId, project?.name ?? null);
		return { ...message, title: m.AUTOMATION_MESSAGE_TITLE(ctx.workflow.name, message.title).slice(0, 300) };
	}
	const { absoluteLink, appBaseUrl } = await import("@/lib/alerts/channels/format");
	const s = ctx.run.subject;
	return {
		deliveryId,
		alertId: s.id,
		kind: `problem.${ctx.run.event}`,
		severity: isAlertSeverity(s.severity) ? s.severity : "warning",
		status: ctx.run.event === "resolved" ? "resolved" : "firing",
		action,
		title: m.AUTOMATION_MESSAGE_TITLE(ctx.workflow.name, s.title).slice(0, 300),
		body: m.AUTOMATION_MESSAGE_BODY(trigger),
		url: absoluteLink(s.link, appBaseUrl()),
		firedAt: ctx.now.toISOString(),
		resolvedAt: ctx.run.event === "resolved" ? ctx.now.toISOString() : null,
		occurrences: 1,
		value: null,
		projectId: ctx.workflow.projectId,
		projectName: project?.name ?? null,
		attributes: s.service ? { service: s.service.slice(0, 200) } : {},
	};
}

async function sendStep(ctx: StepContext, webhookOnly: boolean, sendDeps: SendDeps = {}): Promise<StepOutcome> {
	const channel = ctx.step.channelId
		? await prisma.alertChannel.findFirst({
				where: { id: ctx.step.channelId, organisationId: ctx.workflow.organisationId, enabled: true },
				select: { id: true, organisationId: true, name: true, type: true, config: true, secret: true },
			})
		: null;
	if (!channel) return failed("channel_missing");
	if (webhookOnly && channel.type !== "webhook") return failed("channel_not_webhook");
	const message = await messageFor(ctx);
	if (!message) return skipped("not_found");
	const { sendToChannel } = await import("@/lib/alerts/channels/send");
	const result = await sendToChannel(channel, message, sendDeps);
	if (result.ok || result.skipped) return result.ok ? done(getMessage().AUTOMATION_DETAIL_SENT(channel.name.slice(0, 80))) : skipped("send_failed");
	// The sender's error is already free of the channel's secret and URL.
	return failed("send_failed", result.error?.slice(0, 200), !result.permanent);
}

// ----------------------------------------------------------------- incident

async function openIncident(ctx: StepContext): Promise<StepOutcome> {
	let alert: AlertRow | null = null;
	if (ctx.run.subject.type === "alert") {
		alert = await alertOf(ctx);
	} else {
		const problem = await prisma.problem.findFirst({
			where: { id: ctx.run.subject.id, organisationId: ctx.workflow.organisationId, projectId: ctx.workflow.projectId, databaseConfigId: ctx.workflow.databaseConfigId },
			select: { incidentId: true, signals: true },
		});
		if (!problem) return skipped("not_found");
		if (problem.incidentId) return skipped("in_incident");
		const signals = Array.isArray(problem.signals) ? (problem.signals as { type?: unknown; sourceId?: unknown }[]) : [];
		const first = signals.find((s) => s && s.type === "alert" && typeof s.sourceId === "string");
		if (first) {
			alert = await prisma.alertEvent.findFirst({
				where: { id: first.sourceId as string, organisationId: ctx.workflow.organisationId, OR: [{ projectId: ctx.workflow.projectId }, { projectId: null }] },
			});
		}
	}
	if (!alert) return skipped("no_alert");
	const { openIncidentFor } = await import("@/lib/alerts/rules/auto-actions");
	const outcome = await openIncidentFor(
		{ id: ctx.workflow.id, name: ctx.workflow.name, organisationId: ctx.workflow.organisationId, projectId: ctx.workflow.projectId, databaseConfigId: ctx.workflow.databaseConfigId },
		alert,
		ctx.now,
		{ groupKey: `w:${ctx.workflow.id}`, targetType: "automation_workflow", action: "automation.step.open_incident" }
	);
	return outcome.status === "done" ? done(getMessage().AUTOMATION_DETAIL_INCIDENT) : skipped(outcome.reason || "in_incident");
}

// ---------------------------------------------------------------- analyst

async function investigate(ctx: StepContext): Promise<StepOutcome> {
	const { getAnalystSettings } = await import("@/lib/platform/analyst/settings");
	const settings = await getAnalystSettings(ctx.workflow.organisationId);
	if (!settings.enabled) return skipped("analyst_off");

	if (ctx.run.subject.type === "problem") {
		const scope = {
			organisationId: ctx.workflow.organisationId,
			projectId: ctx.workflow.projectId,
			databaseConfigId: ctx.workflow.databaseConfigId,
			userId: ctx.actorUserId || "",
			canManage: false,
		};
		const { problemDetail, saveProblemSummary } = await import("@/lib/problems/store");
		const problem = await problemDetail(scope, ctx.run.subject.id).catch(() => null);
		if (!problem) return skipped("not_found");
		const { summarizeProblem } = await import("@/lib/problems/rex");
		const result = await summarizeProblem(scope, problem, ctx.now);
		if (result.status === "refused") {
			const reason = { disabled: "analyst_off", no_model: "analyst_no_model", budget: "analyst_budget", hourly_cap: "analyst_budget", plan_allowance: "analyst_budget" }[result.reason];
			return skipped(reason || "refused");
		}
		if (result.status === "failed") return failed("error");
		await saveProblemSummary(scope, problem.id, result.text, result.model, ctx.now);
		return done(getMessage().AUTOMATION_DETAIL_SUMMARY);
	}

	const alert = await alertOf(ctx);
	if (!alert) return skipped("no_alert");
	const { describeAnalystModel, environmentForAlert } = await import("@/lib/platform/analyst/model");
	const model = await describeAnalystModel(await environmentForAlert(alert));
	if (!model.configured) return skipped("analyst_no_model");
	if (model.managed) {
		const { checkPlatformAiAllowance } = await import("@/lib/billing/fair-use");
		if (await checkPlatformAiAllowance(ctx.workflow.organisationId, "analyst")) return skipped("analyst_budget");
	}
	const { analystAllowance } = await import("@/lib/platform/analyst/budget");
	if (!(await analystAllowance(ctx.workflow.organisationId, settings)).ok) return skipped("analyst_budget");
	if (!ctx.actorUserId) return skipped("authority_lapsed");
	const { requestInvestigation } = await import("@/lib/platform/analyst/investigation/enqueue");
	const result = await requestInvestigation({ organisationId: ctx.workflow.organisationId, projectId: ctx.workflow.projectId }, alert.id, ctx.actorUserId, ctx.now);
	if (!result.ok) return skipped(result.why === "already_done" ? "already_investigated" : result.why);
	await audit(ctx, "automation.step.investigate", "success", { alertId: alert.id });
	return done(getMessage().AUTOMATION_DETAIL_INVESTIGATION);
}

// ------------------------------------------------------------ remediations

async function containAgent(ctx: StepContext): Promise<StepOutcome> {
	const alert = await alertOf(ctx);
	if (!alert) return skipped(ctx.run.subject.type === "alert" ? "no_alert" : "not_applicable");
	const attrs = alert.attributes && typeof alert.attributes === "object" ? (alert.attributes as Record<string, unknown>) : {};
	const agentId = typeof attrs.agentId === "string" && AGENT_ID.test(attrs.agentId) ? attrs.agentId : null;
	if (!agentId) return skipped("no_agent");
	if (!ctx.actorUserId) return failed("authority_lapsed");
	const { liveContainDeps } = await import("@/lib/platform/detections/contain");
	const [agent] = await liveContainDeps.findAgents(ctx.workflow.databaseConfigId, [agentId]);
	if (!agent) return skipped("not_found");
	if (agent.killed) return skipped("already_contained");
	await liveContainDeps.kill(ctx.workflow.databaseConfigId, agent.id, ctx.actorUserId, getMessage().AUTOMATION_CONTAIN_REASON(ctx.workflow.name.slice(0, 120)).slice(0, 500));
	await audit(ctx, "automation.step.contain_agent", "success", { alertId: alert.id, agentId: agent.id });
	return done(getMessage().AUTOMATION_DETAIL_CONTAINED);
}

async function edgeBlock(ctx: StepContext): Promise<StepOutcome> {
	const alert = await alertOf(ctx);
	if (!alert) return skipped(ctx.run.subject.type === "alert" ? "no_alert" : "not_applicable");
	const { actorWindow, edgeFiltersFor, responseTarget } = await import("@/lib/platform/analyst/response");
	const target = responseTarget(alert);
	const filters = target ? edgeFiltersFor(target) : null;
	if (!filters) return skipped("not_applicable");
	if (!ctx.actorUserId) return failed("authority_lapsed");
	const { readEdgeActors } = await import("@/lib/security/runtime-events/read");
	const { blockEdgeAddress, blockRefusal } = await import("@/lib/platform/edge/block-address");
	const actors = await readEdgeActors(ctx.workflow.databaseConfigId, actorWindow(alert, ctx.now), filters);
	// The busiest client Edge saw doing it; a health check or load balancer is never offered.
	const actor = actors.find((a) => !blockRefusal(a.address));
	if (!actor) return skipped("no_address");
	const result = await blockEdgeAddress(ctx.workflow.databaseConfigId, ctx.actorUserId, actor.address);
	if (!result.ok) {
		await audit(ctx, "automation.step.edge_block", "failed", { alertId: alert.id, reason: result.reason });
		return failed("address_refused");
	}
	await audit(ctx, "edge.address.block", "success", { alertId: alert.id, address: result.address, changed: result.changed, tenantId: ctx.workflow.databaseConfigId });
	return result.changed ? done(getMessage().AUTOMATION_DETAIL_BLOCKED) : skipped("already_blocked");
}

/** The catalog; `sendDeps` reaches the channel sender (tests give it a resolver and a fetch). */
export function stepActions(sendDeps: SendDeps = {}): StepActions {
	return {
		notify: (ctx) => sendStep(ctx, false, sendDeps),
		webhook: (ctx) => sendStep(ctx, true, sendDeps),
		open_incident: openIncident,
		investigate,
		contain_agent: containAgent,
		edge_block: edgeBlock,
	};
}

export const liveStepActions: StepActions = stepActions();
