import { Cron as Croner } from "croner";
import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { consoleLog } from "@/utils/log";
import { isAlertSeverity } from "@/lib/alerts/kinds";
import { queueNotification, raiseAlert, resolveAlert } from "@/lib/alerts/store";
import { routeEventAlert } from "@/lib/alerts/routing";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { probe, type ProbeResult, type RequestFn } from "@/lib/uptime/probe";
import type { LookupFn } from "@/lib/platform/connectors/datasource/http/safe-fetch";
import { UPTIME_LIMITS } from "@/lib/uptime/shared";
// SHIELD: multi-step synthetics — a multistep monitor runs its steps instead of one probe.
import { runSyntheticCheck, type StepRequestFn } from "@/lib/uptime/multistep";
import { decryptMonitorSecrets } from "@/lib/uptime/secrets";
import type { StepResult, SyntheticStep } from "@/lib/uptime/steps";

// SHIELD: uptime monitoring — the worker.
//
// A timer in each process that runs scheduled jobs (like the fast alert
// rules) ticks every 30 seconds. Each tick:
//
//   1. reads up to `limit` enabled monitors whose next check is due, oldest
//      first, and claims each one by moving nextCheckAt from what it read to
//      the next interval (one conditional update), so two workers never check
//      the same monitor twice;
//   2. caps how many one organisation may run per tick (UPTIME_MAX_PER_ORG,
//      30) and in parallel (3), with at most 10 checks in flight overall, so
//      one organisation's monitors cannot starve another's; the rest stay due
//      for the next tick;
//   3. probes each (lib/uptime/probe.ts: SSRF-safe, pinned DNS, verified TLS),
//      stores the result (uptime_checks, kept 14 days) and adds it to the day
//      (uptime_days, kept 400 days);
//   4. after `failAfter` failures in a row marks the monitor down and raises
//      an uptime.down alert (kept open until it recovers; routed to event
//      rules and, through the alert store, to incidents); on the next good
//      check marks it up and resolves the alert, telling the channels that
//      were told it was down;
//   5. warns once a day when an https monitor's certificate expires within
//      its tlsWarnDays (uptime.tls_expiring).
//
// Checks run from Shield360's own servers only ("shield360" region).

export const DEFAULT_UPTIME_SCHEDULE = "*/30 * * * * *";
const GLOBAL_CONCURRENCY = 10;
const ORG_CONCURRENCY = 3;
const DAY_MS = 86_400_000;

export const maxPerOrgPerTick = (env: Record<string, string | undefined> = process.env) => {
	const n = Number(env.UPTIME_MAX_PER_ORG);
	return Number.isInteger(n) && n >= 1 && n <= 500 ? n : 30;
};

type MonitorRow = NonNullable<Awaited<ReturnType<typeof prisma.uptimeMonitor.findFirst>>>;

export type UptimeDeps = { lookup?: LookupFn; request?: RequestFn; stepRequest?: StepRequestFn };

/** A check's outcome: a probe's, or a multi-step run's with each step. */
export type CheckResult = Omit<ProbeResult, "error"> & { error: string | null; steps?: StepResult[]; failedStep?: number | null };

export type UptimeSummary = { due: number; checked: number; up: number; down: number; deferred: number; skipped?: "busy" };

const dayOf = (at: Date) => new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));

const errorText = (code: string | null) => {
	const m = getMessage();
	return code ? m.UPTIME_ERRORS[code] || code : null;
};

