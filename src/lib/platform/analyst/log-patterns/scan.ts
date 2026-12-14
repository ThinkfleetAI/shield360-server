import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { consoleLog } from "@/utils/log";
import { mineTemplates, type MinedTemplate } from "./drain";
import { LATE_MS, liveWindowReader, MAX_WINDOW_MS, type WindowReader } from "./read";
import { logSearchHref } from "./view";

// SHIELD: AI Defense — log patterns in real time: the scan.
//
// Cheap detection on everything, the model on nothing here. Every few minutes,
// for a few environments at a time (the least recently read first), the miner:
//
//   1. takes the environment's lease (analyst_log_pattern_scans.lockedUntil)
//   2. reads the window since its last read (read.ts: one bounded query)
//   3. merges the window's patterns into templates (drain.ts), seeded with
//      the templates the environment already knows so their hashes hold
//   4. counts each template: a template never seen is new (unless this is the
//      environment's first scan: what is there then is its baseline, not news),
//      and one running far above its usual rate is a burst
//   5. raises at most MAX_BURST_ALERTS burst alerts for error templates
//
// New templates wait for a label (label.ts). The analyst labels them on its
// own only when the organization turned "run on its own" on; otherwise when a
// person asks. Either way each template hash is labeled once.

export const SCAN_LEASE_MS = 3 * 60_000;
export const MIN_WINDOW_MS = 60_000;
export const SCANS_PER_TICK = 10;
/** An environment is read again this long after its last read. */
export const SCAN_INTERVAL_MS = 4 * 60_000;
export const MAX_KNOWN_TEMPLATES = 2_000;
export const MAX_TEMPLATES_PER_ENV = 5_000;
export const PRUNE_AFTER_MS = 14 * 86_400_000;
/** A burst: this many times the usual rate, at least BURST_MIN_COUNT lines, from a template older than an hour. */
export const BURST_FACTOR = 5;
export const BURST_MIN_COUNT = 30;
export const BURST_MIN_AGE_MS = 3_600_000;
/** The usual rate never counts as lower than this, so a template that is usually silent needs real volume to burst. */
export const RATE_FLOOR_PER_MINUTE = 0.5;
const RATE_SMOOTHING = 0.2;
export const MAX_BURST_ALERTS = 3;

const ERROR_LEVELS = new Set(["error", "fatal"]);
export const isErrorTemplate = (levels: string[]) => levels.some((l) => ERROR_LEVELS.has(l));

export type Target = { organisationId: string; projectId: string; databaseConfigId: string };

export type ScanSummary = { patterns: number; templates: number; created: number; isNew: number; bursts: number; alerts: number; windowMs: number };
export type ScanOutcome = { status: "ok"; summary: ScanSummary } | { status: "busy" | "too_soon" } | { status: "failed" };

type Known = { id: string; hash: string; template: string; firstSeenAt: Date; ratePerMinute: number; totalCount: number; baseline: boolean };

/** The burst test for one template in one window. Pure. */
export function isBurst(count: number, windowMinutes: number, usualPerMinute: number, firstSeenAt: Date, now: Date): boolean {
	if (count < BURST_MIN_COUNT || windowMinutes <= 0) return false;
	if (now.getTime() - firstSeenAt.getTime() < BURST_MIN_AGE_MS) return false;
	return count / windowMinutes >= BURST_FACTOR * Math.max(usualPerMinute, RATE_FLOOR_PER_MINUTE);
}

export const smoothRate = (usual: number, current: number, isFirst: boolean) => (isFirst ? current : RATE_SMOOTHING * current + (1 - RATE_SMOOTHING) * usual);

type Emit = (event: Parameters<typeof import("@/lib/alerts/emit").emitAlertEvent>[0]) => Promise<unknown>;
const liveEmit: Emit = async (event) => (await import("@/lib/alerts/emit")).emitAlertEvent(event);

