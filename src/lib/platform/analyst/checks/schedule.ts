import path from "path";
import prisma from "@/lib/prisma";
import Cron from "@/helpers/server/cron";
import { consoleLog } from "@/utils/log";
import { runDueNarratives, type NarrativeScheduleSummary } from "../narrative/schedule";
import { runCheckScan } from "./scan";

// The checks' schedule: each environment scanned once a day.
//
// The job runs every hour and scans the environments whose last scan started
// more than a day ago (or never), oldest first, a few per tick, one at a
// time. So the day's work is spread over the hours, a slow or failing
// environment holds up no other, and one missed tick is caught up by the
// next. AI_ANALYST_CHECKS_SCHEDULE changes when it runs.
//
// The same tick then writes the weekly briefings that have come due
// (narrative/schedule.ts): no second scheduler, and a failure of one never
// stops the other.

export const CHECKS_CRON_ID = "shield360-ai-analyst-checks";
export const CHECKS_CRON_ROUTE = "/api/analyst/checks/cron";
const DEFAULT_SCHEDULE = "23 * * * *";

/** An environment is due a day after its last scan started, less an hour so the hourly ticks do not drift it later each day. */
export const SCAN_INTERVAL_MS = 23 * 3_600_000;
/** Environments scanned per tick. */
export const SCANS_PER_TICK = 20;
/** Environments considered per tick: a bound on the read, not on the work. */
const MAX_CONFIGS = 5_000;

export type ScheduleSummary = { due: number; scanned: number; busy: number; failed: number; narratives?: NarrativeScheduleSummary | { error: true } };

export async function runDueCheckScans({
	now = new Date(),
	limit = SCANS_PER_TICK,
	narratives = true,
}: { now?: Date; limit?: number; narratives?: boolean } = {}): Promise<ScheduleSummary> {
	const summary: ScheduleSummary = { due: 0, scanned: 0, busy: 0, failed: 0 };
	const [configs, scans] = await Promise.all([
		prisma.databaseConfig.findMany({
			where: { projectId: { not: null } },
			select: { id: true, projectId: true, project: { select: { organisationId: true } } },
			orderBy: { id: "asc" },
			take: MAX_CONFIGS,
		}),
		prisma.analystCheckScan.findMany({ select: { databaseConfigId: true, lastStartedAt: true, lockedUntil: true }, take: MAX_CONFIGS }),
	]);
	const last = new Map(scans.map((s) => [s.databaseConfigId, s]));
	const cutoff = now.getTime() - SCAN_INTERVAL_MS;
	const due = configs
		.filter((c) => c.projectId && c.project?.organisationId)
		.filter((c) => {
			const scan = last.get(c.id);
			if (scan?.lockedUntil && scan.lockedUntil.getTime() > now.getTime()) return false;
			return !scan?.lastStartedAt || scan.lastStartedAt.getTime() < cutoff;
		})
		.sort((a, b) => (last.get(a.id)?.lastStartedAt?.getTime() ?? 0) - (last.get(b.id)?.lastStartedAt?.getTime() ?? 0));
	summary.due = due.length;

	// SHIELD: product modules — the analyst's checks are Security's.
	const { moduleJobGate } = await import("@/lib/modules/jobs");
	const gate = moduleJobGate("security");
	for (const config of due.slice(0, limit)) {
		if (!(await gate.allows(config.project!.organisationId))) continue;
		try {
			const result = await runCheckScan(
				{ organisationId: config.project!.organisationId, projectId: config.projectId!, databaseConfigId: config.id },
				{ trigger: "schedule", now }
			);
			if (result.ok) summary.scanned += 1;
			else if (result.reason === "busy") summary.busy += 1;
			else summary.failed += 1;
		} catch (err) {
			summary.failed += 1;
			consoleLog(`AI analyst scheduled scan failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
		}
	}
	if (narratives) {
		try {
			summary.narratives = await runDueNarratives({ now });
		} catch (err) {
			summary.narratives = { error: true };
			consoleLog(`AI analyst scheduled briefings failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
		}
	}
	return summary;
}

export async function restoreAnalystChecksCron(apiURL: string) {
	try {
		await new Cron().updateCrontab({
			cronId: CHECKS_CRON_ID,
			cronSchedule: process.env.AI_ANALYST_CHECKS_SCHEDULE || DEFAULT_SCHEDULE,
			cronEnvVars: { API_URL: apiURL, CRON_ID: CHECKS_CRON_ID },
			cronScriptPath: path.join(process.cwd(), "scripts/analyst/checks.js"),
			cronLogPath: path.join(process.cwd(), "logs/analyst/checks.log"),
		});
	} catch (e) {
		console.error("Failed to install AI analyst checks cron:", e);
	}
}
