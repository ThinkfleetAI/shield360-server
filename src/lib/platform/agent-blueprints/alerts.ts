import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { scopeOf } from "@/lib/platform/agent-authorization/alerts";
import { agentAuthorizationHref } from "@/lib/platform/agent-authorization/types";
import { alertSafeName } from "@/lib/platform/governance/inventory/display";
import { consoleLog } from "@/utils/log";
import { BLUEPRINT_DIMENSIONS, covers, driftOf, driftSignature, readSpec, type BlueprintDimension } from "./spec";
import { approvedSpecCached, currentAccess, observedTargets } from "./store";

// SHIELD: agent Blueprints — drift alerts (agent_blueprint.drift), through
// the existing alert kinds and channels. Two ways in:
//
//   - at once, when an enforcement point records a decision for something the
//     agent's approved Blueprint does not cover (a model, tool, table or host
//     it used, or tried): once per agent, target and day;
//   - from the daily agent job, for permissions wider than the Blueprint and
//     spend over its monthly amount: once per change in that drift.
//
// They carry the agent's name, the dimension and the target name (a model,
// "<service>.<tool>", a table or a host), never arguments or prompts.

export type DriftAlertDeps = { emit: typeof emitAlertEvent };
const liveDeps: DriftAlertDeps = { emit: emitAlertEvent };
const DAY_MS = 86_400_000;
export const MAX_DRIFT_ALERTS_PER_RUN = 200;

/** Called after a decision is written; never throws and never delays the decision. */
export async function checkDecisionDrift(
	agent: { id: string; name: string; tenantId: string },
	decision: { dimension: string; target: string; outcome: string },
	now = new Date(),
	deps: DriftAlertDeps = liveDeps
): Promise<boolean> {
	try {
		if (!(BLUEPRINT_DIMENSIONS as readonly string[]).includes(decision.dimension) || !decision.target) return false;
		const spec = await approvedSpecCached(agent.tenantId, agent.id, now.getTime());
		if (!spec || covers(spec, decision.dimension as BlueprintDimension, decision.target)) return false;
		const scope = await scopeOf(agent.tenantId);
		if (!scope) return false;
		const m = getMessage();
		const used = decision.outcome === "allow";
		const target = decision.target.slice(0, 200);
		await deps.emit({
			...scope,
			databaseConfigId: agent.tenantId,
			kind: "agent_blueprint.drift",
			severity: used ? "warning" : "info",
			title: m.AGENT_BLUEPRINT_ALERT_TITLE(alertSafeName(agent.name)),
			body: (used ? m.AGENT_BLUEPRINT_ALERT_USED : m.AGENT_BLUEPRINT_ALERT_ATTEMPTED)(m.AGENT_BLUEPRINT_DIMENSION_LABELS[decision.dimension] ?? decision.dimension, target),
			link: agentAuthorizationHref(agent.id),
			dedupeKey: `agent-blueprint:drift:${agent.id}:${decision.dimension}:${target}:${now.toISOString().slice(0, 10)}`,
			attributes: { dimension: decision.dimension, target, outcome: decision.outcome },
		});
		// SHIELD: automatic stop — an owner can have the agent stopped when it uses something outside its Blueprint.
		if (used) {
			await import("@/lib/platform/agent-authorization/auto-stop")
				.then((mod) => mod.stopOnDrift(agent, m.AGENT_BLUEPRINT_DIMENSION_LABELS[decision.dimension] ?? decision.dimension, target, now))
				.catch((err) => consoleLog(`Automatic stop on drift could not run: ${String(err instanceof Error ? err.message : err).slice(0, 200)}`));
		}
		return true;
	} catch (err) {
		consoleLog(`Blueprint drift check failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return false;
	}
}

/**
 * Raises agent_blueprint.drift for agents whose permissions are wider than
 * their approved Blueprint, or whose month's spend is over it, once per
 * change (a conditional update, so of two runs at once only one raises it).
 * Run once a day by the control history job.
 */
export async function runBlueprintDriftAlerts(now = new Date(), deps: DriftAlertDeps = liveDeps): Promise<{ checked: number; drifting: number; alerts: number; failed: number }> {
	const m = getMessage();
	const rows = await prisma.agentBlueprint.findMany({
		where: { status: "approved", agent: { revokedAt: null } },
		select: { id: true, agentId: true, databaseConfigId: true, spec: true, driftAlertedFor: true, agent: { select: { name: true } } },
		take: 5000,
	});
	let drifting = 0;
	let alerts = 0;
	let failed = 0;
	const { moduleJobGate } = await import("@/lib/modules/jobs");
	const gate = moduleJobGate("security");
	for (const row of rows) {
		try {
			const [current, observed] = await Promise.all([currentAccess(row.databaseConfigId, row.agentId, now), observedTargets(row.databaseConfigId, row.agentId, new Date(now.getTime() - DAY_MS))]);
			const items = driftOf(readSpec(row.spec), current, observed).filter((i) => i.kind === "permission" || i.kind === "spend");
			const signature = driftSignature(items);
			if (!signature) {
				if (row.driftAlertedFor) await prisma.agentBlueprint.updateMany({ where: { id: row.id, driftAlertedFor: row.driftAlertedFor }, data: { driftAlertedFor: "" } });
				continue;
			}
			drifting += 1;
			if (signature === row.driftAlertedFor || alerts >= MAX_DRIFT_ALERTS_PER_RUN) continue;
			const scope = await scopeOf(row.databaseConfigId);
			if (!scope || !(await gate.allows(scope.organisationId))) continue;
			const { count } = await prisma.agentBlueprint.updateMany({ where: { id: row.id, driftAlertedFor: row.driftAlertedFor }, data: { driftAlertedFor: signature } });
			if (count !== 1) continue;
			const permissions = items.filter((i) => i.kind === "permission").length;
			const overSpend = items.some((i) => i.kind === "spend");
			await deps.emit({
				...scope,
				databaseConfigId: row.databaseConfigId,
				kind: "agent_blueprint.drift",
				severity: "warning",
				title: m.AGENT_BLUEPRINT_ALERT_TITLE(alertSafeName(row.agent?.name ?? "")),
				body: m.AGENT_BLUEPRINT_ALERT_DAILY(permissions, overSpend),
				link: agentAuthorizationHref(row.agentId),
				dedupeKey: `agent-blueprint:daily:${row.agentId}:${now.toISOString().slice(0, 10)}`,
				attributes: { permissions, overSpend },
			});
			alerts += 1;
		} catch (err) {
			failed += 1;
			consoleLog(`Blueprint drift alert failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		}
	}
	return { checked: rows.length, drifting, alerts, failed };
}
