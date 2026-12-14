import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { consoleLog } from "@/utils/log";
import type { AutoActions } from "@/lib/alerts/rules/anomaly";

// SHIELD: auto-actions — what an anomaly or composite rule does by itself
// when its alert fires (a new alert, not a repeat of an open one). Each is off
// unless the rule turns it on, and each is audited with the rule as a system
// actor; nothing here ever throws into the evaluator.
//
//   openIncident   the alert opens an incident (or joins the rule's open
//                  one) even when no escalation policy matches it. Such an
//                  incident pages nobody: it is a place to work the problem.
//                  When a policy already put the alert in an incident,
//                  nothing more is done.
//   runbookUrl     carried on the alert's attributes (anomaly.ts), so the
//                  alert and its notifications link to it. Nothing runs.
//   containAgent   pulls the kill switch (the existing agent containment) of
//                  the one gateway agent the alert names (attributes.agentId)
//                  in the rule's own environment, as the person who turned
//                  containment on, who must still hold the kill switch's
//                  permission. An unknown agent, another environment's agent
//                  or an agent already contained is skipped.

export type FiredAlert = { id: string; organisationId: string; projectId: string | null; title: string; severity: string; attributes: unknown };
export type ActionRule = { id: string; name: string; organisationId: string; projectId: string; databaseConfigId: string | null };

export type ActionOutcome = { action: "open_incident" | "contain_agent"; status: "done" | "skipped" | "failed"; reason?: string };

const AGENT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const isUniqueViolation = (err: unknown) => (err as { code?: string })?.code === "P2002";

/**
 * SHIELD: automation workflows open incidents through openIncidentFor too
 * (lib/automation/steps.ts): their own group key, and audited as the workflow.
 */
export type IncidentOptions = { groupKey?: string; targetType?: string; action?: string };

async function audit(rule: ActionRule, action: string, outcome: "success" | "failed", metadata: Record<string, unknown>, targetType = "alert_rule") {
	const { writeAuditEvent } = await import("@/lib/audit/record");
	await writeAuditEvent(
		{ category: "change", action, outcome, targetType, targetId: rule.id, metadata: { projectId: rule.projectId, ...metadata } },
		{ actorType: "system", organisationId: rule.organisationId }
	).catch(() => undefined);
}

export async function openIncidentFor(rule: ActionRule, alert: FiredAlert, now: Date, options: IncidentOptions = {}): Promise<ActionOutcome> {
	const already = await prisma.incidentAlert.findFirst({ where: { alertEventId: alert.id, organisationId: rule.organisationId }, select: { incidentId: true } });
	if (already) return { action: "open_incident", status: "skipped", reason: "in_incident" };
	const groupKey = options.groupKey ?? `r:${rule.id}`;
	const severity = ["info", "warning", "critical"].includes(alert.severity) ? alert.severity : "warning";
	const attrs = alert.attributes && typeof alert.attributes === "object" ? (alert.attributes as Record<string, unknown>) : {};
	const service = typeof attrs.app === "string" ? attrs.app : typeof attrs.service === "string" ? attrs.service : "";
	const join = async (incidentId: string) => {
		await prisma.incidentAlert.createMany({ data: [{ incidentId, alertEventId: alert.id, organisationId: rule.organisationId }], skipDuplicates: true });
		await prisma.incident.update({ where: { id: incidentId }, data: { alertCount: { increment: 1 }, lastAlertAt: now } });
		await prisma.incidentEvent.create({ data: { incidentId, organisationId: rule.organisationId, type: "alert_added", actorType: "system", detail: { alertId: alert.id, ruleId: rule.id, auto: true } } });
		return incidentId;
	};
	const open = await prisma.incident.findUnique({ where: { organisationId_openKey: { organisationId: rule.organisationId, openKey: groupKey } }, select: { id: true } });
	let incidentId: string;
	if (open) incidentId = await join(open.id);
	else {
		try {
			const created = await prisma.incident.create({
				data: {
					organisationId: rule.organisationId,
					projectId: rule.projectId,
					policyId: null,
					title: alert.title.slice(0, 200),
					service: service.slice(0, 200),
					severity,
					status: "triggered",
					groupKey,
					openKey: groupKey,
					firstAlertId: alert.id,
					triggeredAt: now,
					lastAlertAt: now,
					alerts: { create: { alertEventId: alert.id, organisationId: rule.organisationId } },
				},
			});
			await prisma.incidentEvent.create({ data: { incidentId: created.id, organisationId: rule.organisationId, type: "triggered", actorType: "system", detail: { alertId: alert.id, ruleId: rule.id, auto: true } } });
			incidentId = created.id;
		} catch (err) {
			if (!isUniqueViolation(err)) throw err;
			const raced = await prisma.incident.findUnique({ where: { organisationId_openKey: { organisationId: rule.organisationId, openKey: groupKey } }, select: { id: true } });
			if (!raced) throw err;
			incidentId = await join(raced.id);
		}
	}
	await audit(rule, options.action ?? "alert_rule.auto_action.open_incident", "success", { alertId: alert.id, incidentId }, options.targetType);
	return { action: "open_incident", status: "done" };
}

export async function containAgentFor(rule: ActionRule, alert: FiredAlert, actorUserId: string | null): Promise<ActionOutcome> {
	const attrs = alert.attributes && typeof alert.attributes === "object" ? (alert.attributes as Record<string, unknown>) : {};
	const agentId = typeof attrs.agentId === "string" && AGENT_ID.test(attrs.agentId) ? attrs.agentId : null;
	const skip = async (reason: string): Promise<ActionOutcome> => {
		await audit(rule, "alert_rule.auto_action.contain_agent", "failed", { alertId: alert.id, reason });
		return { action: "contain_agent", status: "skipped", reason };
	};
	if (!rule.databaseConfigId) return skip("no_environment");
	if (!agentId) return skip("no_agent");
	if (!actorUserId) return skip("authority_lapsed");
	const { liveContainDeps } = await import("@/lib/platform/detections/contain");
	if (!(await liveContainDeps.mayContain(actorUserId, rule.databaseConfigId))) return skip("authority_lapsed");
	const [agent] = await liveContainDeps.findAgents(rule.databaseConfigId, [agentId]);
	if (!agent) return skip("not_found");
	if (agent.killed) return skip("already_contained");
	await liveContainDeps.kill(rule.databaseConfigId, agent.id, actorUserId, getMessage().ALERT_RULE_CONTAIN_REASON(rule.name).slice(0, 500));
	await audit(rule, "alert_rule.auto_action.contain_agent", "success", { alertId: alert.id, agentId: agent.id, onBehalfOf: actorUserId });
	return { action: "contain_agent", status: "done" };
}

/** Runs a rule's auto-actions for its newly fired alert. Never throws. */
export async function runAutoActions(rule: ActionRule, actions: AutoActions, alert: FiredAlert, now: Date): Promise<ActionOutcome[]> {
	const out: ActionOutcome[] = [];
	const attempt = async (action: ActionOutcome["action"], run: () => Promise<ActionOutcome>) => {
		try {
			out.push(await run());
		} catch (err) {
			consoleLog(`Alert rule ${rule.id} auto-action ${action} failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
			await audit(rule, `alert_rule.auto_action.${action}`, "failed", { alertId: alert.id, reason: "error" });
			out.push({ action, status: "failed" });
		}
	};
	if (actions.openIncident) await attempt("open_incident", () => openIncidentFor(rule, alert, now));
	if (actions.containAgent) await attempt("contain_agent", () => containAgentFor(rule, alert, actions.containByUserId ?? null));
	return out;
}
