import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { organisationOfConfig } from "@/lib/audit/record";
import { checkPlatformAiAllowance } from "@/lib/billing/fair-use";
import { analystAllowance } from "../../budget";
import { describeAnalystModel } from "../../model";
import { getAnalystSettings } from "../../settings";
import { AUTO_RUNS_PER_HOUR, type CaseRunRefusal } from "../queue";
import { STORY_WINDOW_HOURS } from "./types";

export { parseWindowHours } from "./input";

// SHIELD: AI attack story — which cases get one, and when.
//
// On demand by default (#942): a story is built when a person presses "Build
// attack story", after the same checks "Investigate with AI" makes — the
// analyst is on, a model is configured, the plan's allowance and the
// organization's budget and hourly cap have room. Automatic runs only where
// the organization turned them on: the case investigator queues a story
// beside its own run, held to the same hourly cap. One row per case, reused,
// so a case is never queued twice.

const HOUR_MS = 3_600_000;
const ACTIVE = ["pending", "running", "done"];

const isUniqueViolation = (err: unknown) => (err as { code?: string })?.code === "P2002";

/**
 * "Build attack story" and "Rebuild": queues an open case of this
 * environment. A case in another environment is not found.
 */
export async function requestAttackStory(tenantId: string, caseId: string, userId: string, windowHours: number, now = new Date()): Promise<CaseRunRefusal | null> {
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

	const fresh = { status: "pending", reason: null, trigger: "manual", windowHours, requestedByUserId: userId, attempts: 0, lockedUntil: null, queuedAt: now, startedAt: null, finishedAt: null };
	const { count } = await prisma.analystAttackStory.updateMany({ where: { caseId, databaseConfigId: tenantId, status: { notIn: ["pending", "running"] } }, data: fresh });
	if (count) return null;
	const queued = await prisma.analystAttackStory.findUnique({ where: { caseId }, select: { id: true } });
	if (queued) return { err: m.ATTACK_STORY_ALREADY_QUEUED, status: 409 };
	try {
		await prisma.analystAttackStory.create({ data: { organisationId, databaseConfigId: tenantId, caseId, ...fresh } });
	} catch (err) {
		if (isUniqueViolation(err)) return { err: m.ATTACK_STORY_ALREADY_QUEUED, status: 409 };
		throw err;
	}
	return null;
}

export type StoryQueueOutcome = "queued" | "storm_cap" | "on_demand" | "disabled" | "exists";

/**
 * An automatic story beside an automatic investigation. The caller has
 * already checked the severity floor; this checks the switch again, so a
 * story is never queued for an organization that runs the analyst on demand.
 */
export async function queueAttackStory(found: { id: string; databaseConfigId: string; organisationId: string }, now = new Date()): Promise<StoryQueueOutcome> {
	const settings = await getAnalystSettings(found.organisationId);
	if (!settings.enabled) return "disabled";
	if (!settings.autoRun) return "on_demand";
	const lastHour = await prisma.analystAttackStory.count({
		where: { organisationId: found.organisationId, trigger: "auto", status: { in: ACTIVE }, queuedAt: { gte: new Date(now.getTime() - HOUR_MS) } },
	});
	const capped = lastHour >= (settings.hourlyRunCap ?? AUTO_RUNS_PER_HOUR);
	try {
		await prisma.analystAttackStory.create({
			data: {
				organisationId: found.organisationId,
				databaseConfigId: found.databaseConfigId,
				caseId: found.id,
				status: capped ? "skipped" : "pending",
				reason: capped ? "storm_cap" : null,
				trigger: "auto",
				windowHours: STORY_WINDOW_HOURS.fallback,
				queuedAt: now,
				...(capped ? { finishedAt: now } : {}),
			},
		});
	} catch (err) {
		if (isUniqueViolation(err)) return "exists";
		throw err;
	}
	return capped ? "storm_cap" : "queued";
}
