import { Cron as Croner } from "croner";
import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";
import { RULE_TYPE_DEFINITIONS } from "@/lib/alerts/rules/types";
import { claimRule, evaluateRule, type EvaluationSummary, type RuleRow } from "@/lib/alerts/rules/evaluate";
import type { MetricSources } from "@/lib/alerts/rules/metrics";

// SHIELD: the fast cadence — windowed span-health rules (span_health) read
// every 15 seconds rather than every 5 minutes. No new service: a timer in
// each process that runs scheduled jobs (SHIELD360_ROLE all or worker).
//
// Safe across workers and against itself:
//
// - Each rule is claimed before it is read (claimRule moves lastEvaluatedAt
//   from what this run read to now, in one conditional update), so two pods
//   ticking at once never both evaluate a rule, and a rule read within the
//   last FAST_DUE_MS is skipped.
// - One run at a time per process: a tick that arrives while the last run is
//   still going is skipped, not queued.
// - A run stops claiming rules once its time budget is spent; the rules it
//   did not reach are the oldest-evaluated first on the next tick.
//
// The scheduled jobs (every five minutes) keep every other rule type on its
// own cadence; notifications go out at once (lib/alerts/deliver-now.ts).

export const FAST_RULE_TYPES = Object.values(RULE_TYPE_DEFINITIONS)
	.filter((d) => d.cadence === "fast")
	.map((d) => d.type);

export const DEFAULT_FAST_SCHEDULE = "*/15 * * * * *";
/** A rule read more recently than this is not read again. */
export const FAST_DUE_MS = 5_000;
/** How long one run may keep claiming rules. */
export const FAST_BUDGET_MS = 12_000;

export function isFastDue(rule: Pick<RuleRow, "lastEvaluatedAt">, now: Date): boolean {
	return !rule.lastEvaluatedAt || now.getTime() - rule.lastEvaluatedAt.getTime() >= FAST_DUE_MS;
}

export type FastSummary = EvaluationSummary & { skipped?: "busy"; stoppedEarly?: boolean };

let running = false;

/** For tests. */
export function resetFastEvaluation() {
	running = false;
}

/** One run of the fast cadence. Never overlaps itself in one process. */
export async function runFastRuleEvaluation(
	sources: MetricSources,
	{
		now = () => new Date(),
		limit = 200,
		budgetMs = FAST_BUDGET_MS,
	}: { now?: () => Date; limit?: number; budgetMs?: number } = {}
): Promise<FastSummary> {
	if (running) return { considered: 0, evaluated: 0, outcomes: {}, skipped: "busy" };
	running = true;
	try {
		const started = now();
		const rules = await prisma.alertRule.findMany({
			where: { enabled: true, type: { in: FAST_RULE_TYPES } },
			orderBy: [{ lastEvaluatedAt: { sort: "asc", nulls: "first" } }],
			take: limit,
		});
		const summary: FastSummary = { considered: rules.length, evaluated: 0, outcomes: {} };
		for (const rule of rules) {
			const at = now();
			if (at.getTime() - started.getTime() >= budgetMs) {
				summary.stoppedEarly = true;
				break;
			}
			if (!isFastDue(rule, at)) continue;
			if (!(await claimRule(rule, at))) continue;
			summary.evaluated += 1;
			const outcome = await evaluateRule(rule, sources, at);
			summary.outcomes[outcome] = (summary.outcomes[outcome] || 0) + 1;
		}
		return summary;
	} finally {
		running = false;
	}
}

/** The schedule from ALERTS_FAST_EVALUATE_SCHEDULE (cron with seconds), or null when turned off. */
export function fastSchedule(env: Record<string, string | undefined> = process.env): string | null {
	const raw = (env.ALERTS_FAST_EVALUATE_SCHEDULE || "").trim();
	if (["off", "false", "0", "none"].includes(raw.toLowerCase())) return null;
	if (!raw) return DEFAULT_FAST_SCHEDULE;
	try {
		new Croner(raw, { paused: true }).stop();
		return raw;
	} catch {
		consoleLog(`ALERTS_FAST_EVALUATE_SCHEDULE is not a valid schedule; using ${DEFAULT_FAST_SCHEDULE}.`);
		return DEFAULT_FAST_SCHEDULE;
	}
}

let timer: Croner | null = null;

/**
 * Starts the fast cadence in this process, once. Called at start-up only where
 * scheduled jobs run.
 */
export function startFastRuleEvaluation(env: Record<string, string | undefined> = process.env): boolean {
	if (timer) return true;
	const schedule = fastSchedule(env);
	if (!schedule) {
		consoleLog("Fast alert rules are off (ALERTS_FAST_EVALUATE_SCHEDULE).");
		return false;
	}
	timer = new Croner(schedule, { protect: true, timezone: "UTC" }, async () => {
		try {
			const { liveMetricSources } = await import("@/lib/alerts/rules/metrics");
			const summary = await runFastRuleEvaluation(liveMetricSources);
			if (summary.stoppedEarly) consoleLog(`Fast alert rules: run stopped at its time budget after ${summary.evaluated} of ${summary.considered}.`);
			// SHIELD: incidents — escalation levels whose delay is up are paged within seconds.
			const { runIncidentEscalations } = await import("@/lib/incidents/engine");
			await runIncidentEscalations();
		} catch (err) {
			consoleLog(`Fast alert rules failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
		}
	});
	consoleLog(`Fast alert rules every tick of "${schedule}".`);
	return true;
}

/** For tests. */
export function stopFastRuleEvaluation() {
	timer?.stop();
	timer = null;
}
