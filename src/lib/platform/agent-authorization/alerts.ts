import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { alertSafeName } from "@/lib/platform/governance/inventory/display";
import { consoleLog } from "@/utils/log";
import { agentAuthorizationHref } from "./types";

// SHIELD: agent authorization — alerts, through the existing alert kinds and
// channels (chat and email). They carry the agent's name (an identifier an
// administrator chose, checked by alertSafeName), the dimension and dates:
// never a justification, a purpose or anything else a person typed.
//
//   agent_authorization.elevation_requested  an agent asked for a scope it lacks
//   agent_authorization.kill_switch          an agent's kill switch was pulled
//   agent_authorization.review_overdue       an agent's access review is past due;
//                                            raised once per due date by the daily job
//   agent_authorization.owner_orphaned       an agent's owner is no longer an active
//                                            member; raised once per owner (ownership.ts)

export type AlertDeps = { emit: typeof emitAlertEvent };
const liveDeps: AlertDeps = { emit: emitAlertEvent };

const DAY_MS = 86_400_000;

export async function scopeOf(tenantId: string): Promise<{ organisationId: string; projectId: string } | null> {
	if (!isValidTenantId(tenantId)) return null;
	const config = await prisma.databaseConfig.findUnique({ where: { id: tenantId }, select: { projectId: true, project: { select: { organisationId: true } } } });
	const organisationId = config?.project?.organisationId;
	return organisationId && config?.projectId ? { organisationId, projectId: config.projectId } : null;
}

export async function alertElevationRequested(
	tenantId: string,
	elevation: { id: string; agentId: string; agentName: string; dimension: string; action: string; requestedHours: number },
	deps: AlertDeps = liveDeps
): Promise<void> {
	try {
		const m = getMessage();
		const scope = await scopeOf(tenantId);
		if (!scope) return;
		await deps.emit({
			...scope,
			databaseConfigId: tenantId,
			kind: "agent_authorization.elevation_requested",
			severity: "info",
			title: m.AGENT_AUTHZ_ALERT_ELEVATION_TITLE(alertSafeName(elevation.agentName)),
			body: m.AGENT_AUTHZ_ALERT_ELEVATION_BODY(m.AGENT_AUTHZ_DIMENSION_LABELS[elevation.dimension] || elevation.dimension, elevation.action, elevation.requestedHours),
			link: agentAuthorizationHref(elevation.agentId),
			dedupeKey: `agent-authz:elevation:${elevation.id}`,
			attributes: { dimension: elevation.dimension, action: elevation.action, requestedHours: elevation.requestedHours },
		});
	} catch (err) {
		consoleLog(`Agent elevation alert failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	}
}

export async function alertKillSwitch(tenantId: string, agent: { id: string; name: string }, revoked: { grants: number; dataAuthorizations: number }, deps: AlertDeps = liveDeps): Promise<void> {
	try {
		const m = getMessage();
		const scope = await scopeOf(tenantId);
		if (!scope) return;
		await deps.emit({
			...scope,
			databaseConfigId: tenantId,
			kind: "agent_authorization.kill_switch",
			severity: "critical",
			title: m.AGENT_AUTHZ_ALERT_KILL_TITLE(alertSafeName(agent.name)),
			body: m.AGENT_AUTHZ_ALERT_KILL_BODY(revoked.grants, revoked.dataAuthorizations),
			link: agentAuthorizationHref(agent.id),
			dedupeKey: `agent-authz:kill:${agent.id}:${Math.floor(Date.now() / 60_000)}`,
			attributes: { grants: revoked.grants, dataAuthorizations: revoked.dataAuthorizations },
		});
	} catch (err) {
		consoleLog(`Agent kill switch alert failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	}
}

/** When an agent's next access review is due: its last review (or enrolment) plus its interval. */
export function reviewDueAt(profile: { lastReviewedAt: Date | string | null; createdAt: Date | string; reviewIntervalDays: number }): Date {
	const from = new Date(profile.lastReviewedAt ?? profile.createdAt).getTime();
	return new Date(from + profile.reviewIntervalDays * DAY_MS);
}

export const MAX_OVERDUE_ALERTS_PER_RUN = 200;

/**
 * Raises agent_authorization.review_overdue for enrolled, live agents whose
 * review is past due, once per due date (a conditional update, so of two runs
 * at once only one raises it). Run once a day by the control history job.
 */
export async function runAgentReviewOverdueAlerts(now = new Date(), deps: AlertDeps = liveDeps): Promise<{ overdue: number; alerts: number; failed: number }> {
	const m = getMessage();
	const rows = await prisma.agentAuthorizationProfile.findMany({
		where: { killedAt: null, agent: { revokedAt: null } },
		select: {
			id: true,
			agentId: true,
			databaseConfigId: true,
			lastReviewedAt: true,
			createdAt: true,
			reviewIntervalDays: true,
			reviewOverdueAlertedFor: true,
			agent: { select: { name: true } },
		},
		take: 5000,
	});
	let overdue = 0;
	let alerts = 0;
	let failed = 0;
	// SHIELD: product modules — Security's reminders skip organisations without it.
	const { moduleJobGate } = await import("@/lib/modules/jobs");
	const gate = moduleJobGate("security");
	for (const row of rows) {
		const due = reviewDueAt(row);
		if (due.getTime() > now.getTime()) continue;
		overdue += 1;
		if (alerts >= MAX_OVERDUE_ALERTS_PER_RUN) continue;
		if (row.reviewOverdueAlertedFor && row.reviewOverdueAlertedFor.getTime() === due.getTime()) continue;
		const scope = await scopeOf(row.databaseConfigId);
		if (!scope || !(await gate.allows(scope.organisationId))) continue;
		try {
			const { count } = await prisma.agentAuthorizationProfile.updateMany({
				where: { id: row.id, reviewOverdueAlertedFor: row.reviewOverdueAlertedFor },
				data: { reviewOverdueAlertedFor: due },
			});
			if (count !== 1) continue;
			const day = due.toISOString().slice(0, 10);
			await deps.emit({
				...scope,
				databaseConfigId: row.databaseConfigId,
				kind: "agent_authorization.review_overdue",
				severity: "warning",
				title: m.AGENT_AUTHZ_ALERT_REVIEW_TITLE(alertSafeName(row.agent?.name ?? "")),
				body: m.AGENT_AUTHZ_ALERT_REVIEW_BODY(day),
				link: agentAuthorizationHref(row.agentId),
				dedupeKey: `agent-authz:review:${row.agentId}:${day}`,
				attributes: { due: day, intervalDays: row.reviewIntervalDays },
			});
			alerts += 1;
		} catch (err) {
			failed += 1;
			consoleLog(`Agent review overdue alert failed for ${row.agentId}: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		}
	}
	return { overdue, alerts, failed };
}
