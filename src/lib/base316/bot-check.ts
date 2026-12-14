import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { usesBase316 } from "@/lib/base316/config";
import { fairUseLimits, organisationIdOf, startOfNextUtcMonth, usagePeriod } from "@/lib/base316/fair-use";
import { BOT_CHECK_FAIR_USE } from "@/lib/base316/plans";
import { BOT_CHECK_TABS, botCheckTabLink } from "@/lib/platform/bot-check/links";
import { BOT_CHECK_LIMIT_CODE, type BotCheckAllowanceView, type BotCheckCharge } from "@/lib/billing/bot-check";
import { consoleLog } from "@/utils/log";

// SHIELD: Shield360 Bot Check (SaaS) — the plan's allowances, as Base316
// grants them: sites (botCheckSites) across the organization's environments,
// and siteverify calls with a site's secret a calendar month (UTC,
// botCheckVerificationsPerMonth). Reached only through lib/billing/bot-check,
// and only where Base316 sells the plans.
//
// Sites: one more than the plan's count is refused with an upgrade when it is
// added. Deleting one frees its place.
//
// Checks: counted in hosted_usage (bot_check_verifications). A site's forms
// must not break the moment the allowance is used, so like telemetry it is
// soft: administrators are alerted at warnAtPercent and at 100%, and only
// above hardCeilingPercent does siteverify answer 429. Each pod adds its calls
// up and writes them at most every FLUSH_MS or FLUSH_CALLS, so siteverify
// does not write a row per call; a pod that stops loses at most that many.
// Fails open throughout.

const CACHE_MS = 60_000;
const DATABASE_CACHE_MS = 5 * 60_000;
const FLUSH_MS = 30_000;
const FLUSH_CALLS = 200;
/** What Retry-After says above the ceiling: usage is re-read every minute, an upgrade lands within the hour. */
const RETRY_AFTER_SECONDS = 3_600;

type Crossing = "botCheckWarnedAt" | "botCheckReachedAt" | "botCheckCeilingAt";

type MonthState = {
	period: string;
	/** The stored count as last read or written. */
	stored: number;
	/** Calls this pod has counted and not yet written. */
	pending: number;
	readAt: number;
	flushedAt: number;
	flushing: Promise<void> | null;
};

const databaseOrganisation = new Map<string, { organisationId: string | null; at: number }>();
const months = new Map<string, MonthState>();

const isUniqueViolation = (err: unknown) => (err as { code?: string } | null)?.code === "P2002";

async function organisationOfDatabase(databaseConfigId: string): Promise<string | null> {
	const hit = databaseOrganisation.get(databaseConfigId);
	if (hit && Date.now() - hit.at < DATABASE_CACHE_MS) return hit.organisationId;
	const config = await prisma.databaseConfig.findUnique({ where: { id: databaseConfigId }, select: { projectId: true } });
	const organisationId = config?.projectId ? await organisationIdOf(config.projectId) : null;
	databaseOrganisation.set(databaseConfigId, { organisationId, at: Date.now() });
	return organisationId;
}

async function limitsOf(organisationId: string) {
	if (!usesBase316()) return null;
	return fairUseLimits(organisationId);
}

export const ceilingOf = (allowed: number) => Math.floor((allowed * BOT_CHECK_FAIR_USE.hardCeilingPercent) / 100);

async function storedThisMonth(organisationId: string, period: string): Promise<number> {
	const row = await prisma.hostedUsage.findUnique({ where: { organisationId_period: { organisationId, period } }, select: { botCheckVerifications: true } });
	return Number(row?.botCheckVerifications ?? 0);
}

/** Every site of the organization, across its environments. */
export const siteCount = (organisationId: string) => prisma.botCheckSite.count({ where: { databaseConfig: { project: { organisationId } } } });

export async function refuseExtraSite(organisationId: string): Promise<Response | null> {
	const limit = (await limitsOf(organisationId))?.botCheckSites ?? null;
	if (limit === null) return null;
	if ((await siteCount(organisationId)) < limit) return null;
	const message = getMessage().BOT_CHECK_SITE_LIMIT(limit);
	return Response.json(
		{ err: message, error: message, code: BOT_CHECK_LIMIT_CODE, limit: "bot_check_sites", allowed: limit, upgrade: true },
		{ status: 402, headers: { "Cache-Control": "private, no-store" } }
	);
}

export async function allowanceView(organisationId: string, now = new Date()): Promise<BotCheckAllowanceView | null> {
	const limits = await limitsOf(organisationId);
	if (!limits) return null;
	const sitesLimit = limits.botCheckSites ?? null;
	const allowed = limits.botCheckVerificationsPerMonth ?? null;
	if (sitesLimit === null && allowed === null) return null;
	const period = usagePeriod(now);
	const [sites, stored] = await Promise.all([siteCount(organisationId), allowed === null ? 0 : storedThisMonth(organisationId, period)]);
	const used = stored + (months.get(organisationId)?.period === period ? months.get(organisationId)!.pending : 0);
	return {
		sites: { used: sites, limit: sitesLimit },
		checks:
			allowed === null
				? null
				: { used, allowed, over: used >= allowed, refused: used >= ceilingOf(allowed), resetsAt: startOfNextUtcMonth(now).toISOString() },
	};
}