/** Takes the environment's lease, or says why not. */
async function claim(target: Target, now: Date): Promise<{ readTo: Date | null; warmed: boolean } | "busy" | "too_soon"> {
	const state = await prisma.analystLogPatternScan.upsert({
		where: { databaseConfigId: target.databaseConfigId },
		create: { databaseConfigId: target.databaseConfigId, organisationId: target.organisationId },
		update: {},
	});
	if (state.readTo && now.getTime() - state.readTo.getTime() < MIN_WINDOW_MS + LATE_MS) return "too_soon";
	const taken = await prisma.analystLogPatternScan.updateMany({
		where: { databaseConfigId: target.databaseConfigId, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
		data: { lockedUntil: new Date(now.getTime() + SCAN_LEASE_MS) },
	});
	if (!taken.count) return "busy";
	return { readTo: state.readTo, warmed: !!state.warmedAt };
}

/** One scan of one environment. Never throws. */
export async function scanEnvironment(target: Target, options: { now?: Date; reader?: WindowReader; emit?: Emit } = {}): Promise<ScanOutcome> {
	const now = options.now ?? new Date();
	const reader = options.reader ?? liveWindowReader;
	const emit = options.emit ?? liveEmit;
	let claimed: Awaited<ReturnType<typeof claim>>;
	try {
		claimed = await claim(target, now);
	} catch {
		return { status: "failed" };
	}
	if (claimed === "busy" || claimed === "too_soon") return { status: claimed };
	const until = new Date(now.getTime() - LATE_MS);
	const since = new Date(Math.max(claimed.readTo?.getTime() ?? 0, until.getTime() - MAX_WINDOW_MS));
	const windowMs = until.getTime() - since.getTime();
	try {
		const rows = await reader(target.databaseConfigId, since, until);
		const known = (await prisma.analystLogTemplate.findMany({
			where: { databaseConfigId: target.databaseConfigId },
			orderBy: { lastSeenAt: "desc" },
			take: MAX_KNOWN_TEMPLATES,
			select: { id: true, hash: true, template: true, firstSeenAt: true, ratePerMinute: true, totalCount: true, baseline: true },
		})) as Known[];
		const mined = mineTemplates(rows, undefined, known.map((k) => k.template));
		const byHash = new Map(known.map((k) => [k.hash, k]));
		const windowMinutes = windowMs / 60_000;
		const fresh: MinedTemplate[] = [];
		const bursts: MinedTemplate[] = [];
		const updates: Prisma.PrismaPromise<unknown>[] = [];
		for (const t of mined) {
			const k = byHash.get(t.hash);
			if (!k) {
				fresh.push(t);
				continue;
			}
			const burst = isBurst(t.count, windowMinutes, k.ratePerMinute, k.firstSeenAt, now);
			if (burst) bursts.push(t);
			updates.push(
				prisma.analystLogTemplate.update({
					where: { id: k.id },
					data: {
						lastSeenAt: t.lastSeen,
						windowCount: t.count,
						totalCount: Math.min(k.totalCount + t.count, 2_000_000_000),
						// A burst does not raise the usual rate it is measured against.
						ratePerMinute: burst ? k.ratePerMinute : smoothRate(k.ratePerMinute, t.count / windowMinutes, k.totalCount === 0),
						levels: t.levels,
						services: t.services,
						...(burst ? { burstAt: until } : {}),
					},
				})
			);
		}
		const room = Math.max(0, MAX_TEMPLATES_PER_ENV - known.length);
		const created = fresh.slice(0, room);
		if (updates.length) await prisma.$transaction(updates);
		if (created.length) {
			await prisma.analystLogTemplate.createMany({
				data: created.map((t) => ({
					organisationId: target.organisationId,
					databaseConfigId: target.databaseConfigId,
					hash: t.hash,
					template: t.template,
					levels: t.levels,
					services: t.services,
					firstSeenAt: t.firstSeen,
					lastSeenAt: t.lastSeen,
					totalCount: t.count,
					windowCount: t.count,
					ratePerMinute: t.count / windowMinutes,
					baseline: !claimed.warmed,
					labelStatus: claimed.warmed ? "pending" : "skipped",
				})),
				skipDuplicates: true,
			});
		}
		let alerts = 0;
		const m = getMessage();
		for (const t of bursts.filter((b) => isErrorTemplate(b.levels)).slice(0, MAX_BURST_ALERTS)) {
			const usual = byHash.get(t.hash)?.ratePerMinute ?? 0;
			await emit({
				organisationId: target.organisationId,
				projectId: target.projectId,
				databaseConfigId: target.databaseConfigId,
				kind: "logs.pattern_burst",
				severity: "warning",
				title: m.ANALYST_LOG_BURST_ALERT_TITLE(t.services[0] ?? "", Math.round(t.count / Math.max(1, windowMinutes)), Math.max(1, Math.round(usual * 10) / 10)),
				body: m.ANALYST_LOG_BURST_ALERT_BODY,
				link: logSearchHref(t.template),
				dedupeKey: `log-burst:${target.databaseConfigId}:${t.hash}`,
				occurredAt: until,
				attributes: { lines: t.count, windowMinutes: Math.round(windowMinutes), template: t.hash },
			}).catch(() => undefined);
			alerts++;
		}
		// Templates not seen for two weeks go: the store stays bounded.
		await prisma.analystLogTemplate.deleteMany({ where: { databaseConfigId: target.databaseConfigId, lastSeenAt: { lt: new Date(now.getTime() - PRUNE_AFTER_MS) } } });
		const summary: ScanSummary = { patterns: rows.length, templates: mined.length, created: created.length, isNew: claimed.warmed ? created.length : 0, bursts: bursts.length, alerts, windowMs };
		await prisma.analystLogPatternScan.update({
			where: { databaseConfigId: target.databaseConfigId },
			data: { readTo: until, warmedAt: claimed.warmed ? undefined : now, lockedUntil: null, lastOutcome: "ok", summary },
		});
		return { status: "ok", summary };
	} catch (err) {
		consoleLog(`Log pattern scan failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
		await prisma.analystLogPatternScan
			.update({ where: { databaseConfigId: target.databaseConfigId }, data: { lockedUntil: null, lastOutcome: "failed" } })
			.catch(() => undefined);
		return { status: "failed" };
	}
}

export type TickSummary = { due: number; scanned: number; busy: number; failed: number; labeled: number };

/** The scheduled tick: a few due environments, one at a time, then labels where the analyst runs on its own. */
export async function runDuePatternScans({ now = new Date(), limit = SCANS_PER_TICK }: { now?: Date; limit?: number } = {}): Promise<TickSummary> {
	const summary: TickSummary = { due: 0, scanned: 0, busy: 0, failed: 0, labeled: 0 };
	const [configs, states] = await Promise.all([
		prisma.databaseConfig.findMany({
			where: { projectId: { not: null } },
			select: { id: true, projectId: true, project: { select: { organisationId: true } } },
			orderBy: { id: "asc" },
			take: 5_000,
		}),
		prisma.analystLogPatternScan.findMany({ select: { databaseConfigId: true, readTo: true, lockedUntil: true }, take: 5_000 }),
	]);
	const last = new Map(states.map((s) => [s.databaseConfigId, s]));
	const due = configs
		.filter((c) => c.projectId && c.project?.organisationId)
		.filter((c) => {
			const s = last.get(c.id);
			if (s?.lockedUntil && s.lockedUntil > now) return false;
			return !s?.readTo || now.getTime() - s.readTo.getTime() >= SCAN_INTERVAL_MS;
		})
		.sort((a, b) => (last.get(a.id)?.readTo?.getTime() ?? 0) - (last.get(b.id)?.readTo?.getTime() ?? 0));
	summary.due = due.length;
	const { labelPendingTemplates } = await import("./label");
	const { getAnalystSettings } = await import("../settings");
	for (const c of due.slice(0, limit)) {
		const target = { organisationId: c.project!.organisationId, projectId: c.projectId!, databaseConfigId: c.id };
		const outcome = await scanEnvironment(target, { now });
		if (outcome.status === "ok") summary.scanned++;
		else if (outcome.status === "busy") summary.busy++;
		else if (outcome.status === "failed") summary.failed++;
		if (outcome.status !== "ok" || !outcome.summary.isNew) continue;
		// SHIELD: AI analyst on demand — the model runs on its own only where the organization turned that on.
		const settings = await getAnalystSettings(target.organisationId).catch(() => null);
		if (!settings?.enabled || !settings.autoRun) continue;
		const labeled = await labelPendingTemplates(target, { now });
		if (labeled.status === "ok") summary.labeled += labeled.labeled;
	}
	return summary;
}