async function record(monitor: MonitorRow, result: CheckResult, now: Date) {
	await prisma.uptimeCheck.create({
		data: {
			monitorId: monitor.id,
			organisationId: monitor.organisationId,
			checkedAt: now,
			ok: result.ok,
			statusCode: result.statusCode,
			responseMs: result.responseMs,
			error: result.error,
			...(result.steps ? { steps: result.steps as unknown as object[] } : {}),
		},
	});
	const day = dayOf(now);
	const ms = result.ok && result.responseMs !== null ? result.responseMs : 0;
	await prisma.uptimeDay.upsert({
		where: { monitorId_day: { monitorId: monitor.id, day } },
		create: { monitorId: monitor.id, organisationId: monitor.organisationId, day, checks: 1, failures: result.ok ? 0 : 1, totalMs: BigInt(ms), maxMs: ms },
		update: { checks: { increment: 1 }, failures: { increment: result.ok ? 0 : 1 }, totalMs: { increment: BigInt(ms) } },
	});
	if (ms) await prisma.uptimeDay.updateMany({ where: { monitorId: monitor.id, day, maxMs: { lt: ms } }, data: { maxMs: ms } });
}

const dedupeKeyOf = (monitor: { id: string }) => `uptime:${monitor.id}`;

function hostOf(url: string): string {
	try {
		return new URL(url).host;
	} catch {
		return "";
	}
}

/** Why it failed, in words; for a multi-step check, which step. */
function reasonOf(result: CheckResult): string {
	const m = getMessage();
	const reason = errorText(result.error) || "";
	const failed = result.failedStep ?? null;
	if (failed === null || !result.steps?.[failed]) return reason;
	return m.UPTIME_STEP_FAILED(failed + 1, result.steps[failed].name, reason);
}

async function raiseDown(monitor: MonitorRow, result: CheckResult, now: Date) {
	const m = getMessage();
	const { alert, created, escalated } = await raiseAlert({
		organisationId: monitor.organisationId,
		projectId: monitor.projectId,
		kind: "uptime.down",
		severity: isAlertSeverity(monitor.severity) ? monitor.severity : "critical",
		title: m.UPTIME_ALERT_DOWN_TITLE(monitor.name),
		body: m.UPTIME_ALERT_DOWN_BODY(hostOf(monitor.url), reasonOf(result), result.statusCode, monitor.consecutiveFailures + 1),
		link: `/telemetry/uptime?monitor=${encodeURIComponent(monitor.id)}`,
		dedupeKey: dedupeKeyOf(monitor),
		attributes: {
			monitor: monitor.name.slice(0, 200),
			...(monitor.service ? { service: monitor.service } : {}),
			host: hostOf(monitor.url),
			...(result.statusCode ? { statusCode: result.statusCode } : {}),
			...(result.error ? { reason: result.error } : {}),
			...(result.failedStep !== undefined && result.failedStep !== null ? { step: result.failedStep + 1 } : {}),
		},
		occurredAt: now,
		windowMinutes: null,
	});
	if (created || escalated) await routeEventAlert(alert, now);
}

async function resolveDown(monitor: MonitorRow, now: Date) {
	const open = await prisma.alertEvent.findUnique({ where: { organisationId_openKey: { organisationId: monitor.organisationId, openKey: dedupeKeyOf(monitor) } } });
	if (!open) return;
	const resolved = await resolveAlert(open.id, now);
	if (!resolved || !open.notifications) return;
	// Only the channels told it was down are told it is back.
	const told = await prisma.alertDelivery.findMany({
		where: { alertEventId: open.id, organisationId: monitor.organisationId, action: { in: ["fire", "escalate"] } },
		select: { channelId: true },
	});
	const channelIds = Array.from(new Set(told.map((d) => d.channelId)));
	if (channelIds.length) await queueNotification(resolved, [{ channelIds, projectId: monitor.projectId }], "resolve", now);
}

