import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { organisationOfConfig } from "@/lib/audit/record";
import { isAlertSeverity, severityAtLeast, type AlertSeverity } from "@/lib/alerts/kinds";
import { checkPlatformAiAllowance } from "@/lib/billing/fair-use";
import { analystAllowance } from "../budget";
import { describeAnalystModel } from "../model";
import { getAnalystSettings } from "../settings";

// SHIELD: AI investigator — which cases it works on.
//
// A new case is queued when the analyst is on and the case is at or above the
// organization's severity floor, the same floor alerts use. So a burst of new
// cases cannot start a burst of runs, automatic runs are held to the
// organization's hourly cap, or AUTO_RUNS_PER_HOUR when it set none; a case
// over the cap is recorded as skipped and a person can still run it.
//
// A person can run it on any open case, again after evidence or comments
// change, and with a question. Each run is the case's one row, reused, so a
// case is never queued twice.

const HOUR_MS = 3_600_000;
const ACTIVE = ["pending", "running", "done"];
export const AUTO_RUNS_PER_HOUR = 20;

const FLOOR_LEVEL: Record<string, AlertSeverity> = { low: "info", medium: "warning", high: "warning", critical: "critical" };

/** A case's severity on the analyst's scale. */
export const analystSeverityOfCase = (severity: string): AlertSeverity => {
	const level = FLOOR_LEVEL[severity];
	return level && isAlertSeverity(level) ? level : "warning";
};

export type CaseQueueOutcome = "queued" | "storm_cap" | "below_floor" | "disabled" | "on_demand" | "no_organisation" | "exists";

const isUniqueViolation = (err: unknown) => (err as { code?: string })?.code === "P2002";

export async function queueCaseInvestigation(found: { id: string; databaseConfigId: string; severity: string }, now = new Date()): Promise<CaseQueueOutcome> {
	const organisationId = await organisationOfConfig(found.databaseConfigId).catch(() => undefined);
	if (!organisationId) return "no_organisation";
	const settings = await getAnalystSettings(organisationId);
	if (!settings.enabled) return "disabled";
	// SHIELD: AI analyst on demand — a case waits for "Investigate" unless automatic runs are on.
	if (!settings.autoRun) return "on_demand";
	if (!severityAtLeast(analystSeverityOfCase(found.severity), settings.severityFloor)) return "below_floor";
	const lastHour = await prisma.analystCaseInvestigation.count({
		where: { organisationId, trigger: "auto", status: { in: ACTIVE }, queuedAt: { gte: new Date(now.getTime() - HOUR_MS) } },
	});
	const capped = lastHour >= (settings.hourlyRunCap ?? AUTO_RUNS_PER_HOUR);
	try {
		await prisma.analystCaseInvestigation.create({
			data: {
				organisationId,
				databaseConfigId: found.databaseConfigId,
				caseId: found.id,
				status: capped ? "skipped" : "pending",
				reason: capped ? "storm_cap" : null,
				trigger: "auto",
				queuedAt: now,
				...(capped ? { finishedAt: now } : {}),
			},
		});
	} catch (err) {
		if (isUniqueViolation(err)) return "exists";
		throw err;
	}
	// SHIELD: AI attack story — automatic runs build the case's attack story beside its investigation.
	if (!capped) {
		await import("./attack-story/queue")
			.then(({ queueAttackStory }) => queueAttackStory({ id: found.id, databaseConfigId: found.databaseConfigId, organisationId }, now))
			.catch(() => undefined);
	}
	return capped ? "storm_cap" : "queued";
}

export type CaseRunRefusal = { err: string; status: number };

/**
 * "Investigate with AI" and "Run again": queues an open case of this
 * environment, after the checks an alert's "Investigate now" makes. A case in
 * another environment is not found.
 */
export async function requestCaseInvestigation(tenantId: string, caseId: string, userId: string, question: string, now = new Date()): Promise<CaseRunRefusal | null> {
	const m = getMessage();
	const found = await prisma.securityCase.findFirst({ where: { id: caseId, databaseConfigId: tenantId }, select: { id: true, closedAt: true } });
	if (!found) return { err: m.CASE_NOT_FOUND, status: 404 };
	if (found.closedAt) return { err: m.CASE_CLOSED_LOCKED, status: 409 };
	const organisationId = await organisationOfConfig(tenantId).catch(() => undefined);
	if (!organisationId) return { err: m.CASE_NOT_FOUND, status: 404 };
	const settings = await getAnalystSettings(organisationId);
	if (!settings.enabled) return { err: m.ANALYST_DISABLED, status: 409 };
	const model = await describeAnalystModel(tenantId);
	if (!model.configured) return { err: m.ANALYST_NO_MODEL, status: 409 };
	if (model.managed && (await checkPlatformAiAllowance(organisationId, "analyst"))) return { err: m.FAIR_USE_ANALYST_PAUSED, status: 402 };
	const allowance = await analystAllowance(organisationId, settings);
	if (!allowance.ok) return { err: allowance.reason === "budget" ? m.ANALYST_BUDGET_SPENT : m.ANALYST_HOURLY_CAP_REACHED, status: 429 };

	const fresh = { status: "pending", reason: null, trigger: "manual", question, requestedByUserId: userId, attempts: 0, lockedUntil: null, queuedAt: now, startedAt: null, finishedAt: null };
	// Only a row that is not already in the queue: two people pressing at once queue one run.
	const { count } = await prisma.analystCaseInvestigation.updateMany({ where: { caseId, databaseConfigId: tenantId, status: { notIn: ["pending", "running"] } }, data: fresh });
	if (count) return null;
	const queued = await prisma.analystCaseInvestigation.findUnique({ where: { caseId }, select: { id: true } });
	if (queued) return { err: m.ANALYST_ALREADY_QUEUED, status: 409 };
	try {
		await prisma.analystCaseInvestigation.create({ data: { organisationId, databaseConfigId: tenantId, caseId, ...fresh } });
	} catch (err) {
		if (isUniqueViolation(err)) return { err: m.ANALYST_ALREADY_QUEUED, status: 409 };
		throw err;
	}
	return null;
}
