import { Cron as Croner } from "croner";
import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";

// SHIELD: security automation — one tick a minute in each process that runs
// scheduled jobs (SHIELD360_ROLE all or worker):
//
//   playbooks     queued and approved runs are worked; stale approvals expire
//   feeds         threat-intel feeds whose refresh is due are fetched (a few
//                 per tick, each claimed by a lease)
//   matching      each environment with indicators is matched every
//                 MATCH_EVERY_MS against the last minutes of its traffic
//   risk          each environment with security activity is scored every
//                 SCORE_EVERY_MS
//   retention     expired indicators, old matches and old runs, once an hour
//
// Each environment is claimed with a conditional update of its
// security_automation_state row, so several workers never do the same work.
// SECURITY_AUTOMATION_SCHEDULE (cron with seconds) changes the cadence; "off"
// turns it off.

export const DEFAULT_SCHEDULE = "0 * * * * *";
export const MATCH_EVERY_MS = 5 * 60_000;
export const SCORE_EVERY_MS = 5 * 60_000;
const BUDGET_MS = 45_000;
const MAX_ENVIRONMENTS = 200;
const FEEDS_PER_TICK = 5;

export function automationSchedule(env: Record<string, string | undefined> = process.env): string | null {
	const raw = (env.SECURITY_AUTOMATION_SCHEDULE || "").trim();
	if (["off", "false", "0", "none"].includes(raw.toLowerCase())) return null;
	if (!raw) return DEFAULT_SCHEDULE;
	try {
		new Croner(raw, { paused: true }).stop();
		return raw;
	} catch {
		consoleLog(`SECURITY_AUTOMATION_SCHEDULE is not a valid schedule; using ${DEFAULT_SCHEDULE}.`);
		return DEFAULT_SCHEDULE;
	}
}

/** Claims an environment's match or score pass; false when another worker has it or it ran moments ago. */
export async function claimPass(databaseConfigId: string, what: "matchedAt" | "scoredAt", everyMs: number, now: Date): Promise<boolean> {
	const due = new Date(now.getTime() - everyMs);
	const { count } = await prisma.securityAutomationState.updateMany({ where: { databaseConfigId, OR: [{ [what]: null }, { [what]: { lte: due } }] }, data: { [what]: now } });
	if (count) return true;
	try {
		await prisma.securityAutomationState.create({ data: { databaseConfigId, [what]: now } });
		return true;
	} catch {
		return false;
	}
}

const distinct = (rows: { databaseConfigId: string }[]) => Array.from(new Set(rows.map((r) => r.databaseConfigId)));

/** Environments with threat intel to match. */
async function matchEnvironments(): Promise<string[]> {
	const [feeds, manual] = await Promise.all([
		prisma.threatIntelFeed.findMany({ where: { enabled: true }, select: { databaseConfigId: true }, distinct: ["databaseConfigId"], take: MAX_ENVIRONMENTS }),
		prisma.threatIntelIndicator.findMany({ where: { sourceKey: "manual" }, select: { databaseConfigId: true }, distinct: ["databaseConfigId"], take: MAX_ENVIRONMENTS }),
	]);
	return distinct([...feeds, ...manual]).slice(0, MAX_ENVIRONMENTS);
}

/** Environments with something to score: Edge, response rules, playbooks, threat intel or open cases. */
async function scoreEnvironments(): Promise<string[]> {
	const take = MAX_ENVIRONMENTS;
	const sets = await Promise.all([
		prisma.edgeInstance.findMany({ select: { databaseConfigId: true }, distinct: ["databaseConfigId"], take }),
		// SHIELD: one rules engine — threshold rules (the response rules, moved into the rule set).
		import("@/lib/security/rules/threshold").then(({ thresholdEnvironments }) => thresholdEnvironments(take)).then((ids) => ids.map((databaseConfigId) => ({ databaseConfigId }))),
		prisma.securityPlaybook.findMany({ where: { enabled: true }, select: { databaseConfigId: true }, distinct: ["databaseConfigId"], take }),
		prisma.securityCase.findMany({ where: { status: { in: ["new", "investigating", "escalated"] } }, select: { databaseConfigId: true }, distinct: ["databaseConfigId"], take }),
	]);
	return distinct(sets.flat()).slice(0, MAX_ENVIRONMENTS);
}