async function addCalls(organisationId: string, period: string, count: number) {
	const where = { organisationId_period: { organisationId, period } };
	const update = { botCheckVerifications: { increment: BigInt(count) } };
	const select = { id: true, botCheckVerifications: true, botCheckWarnedAt: true, botCheckReachedAt: true, botCheckCeilingAt: true };
	try {
		return await prisma.hostedUsage.upsert({ where, create: { organisationId, period, botCheckVerifications: BigInt(count) }, update, select });
	} catch (err) {
		// Two pods' first writes of the month at once: the other created the row.
		if (!isUniqueViolation(err)) throw err;
		return prisma.hostedUsage.update({ where, data: update, select });
	}
}

async function alertCrossings(
	organisationId: string,
	row: { id: string; botCheckWarnedAt: Date | null; botCheckReachedAt: Date | null; botCheckCeilingAt: Date | null },
	used: number,
	allowed: number,
	now: Date,
	emit: typeof emitAlertEvent
) {
	const m = getMessage();
	const resetsAt = startOfNextUtcMonth(now).toISOString();
	const period = usagePeriod(now);
	// The highest one crossed only: a jump from 80% to 160% sends one alert.
	const crossing: { column: Crossing; title: string; severity: "warning" | "critical"; refused: boolean } | null =
		used >= ceilingOf(allowed)
			? { column: "botCheckCeilingAt", title: m.BOT_CHECK_CEILING_TITLE, severity: "critical", refused: true }
			: used >= allowed
				? { column: "botCheckReachedAt", title: m.BOT_CHECK_REACHED_TITLE, severity: "warning", refused: false }
				: used >= (allowed * BOT_CHECK_FAIR_USE.warnAtPercent) / 100
					? { column: "botCheckWarnedAt", title: m.BOT_CHECK_WARNED_TITLE, severity: "warning", refused: false }
					: null;
	if (!crossing || row[crossing.column]) return;
	const { count } = await prisma.hostedUsage.updateMany({ where: { id: row.id, [crossing.column]: null }, data: { [crossing.column]: now } });
	if (count !== 1) return;
	await emit({
		organisationId,
		kind: `fair_use.bot_check_${crossing.column === "botCheckCeilingAt" ? "ceiling" : crossing.column === "botCheckReachedAt" ? "reached" : "warned"}`,
		severity: crossing.severity,
		title: crossing.title,
		body: m.BOT_CHECK_ALERT_BODY(used, allowed, resetsAt, crossing.refused),
		link: botCheckTabLink(BOT_CHECK_TABS.analytics),
		dedupeKey: `fair_use:bot_check:${period}:${crossing.column}`,
		attributes: { period, allowed, used },
	});
}

async function flush(organisationId: string, state: MonthState, allowed: number, now: Date, emit: typeof emitAlertEvent) {
	const count = state.pending;
	if (!count) return;
	state.pending = 0;
	state.flushedAt = Date.now();
	try {
		const row = await addCalls(organisationId, state.period, count);
		state.stored = Number(row.botCheckVerifications);
		state.readAt = Date.now();
		await alertCrossings(organisationId, row, state.stored, allowed, now, emit);
	} catch (err) {
		// Bookkeeping, not the answer: the calls were answered; the count catches up on the next write.
		state.pending += count;
		consoleLog(`Bot Check: checks for ${organisationId} not counted: ${err instanceof Error ? err.name : "error"}`);
	}
}

/**
 * Counts one siteverify call with a site's secret against the organization's
 * month, and refuses it only above the hard ceiling.
 */
export async function chargeVerification(databaseConfigId: string, now = new Date(), emit: typeof emitAlertEvent = emitAlertEvent): Promise<BotCheckCharge> {
	if (!usesBase316()) return { allowed: true };
	const organisationId = await organisationOfDatabase(databaseConfigId);
	if (!organisationId) return { allowed: true };
	const allowed = (await limitsOf(organisationId))?.botCheckVerificationsPerMonth ?? null;
	if (allowed === null) return { allowed: true };

	const period = usagePeriod(now);
	let state = months.get(organisationId);
	if (!state || state.period !== period) {
		state = { period, stored: 0, pending: 0, readAt: 0, flushedAt: Date.now(), flushing: null };
		months.set(organisationId, state);
	}
	if (Date.now() - state.readAt >= CACHE_MS) {
		state.stored = await storedThisMonth(organisationId, period);
		state.readAt = Date.now();
	}
	if (state.stored + state.pending >= ceilingOf(allowed)) {
		// Make sure the ceiling alert has gone out (a pod that only ever sees the full count).
		if (state.pending && !state.flushing) state.flushing = flush(organisationId, state, allowed, now, emit).finally(() => (state!.flushing = null));
		return { allowed: false, retryAfter: RETRY_AFTER_SECONDS };
	}
	state.pending += 1;
	if (!state.flushing && (state.pending >= FLUSH_CALLS || Date.now() - state.flushedAt >= FLUSH_MS)) {
		// Not awaited: the answer never waits on the bookkeeping, and flush never throws.
		const s = state;
		s.flushing = flush(organisationId, s, allowed, now, emit).finally(() => (s.flushing = null));
	}
	return { allowed: true };
}

/** Test hook. */
export function resetBotCheckAllowanceState() {
	databaseOrganisation.clear();
	months.clear();
}