async function warnTls(monitor: MonitorRow, validTo: Date, now: Date) {
	if (!monitor.checkTls || !monitor.url.startsWith("https:")) return;
	const days = Math.floor((validTo.getTime() - now.getTime()) / DAY_MS);
	if (days > monitor.tlsWarnDays) return;
	const m = getMessage();
	await emitAlertEvent({
		organisationId: monitor.organisationId,
		projectId: monitor.projectId,
		kind: "uptime.tls_expiring",
		severity: days <= 3 ? "critical" : "warning",
		title: m.UPTIME_ALERT_TLS_TITLE(monitor.name, Math.max(0, days)),
		link: `/telemetry/uptime?monitor=${encodeURIComponent(monitor.id)}`,
		dedupeKey: `uptime-tls:${monitor.id}:${validTo.toISOString().slice(0, 10)}`,
		occurredAt: now,
		attributes: { monitor: monitor.name.slice(0, 200), ...(monitor.service ? { service: monitor.service } : {}), host: hostOf(monitor.url), daysLeft: Math.max(0, days) },
	});
}

/** Checks one claimed monitor and acts on the result. Never throws. */
export async function checkMonitor(monitor: MonitorRow, now: Date, deps: UptimeDeps = {}): Promise<CheckResult | null> {
	try {
		const steps = monitor.kind === "multistep" && Array.isArray(monitor.steps) ? (monitor.steps as unknown as SyntheticStep[]) : null;
		const result: CheckResult = steps
			? await runSyntheticCheck(steps, decryptMonitorSecrets(monitor.secretsEncrypted), { lookup: deps.lookup, request: deps.stepRequest }, monitor.timeoutSeconds)
			: await probe(
					{ url: monitor.url, method: monitor.method === "HEAD" ? "HEAD" : "GET", expectedStatus: monitor.expectedStatus, keyword: monitor.keyword, timeoutSeconds: monitor.timeoutSeconds },
					deps
				);
		await record(monitor, result, now);
		const failures = result.ok ? 0 : monitor.consecutiveFailures + 1;
		const goesDown = !result.ok && failures >= monitor.failAfter && monitor.status !== "down";
		const comesUp = result.ok && monitor.status === "down";
		const status = result.ok ? "up" : goesDown || monitor.status === "down" ? "down" : monitor.status === "unknown" ? "unknown" : monitor.status;
		await prisma.uptimeMonitor.updateMany({
			where: { id: monitor.id, organisationId: monitor.organisationId },
			data: {
				status,
				consecutiveFailures: failures,
				lastCheckedAt: now,
				lastStatusCode: result.statusCode,
				lastResponseMs: result.responseMs,
				lastError: result.error ? reasonOf(result) : null,
				lockedUntil: null,
				...(goesDown ? { downSince: now } : comesUp ? { downSince: null } : {}),
				...(result.certValidTo ? { tlsExpiresAt: result.certValidTo } : {}),
			},
		});
		if (goesDown) await raiseDown(monitor, result, now);
		else if (comesUp) await resolveDown(monitor, now);
		if (result.certValidTo) await warnTls(monitor, result.certValidTo, now);
		return result;
	} catch (err) {
		consoleLog(`Uptime check ${monitor.id} failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
		await prisma.uptimeMonitor.updateMany({ where: { id: monitor.id }, data: { lockedUntil: null } }).catch(() => undefined);
		return null;
	}
}

async function pool<T>(items: T[], size: number, work: (item: T) => Promise<void>) {
	let next = 0;
	const runners = Array.from({ length: Math.min(size, items.length) }, async () => {
		while (next < items.length) await work(items[next++]);
	});
	await Promise.all(runners);
}

let running = false;

/** One tick. Never overlaps itself in one process. */
export async function runUptimeChecks({ now = new Date(), limit = 300, deps = {} }: { now?: Date; limit?: number; deps?: UptimeDeps } = {}): Promise<UptimeSummary> {
	if (running) return { due: 0, checked: 0, up: 0, down: 0, deferred: 0, skipped: "busy" };
	running = true;
	try {
		const due = await prisma.uptimeMonitor.findMany({
			where: { enabled: true, nextCheckAt: { lte: now }, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
			orderBy: { nextCheckAt: "asc" },
			take: limit,
		});
		const summary: UptimeSummary = { due: due.length, checked: 0, up: 0, down: 0, deferred: 0 };
		const perOrg = new Map<string, MonitorRow[]>();
		const cap = maxPerOrgPerTick();
		for (const monitor of due) {
			const list = perOrg.get(monitor.organisationId) || [];
			if (list.length >= cap) {
				summary.deferred += 1;
				continue;
			}
			// Claim: only the run that read this nextCheckAt can move it.
			const { count } = await prisma.uptimeMonitor.updateMany({
				where: { id: monitor.id, enabled: true, nextCheckAt: monitor.nextCheckAt },
				data: { nextCheckAt: new Date(now.getTime() + monitor.intervalMinutes * 60_000), lockedUntil: new Date(now.getTime() + (monitor.timeoutSeconds + 60) * 1000) },
			});
			if (!count) continue;
			list.push(monitor);
			perOrg.set(monitor.organisationId, list);
		}
		let inFlight = 0;
		const waiters: (() => void)[] = [];
		const acquire = () => (inFlight < GLOBAL_CONCURRENCY ? (inFlight++, Promise.resolve()) : new Promise<void>((r) => waiters.push(r)));
		const release = () => {
			const next = waiters.shift();
			if (next) next();
			else inFlight--;
		};
		await Promise.all(
			Array.from(perOrg.values()).map((monitors) =>
				pool(monitors, ORG_CONCURRENCY, async (monitor) => {
					await acquire();
					try {
						const result = await checkMonitor(monitor, now, deps);
						if (!result) return;
						summary.checked += 1;
						if (result.ok) summary.up += 1;
						else summary.down += 1;
					} finally {
						release();
					}
				})
			)
		);
		return summary;
	} finally {
		running = false;
	}
}

/** For tests. */
export function resetUptimeWorker() {
	running = false;
}

/** Deletes check results past 14 days and daily totals past 400. */
export async function pruneUptime(now = new Date()): Promise<{ checks: number; days: number }> {
	const { count: checks } = await prisma.uptimeCheck.deleteMany({ where: { checkedAt: { lt: new Date(now.getTime() - UPTIME_LIMITS.rawRetentionDays * DAY_MS) } } });
	const { count: days } = await prisma.uptimeDay.deleteMany({ where: { day: { lt: new Date(now.getTime() - UPTIME_LIMITS.dayRetentionDays * DAY_MS) } } });
	return { checks, days };
}

/** The schedule from UPTIME_SCHEDULE (cron with seconds), or null when turned off. */
export function uptimeSchedule(env: Record<string, string | undefined> = process.env): string | null {
	const raw = (env.UPTIME_SCHEDULE || "").trim();
	if (["off", "false", "0", "none"].includes(raw.toLowerCase())) return null;
	if (!raw) return DEFAULT_UPTIME_SCHEDULE;
	try {
		new Croner(raw, { paused: true }).stop();
		return raw;
	} catch {
		consoleLog(`UPTIME_SCHEDULE is not a valid schedule; using ${DEFAULT_UPTIME_SCHEDULE}.`);
		return DEFAULT_UPTIME_SCHEDULE;
	}
}

let timer: Croner | null = null;

/** Starts the uptime worker in this process, once. Called at start-up only where scheduled jobs run. */
export function startUptimeWorker(env: Record<string, string | undefined> = process.env): boolean {
	if (timer) return true;
	const schedule = uptimeSchedule(env);
	if (!schedule) {
		consoleLog("Uptime checks are off (UPTIME_SCHEDULE).");
		return false;
	}
	timer = new Croner(schedule, { protect: true, timezone: "UTC" }, async () => {
		try {
			await runUptimeChecks();
		} catch (err) {
			consoleLog(`Uptime checks failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
		}
	});
	consoleLog(`Uptime checks every tick of "${schedule}".`);
	return true;
}

/** For tests. */
export function stopUptimeWorker() {
	timer?.stop();
	timer = null;
}