let lastPurge = 0;
let running = false;

export type TickSummary = { runs: number; feeds: number; matched: number; scored: number; stoppedEarly?: boolean; skipped?: "busy" };

export async function securityAutomationTick(now: () => Date = () => new Date()): Promise<TickSummary> {
	const summary: TickSummary = { runs: 0, feeds: 0, matched: 0, scored: 0 };
	if (running) return { ...summary, skipped: "busy" };
	running = true;
	const started = now();
	const over = () => now().getTime() - started.getTime() >= BUDGET_MS;
	try {
		const { processPlaybookRuns } = await import("@/lib/security/playbooks/runner");
		summary.runs = (await processPlaybookRuns()).worked;

		const ti = await import("@/lib/security/threat-intel/store");
		for (const feed of await ti.dueFeeds(started, FEEDS_PER_TICK)) {
			if (over()) break;
			if ((await ti.refreshFeed(feed.databaseConfigId, feed.id, now())).status !== "busy") summary.feeds++;
		}

		const { environmentOf } = await import("@/lib/platform/response-rules/store");
		const { emitAlertEvent } = await import("@/lib/alerts/emit");
		const { liveObservations } = await import("@/lib/security/threat-intel/observe");
		for (const id of await matchEnvironments()) {
			if (over()) {
				summary.stoppedEarly = true;
				break;
			}
			if (!(await claimPass(id, "matchedAt", MATCH_EVERY_MS, now()))) continue;
			const env = await environmentOf(id);
			if (!env) continue;
			await ti.matchEnvironment(env, now(), { emit: emitAlertEvent, observations: liveObservations }).catch((err: unknown) => consoleLog(`Threat intel matching failed: ${err instanceof Error ? err.message.slice(0, 120) : "error"}`));
			summary.matched++;
		}

		const { scoreEnvironment } = await import("@/lib/security/risk/store");
		const { playbooksOnRisk } = await import("@/lib/security/playbooks/hook");
		for (const id of await scoreEnvironments()) {
			if (over()) {
				summary.stoppedEarly = true;
				break;
			}
			if (!(await claimPass(id, "scoredAt", SCORE_EVERY_MS, now()))) continue;
			const env = await environmentOf(id);
			if (!env) continue;
			await scoreEnvironment(env, now(), { onScore: (e, entity, previous) => playbooksOnRisk(e, entity, previous) }).catch((err: unknown) =>
				consoleLog(`Risk scoring failed: ${err instanceof Error ? err.message.slice(0, 120) : "error"}`)
			);
			summary.scored++;
		}

		if (started.getTime() - lastPurge >= 3_600_000) {
			lastPurge = started.getTime();
			const { purgePlaybookRuns } = await import("@/lib/security/playbooks/runner");
			await Promise.allSettled([ti.purgeThreatIntel(started), purgePlaybookRuns(started)]);
		}
		return summary;
	} finally {
		running = false;
	}
}

let timer: Croner | null = null;

export function startSecurityAutomation(env: Record<string, string | undefined> = process.env): boolean {
	if (timer) return true;
	const schedule = automationSchedule(env);
	if (!schedule) {
		consoleLog("Security automation is off (SECURITY_AUTOMATION_SCHEDULE).");
		return false;
	}
	timer = new Croner(schedule, { protect: true, timezone: "UTC" }, async () => {
		try {
			const s = await securityAutomationTick();
			if (s.stoppedEarly) consoleLog("Security automation: tick stopped at its time budget.");
		} catch (err) {
			consoleLog(`Security automation failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
		}
	});
	return true;
}

/** For tests. */
export function stopSecurityAutomation() {
	timer?.stop();
	timer = null;
	running = false;
}
