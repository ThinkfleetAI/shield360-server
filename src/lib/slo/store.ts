import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { AlertError, type AlertScope } from "@/lib/alerts/scope";
import {
	DEFAULT_WINDOW_DAYS,
	MAX_SLOS_PER_CONFIG,
	isSloId,
	isSloIndicator,
	isSloWindowDays,
	parseSloInput,
	type AlertTier,
	type Counts,
	type SloDetailView,
	type SloFiredAlert,
	type SloInput,
	type SloListView,
	type SloPoint,
	type SloSnapshot,
	type SloSuggestion,
	type SloView,
} from "@/lib/slo/shared";
import { addCounts, budgetRemaining, errorBudget, evaluateTiers, shareUnderThreshold, sloStatus, suggestTarget, windowsToRead } from "@/lib/slo/math";
import { FILL_MAX_MS, RECENT_MAX_MS, SUGGEST_LEVELS, SUGGEST_RAW_MS, buildHoursQuery, buildSuggestRollupQuery, buildWindowsQuery, type SliSpec } from "@/lib/slo/sql";
import { num, traceReader, type SloReader } from "@/lib/slo/read";

// SHIELD: service level objectives — what the routes and the burn-rate rule
// read and change. SLOs belong to the caller's project and environment
// (database config); every read and write names all three, so an id from
// another project or environment is a 404.
//
// Reading an SLO ("refreshing" it):
//
//   1. hours: good/total per UTC hour are kept in slo_hours. The first read
//      takes the newest week; each later one reads the hours since the last
//      (and the two before, for late spans) plus one more week back, until
//      the whole window is held. At most two ClickHouse reads of a week each.
//   2. recent: one read of the trailing windows the burn-rate tiers need that
//      are shorter than RECENT_MAX_MS (5 min … 6 h), and the current hour.
//   3. the snapshot — status, SLI, budget left and every tier's burn rates —
//      is computed and kept on the row, so the list shows it without reading.
//
// An uptime SLO reads the monitor's checks (kept 14 days) and daily totals
// (kept for months) from Postgres instead.

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** Late spans: the hours just before the last read are read again. */
const LATE_MS = 2 * HOUR_MS;
/** The list refreshes SLOs older than this, a few at a time. */
export const LIST_STALE_MS = 5 * 60_000;
export const DETAIL_STALE_MS = 60_000;
export const MAX_REFRESH_PER_LIST = 10;
const MAX_UPTIME_CHECKS = 20_000;
const MAX_FIRED = 20;

type SloRow = NonNullable<Awaited<ReturnType<typeof prisma.serviceLevelObjective.findFirst>>>;
export type SloDeps = { read?: SloReader; now?: Date };

const inScope = (scope: Pick<AlertScope, "organisationId" | "projectId" | "databaseConfigId">) => ({
	organisationId: scope.organisationId,
	projectId: scope.projectId,
	databaseConfigId: scope.databaseConfigId,
});

const floorHour = (ms: number) => Math.floor(ms / HOUR_MS) * HOUR_MS;
const floorDay = (ms: number) => Math.floor(ms / DAY_MS) * DAY_MS;
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 300);

function inputOf(row: SloRow): SloInput {
	return {
		name: row.name,
		description: row.description,
		service: row.service,
		indicator: isSloIndicator(row.indicator) ? row.indicator : "availability",
		latencyThresholdMs: row.latencyThresholdMs,
		uptimeMonitorId: row.uptimeMonitorId,
		target: row.target,
		windowDays: isSloWindowDays(row.windowDays) ? row.windowDays : DEFAULT_WINDOW_DAYS,
	};
}

export function toSloView(row: SloRow): SloView {
	return {
		id: row.id,
		...inputOf(row),
		snapshot: (row.snapshot as SloSnapshot | null) ?? null,
		lastError: row.lastError,
		refreshedAt: iso(row.refreshedAt),
		createdAt: row.createdAt.toISOString(),
	};
}

/** The snapshot of an SLO from its counts. Pure. */
export function buildSnapshot(input: Pick<SloInput, "target" | "windowDays">, windowCounts: Counts, counts: Map<number, Counts>, complete: boolean, now: Date): SloSnapshot {
	const tiers = evaluateTiers(counts, input.target, input.windowDays);
	const remaining = budgetRemaining(windowCounts, input.target);
	return {
		status: sloStatus(remaining, tiers),
		sli: windowCounts.total > 0 ? Math.min(windowCounts.good, windowCounts.total) / windowCounts.total : null,
		budgetRemaining: remaining,
		burnRate: tiers[0]?.longBurn ?? null,
		good: windowCounts.good,
		total: windowCounts.total,
		tiers,
		complete,
		at: now.toISOString(),
	};
}

/**
 * Buckets of the window as points: each bucket's SLI, and the budget left by
 * its end — the budget burn-down, against the whole window's events. Pure.
 */
export function buildPoints(buckets: { at: number; good: number; total: number }[], target: number, windowTotal: number): SloPoint[] {
	const budget = errorBudget(target);
	let bad = 0;
	return buckets.map((b) => {
		bad += Math.max(0, b.total - Math.min(b.good, b.total));
		return {
			at: new Date(b.at).toISOString(),
			sli: b.total > 0 ? Math.min(b.good, b.total) / b.total : null,
			budgetRemaining: windowTotal > 0 && budget > 0 ? 1 - bad / (budget * windowTotal) : null,
			good: b.good,
			total: b.total,
		};
	});
}

function specOf(row: SloRow): SliSpec {
	return { service: row.service, indicator: row.indicator === "latency" ? "latency" : "availability", latencyThresholdMs: row.latencyThresholdMs };
}

/** Reads one range of hours into slo_hours, replacing what was there. */
async function fillHours(row: SloRow, read: SloReader, fromMs: number, toMs: number): Promise<void> {
	if (toMs <= fromMs) return;
	const rows = await read(buildHoursQuery("__TRACES__", specOf(row), fromMs, toMs));
	const data = rows
		.map((r) => ({ sloId: row.id, hour: new Date(num(r.hour)), good: num(r.good), total: num(r.total) }))
		.filter((h) => h.total > 0 && h.hour.getTime() >= fromMs && h.hour.getTime() < toMs);
	await prisma.$transaction([
		prisma.sloHour.deleteMany({ where: { sloId: row.id, hour: { gte: new Date(fromMs), lt: new Date(toMs) } } }),
		prisma.sloHour.createMany({ data }),
	]);
}

type Computed = { snapshot: SloSnapshot; filledFrom: Date | null; filledThrough: Date | null; buckets: { at: number; good: number; total: number }[] };

/** A request SLO: hours from slo_hours (filled as needed), recent windows read live. */
async function computeTraceSlo(row: SloRow, read: SloReader, now: Date): Promise<Computed> {
	const nowMs = now.getTime();
	const input = inputOf(row);
	const windowStart = floorHour(nowMs - input.windowDays * DAY_MS);
	const current = floorHour(nowMs);

	let from = row.filledFrom?.getTime() ?? null;
	let through = row.filledThrough?.getTime() ?? null;
	// Never read, or not read for longer than one fill covers: start again from the newest week.
	if (from === null || through === null || current - through > FILL_MAX_MS - LATE_MS) {
		from = Math.max(windowStart, current - FILL_MAX_MS);
		through = current;
		await fillHours(row, read, from, through);
	} else {
		const since = Math.max(from, through - LATE_MS);
		await fillHours(row, read, since, current);
		through = current;
		if (from > windowStart) {
			const back = Math.max(windowStart, from - FILL_MAX_MS);
			await fillHours(row, read, back, from);
			from = back;
		}
	}
	await prisma.sloHour.deleteMany({ where: { sloId: row.id, hour: { lt: new Date(windowStart - DAY_MS) } } });

	const minutes = windowsToRead(input.windowDays);
	const recent = minutes.filter((m) => m * 60_000 <= RECENT_MAX_MS);
	const partialMs = Math.max(1, nowMs - current);
	const live = await read(buildWindowsQuery("__TRACES__", specOf(row), nowMs, [...recent.map((m) => m * 60_000), partialMs]));
	const r = live[0] || {};
	const counts = new Map<number, Counts>();
	recent.forEach((m, i) => counts.set(m, { good: num(r[`g${i}`]), total: num(r[`t${i}`]) }));
	const partial = { good: num(r[`g${recent.length}`]), total: num(r[`t${recent.length}`]) };

	const hours = await prisma.sloHour.findMany({
		where: { sloId: row.id, hour: { gte: new Date(windowStart), lt: new Date(current) } },
		select: { hour: true, good: true, total: true },
		orderBy: { hour: "asc" },
	});
	const sumSince = (startMs: number) => addCounts(...hours.filter((h) => h.hour.getTime() >= startMs).map((h) => ({ good: h.good, total: h.total })), partial);
	for (const m of minutes) if (!counts.has(m)) counts.set(m, sumSince(floorHour(nowMs - m * 60_000)));
	const windowCounts = sumSince(windowStart);

	// Points: 6-hour buckets for a 7-day window, days otherwise.
	const step = input.windowDays <= 7 ? 6 * HOUR_MS : DAY_MS;
	const buckets = new Map<number, { at: number; good: number; total: number }>();
	for (let at = windowStart; at <= current; at += step) buckets.set(at, { at, good: 0, total: 0 });
	const bucketOf = (ms: number) => windowStart + Math.floor((ms - windowStart) / step) * step;
	for (const h of hours) {
		const b = buckets.get(bucketOf(h.hour.getTime()));
		if (b) {
			b.good += h.good;
			b.total += h.total;
		}
	}
	const last = buckets.get(bucketOf(current));
	if (last) {
		last.good += partial.good;
		last.total += partial.total;
	}

	return {
		snapshot: buildSnapshot(input, windowCounts, counts, from <= windowStart, now),
		filledFrom: new Date(from),
		filledThrough: new Date(through),
		buckets: Array.from(buckets.values()),
	};
}

/** An uptime SLO: the monitor's checks for the burn-rate windows, its daily totals for the window. */
async function computeUptimeSlo(row: SloRow, now: Date): Promise<Computed> {
	const m = getMessage();
	const nowMs = now.getTime();
	const input = inputOf(row);
	const monitor = row.uptimeMonitorId
		? await prisma.uptimeMonitor.findFirst({ where: { id: row.uptimeMonitorId, organisationId: row.organisationId, projectId: row.projectId }, select: { id: true } })
		: null;
	if (!monitor) throw new AlertError(m.SLO_MONITOR_GONE, 409);
	const minutes = windowsToRead(input.windowDays);
	const longest = Math.max(...minutes) * 60_000;
	const checks = await prisma.uptimeCheck.findMany({
		where: { monitorId: monitor.id, checkedAt: { gte: new Date(nowMs - longest), lte: now } },
		select: { checkedAt: true, ok: true },
		take: MAX_UPTIME_CHECKS,
		orderBy: { checkedAt: "desc" },
	});
	const counts = new Map<number, Counts>();
	for (const mins of minutes) {
		const since = nowMs - mins * 60_000;
		const inWindow = checks.filter((c) => c.checkedAt.getTime() >= since);
		counts.set(mins, { good: inWindow.filter((c) => c.ok).length, total: inWindow.length });
	}
	const windowStartDay = floorDay(nowMs - input.windowDays * DAY_MS);
	const days = await prisma.uptimeDay.findMany({
		where: { monitorId: monitor.id, day: { gte: new Date(windowStartDay) } },
		select: { day: true, checks: true, failures: true },
		orderBy: { day: "asc" },
	});
	const buckets = days.map((d) => ({ at: d.day.getTime(), good: Math.max(0, d.checks - d.failures), total: d.checks }));
	const windowCounts = addCounts(...buckets);
	return { snapshot: buildSnapshot(input, windowCounts, counts, true, now), filledFrom: null, filledThrough: null, buckets };
}

/**
 * Reads an SLO and keeps its snapshot. A failure is recorded on the row and
 * rethrown; the last good snapshot stays.
 */
export async function refreshSlo(row: SloRow, deps: SloDeps = {}): Promise<{ row: SloRow; computed: Computed }> {
	const now = deps.now ?? new Date();
	try {
		const computed = row.indicator === "uptime" ? await computeUptimeSlo(row, now) : await computeTraceSlo(row, deps.read ?? traceReader(row.databaseConfigId), now);
		const updated = await prisma.serviceLevelObjective.update({
			where: { id: row.id },
			data: {
				snapshot: computed.snapshot as object,
				refreshedAt: now,
				lastError: null,
				...(row.indicator === "uptime" ? {} : { filledFrom: computed.filledFrom, filledThrough: computed.filledThrough }),
			},
		});
		return { row: updated, computed };
	} catch (err) {
		await prisma.serviceLevelObjective.update({ where: { id: row.id }, data: { lastError: errorText(err) } }).catch(() => undefined);
		throw err;
	}
}

const stale = (row: SloRow, now: Date, ms: number) => !row.refreshedAt || now.getTime() - row.refreshedAt.getTime() >= ms;

/** The environment's SLOs (optionally one app's), the stalest few read again first. */
export async function listSlos(scope: AlertScope, query: { service?: string | null } = {}, deps: SloDeps = {}): Promise<SloListView> {
	const now = deps.now ?? new Date();
	const service = typeof query.service === "string" && query.service.trim() ? query.service.trim().slice(0, 256) : null;
	const rows = await prisma.serviceLevelObjective.findMany({
		where: { ...inScope(scope), ...(service ? { service } : {}) },
		orderBy: [{ createdAt: "asc" }],
		take: MAX_SLOS_PER_CONFIG,
	});
	const due = rows
		.filter((r) => stale(r, now, LIST_STALE_MS))
		.sort((a, b) => (a.refreshedAt?.getTime() ?? 0) - (b.refreshedAt?.getTime() ?? 0))
		.slice(0, MAX_REFRESH_PER_LIST);
	const fresh = new Map<string, SloRow>();
	for (const row of due) {
		try {
			fresh.set(row.id, (await refreshSlo(row, { ...deps, now })).row);
		} catch (err) {
			fresh.set(row.id, { ...row, lastError: errorText(err) });
		}
	}
	return { items: rows.map((r) => toSloView(fresh.get(r.id) ?? r)), canManage: scope.canManage };
}

function requireSloId(raw: unknown): string {
	if (!isSloId(raw)) throw new AlertError(getMessage().SLO_NOT_FOUND, 404);
	return raw;
}

async function findInScope(scope: AlertScope, rawId: unknown): Promise<SloRow> {
	const id = requireSloId(rawId);
	const row = await prisma.serviceLevelObjective.findFirst({ where: { id, ...inScope(scope) } });
	if (!row) throw new AlertError(getMessage().SLO_NOT_FOUND, 404);
	return row;
}

async function checkMonitor(scope: AlertScope, input: SloInput) {
	if (input.indicator !== "uptime") return;
	const monitor = await prisma.uptimeMonitor.findFirst({ where: { id: input.uptimeMonitorId ?? "", organisationId: scope.organisationId, projectId: scope.projectId }, select: { id: true } });
	if (!monitor) throw new AlertError(getMessage().SLO_INVALID_MONITOR, 400);
}

export async function createSlo(scope: AlertScope, body: unknown): Promise<SloView> {
	const m = getMessage();
	const [err, input] = parseSloInput(body);
	if (err || !input) throw new AlertError(err || m.SLO_INVALID_BODY, 400);
	await checkMonitor(scope, input);
	const count = await prisma.serviceLevelObjective.count({ where: inScope(scope) });
	if (count >= MAX_SLOS_PER_CONFIG) throw new AlertError(m.SLO_LIMIT_REACHED(MAX_SLOS_PER_CONFIG), 400);
	const row = await prisma.serviceLevelObjective.create({ data: { ...inScope(scope), ...input, createdByUserId: scope.userId } });
	return toSloView(row);
}

/** What changes which events count: changing it forgets the hours read so far. */
const sliChanged = (a: SloInput, b: SloInput) =>
	a.service !== b.service || a.indicator !== b.indicator || a.latencyThresholdMs !== b.latencyThresholdMs || a.uptimeMonitorId !== b.uptimeMonitorId;

export async function updateSlo(scope: AlertScope, rawId: unknown, body: unknown): Promise<SloView> {
	const m = getMessage();
	const existing = await findInScope(scope, rawId);
	const current = inputOf(existing);
	const [err, input] = parseSloInput(body, current);
	if (err || !input) throw new AlertError(err || m.SLO_INVALID_BODY, 400);
	await checkMonitor(scope, input);
	const reset = sliChanged(current, input);
	if (reset) await prisma.sloHour.deleteMany({ where: { sloId: existing.id } });
	const row = await prisma.serviceLevelObjective.update({
		where: { id: existing.id },
		data: { ...input, ...(reset || input.target !== current.target || input.windowDays !== current.windowDays ? { snapshot: Prisma.DbNull, refreshedAt: null } : {}), ...(reset ? { filledFrom: null, filledThrough: null } : {}) },
	});
	return toSloView(row);
}

/** The burn-rate rules that read an SLO. */
async function rulesFor(scope: AlertScope, id: string) {
	return prisma.alertRule.findMany({
		where: { organisationId: scope.organisationId, projectId: scope.projectId, type: "slo_burn_rate", params: { path: ["sloId"], equals: id } },
		select: { id: true, name: true, enabled: true, params: true },
		orderBy: { createdAt: "asc" },
	});
}

/** Removes an SLO, and the burn-rate rules that read it (their open alerts resolve). */
export async function deleteSlo(scope: AlertScope, rawId: unknown): Promise<void> {
	const row = await findInScope(scope, rawId);
	const rules = await rulesFor(scope, row.id);
	if (rules.length) {
		const { deleteRule } = await import("@/lib/alerts/service");
		for (const rule of rules) await deleteRule(scope, rule.id);
	}
	await prisma.serviceLevelObjective.deleteMany({ where: { id: row.id, ...inScope(scope) } });
}

/** SHIELD: configuration as code — the SLO as stored, without reading its telemetry. */
export async function sloDefinition(scope: AlertScope, rawId: unknown): Promise<SloView> {
	return toSloView(await findInScope(scope, rawId));
}

export async function sloDetail(scope: AlertScope, rawId: unknown, deps: SloDeps = {}): Promise<SloDetailView> {
	const now = deps.now ?? new Date();
	let row = await findInScope(scope, rawId);
	let points: SloPoint[] = [];
	try {
		const result = await refreshSlo(row, { ...deps, now });
		row = result.row;
		points = buildPoints(result.computed.buckets, row.target, result.computed.snapshot.total);
	} catch (err) {
		if (err instanceof AlertError && err.status !== 409) throw err;
		row = { ...row, lastError: errorText(err) };
	}
	const rules = await rulesFor(scope, row.id);
	const alerts = rules.length
		? await prisma.alertEvent.findMany({
				where: { organisationId: scope.organisationId, ruleId: { in: rules.map((r) => r.id) } },
				orderBy: { firedAt: "desc" },
				take: MAX_FIRED,
			})
		: [];
	return {
		...toSloView(row),
		points,
		alerts: alerts.map(
			(a): SloFiredAlert => ({ id: a.id, title: a.title, severity: a.severity, status: a.status, firedAt: a.firedAt.toISOString(), resolvedAt: iso(a.resolvedAt), ruleId: a.ruleId })
		),
		rules: rules.map((r) => ({ id: r.id, name: r.name, enabled: r.enabled, alertOn: (((r.params || {}) as { alertOn?: AlertTier[] }).alertOn || []) as AlertTier[] })),
		canManage: scope.canManage,
	};
}

/** Reads the SLO a burn-rate rule names, in the rule's own project and environment. */
export async function sloForRule(rule: { organisationId: string; projectId?: string | null; databaseConfigId: string | null }, id: string): Promise<SloRow | null> {
	if (!rule.projectId || !rule.databaseConfigId || !isSloId(id)) return null;
	return prisma.serviceLevelObjective.findFirst({ where: { id, organisationId: rule.organisationId, projectId: rule.projectId, databaseConfigId: rule.databaseConfigId } });
}

/**
 * A target to suggest for a new SLO from how the app has done. Requests: the
 * hourly rollups over 28 days when they are on (every span of the app, so an
 * estimate), else the last day of requests read exactly. Uptime: the
 * monitor's last 28 days.
 */
export async function suggestSlo(scope: AlertScope, params: URLSearchParams, deps: SloDeps = {}): Promise<SloSuggestion> {
	const m = getMessage();
	const now = deps.now ?? new Date();
	const indicator = params.get("indicator") || "availability";
	if (!isSloIndicator(indicator)) throw new AlertError(m.SLO_INVALID_INDICATOR, 400);
	const none: SloSuggestion = { observed: null, suggestedTarget: null, total: 0, basis: "none", days: 0 };

	if (indicator === "uptime") {
		const monitorId = params.get("uptimeMonitorId");
		if (!isSloId(monitorId)) throw new AlertError(m.SLO_INVALID_MONITOR, 400);
		const monitor = await prisma.uptimeMonitor.findFirst({ where: { id: monitorId, organisationId: scope.organisationId, projectId: scope.projectId }, select: { id: true } });
		if (!monitor) throw new AlertError(m.SLO_INVALID_MONITOR, 400);
		const days = await prisma.uptimeDay.findMany({ where: { monitorId, day: { gte: new Date(floorDay(now.getTime() - 28 * DAY_MS)) } }, select: { checks: true, failures: true } });
		const total = days.reduce((s, d) => s + d.checks, 0);
		if (!total) return { ...none, basis: "uptime_28d" };
		const observed = (total - days.reduce((s, d) => s + d.failures, 0)) / total;
		return { observed, suggestedTarget: suggestTarget(observed), total, basis: "uptime_28d", days: days.length };
	}

	const service = (params.get("service") || "").trim();
	const [err, parsed] = parseSloInput({
		name: "suggestion",
		service,
		indicator,
		target: 99,
		windowDays: DEFAULT_WINDOW_DAYS,
		latencyThresholdMs: params.get("latencyThresholdMs"),
	});
	if (err || !parsed) throw new AlertError(err || m.SLO_INVALID_BODY, 400);
	const read = deps.read ?? traceReader(scope.databaseConfigId);

	const { rollupReadsEnabled } = await import("@/lib/platform/telemetry/trace-rollups/reads");
	if (rollupReadsEnabled()) {
		try {
			const r = (await read(buildSuggestRollupQuery("__ROLLUP__", parsed.service, now.getTime())))[0];
			const total = num(r?.total);
			if (r && total > 0) {
				const q = Array.isArray(r.q) ? (r.q as unknown[]).map((v) => num(v) / 1_000_000) : [];
				const observed = parsed.indicator === "latency" ? shareUnderThreshold(SUGGEST_LEVELS, q, parsed.latencyThresholdMs ?? 0) : 1 - num(r.errors) / total;
				return { observed, suggestedTarget: suggestTarget(observed), total, basis: "rollup_28d", days: num(r.days) };
			}
		} catch {
			// The rollups are not there or not filled: read the last day instead.
		}
	}
	const spec: SliSpec = { service: parsed.service, indicator: parsed.indicator === "latency" ? "latency" : "availability", latencyThresholdMs: parsed.latencyThresholdMs };
	const r = (await read(buildWindowsQuery("__TRACES__", spec, now.getTime(), [SUGGEST_RAW_MS], SUGGEST_RAW_MS)))[0] || {};
	const total = num(r.t0);
	if (!total) return { ...none, basis: "requests_24h" };
	const observed = num(r.g0) / total;
	return { observed, suggestedTarget: suggestTarget(observed), total, basis: "requests_24h", days: 1 };
}

/** Adds the two usual burn-rate rules for an SLO: page (critical) and ticket (warning). */
export async function createBurnRateRules(scope: AlertScope, rawId: unknown, body: unknown) {
	const m = getMessage();
	const row = await findInScope(scope, rawId);
	const raw = (body && typeof body === "object" && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
	const channelIds = raw.channelIds === undefined ? [] : raw.channelIds;
	const { createRule } = await import("@/lib/alerts/service");
	const page = await createRule(scope, { name: m.SLO_RULE_NAME_PAGE(row.name), type: "slo_burn_rate", severity: "critical", params: { sloId: row.id, alertOn: ["page"] }, channelIds });
	const ticket = await createRule(scope, { name: m.SLO_RULE_NAME_TICKET(row.name), type: "slo_burn_rate", severity: "warning", params: { sloId: row.id, alertOn: ["ticket"] }, channelIds });
	return { rules: [page, ticket] };
}

/** SHIELD: SLOs as code — one SLO from an OpenSLO document. */
export async function importOpenSlo(scope: AlertScope, text: unknown): Promise<SloView> {
	const { fromOpenSlo } = await import("@/lib/slo/openslo");
	const [err, input] = fromOpenSlo(text);
	if (err || !input) throw new AlertError(err || getMessage().SLO_INVALID_BODY, 400);
	return createSlo(scope, input);
}

/** SHIELD: SLOs as code — an SLO as an OpenSLO document. */
export async function exportOpenSlo(scope: AlertScope, rawId: unknown): Promise<{ name: string; yaml: string }> {
	const row = await findInScope(scope, rawId);
	const { openSloName, toOpenSlo } = await import("@/lib/slo/openslo");
	return { name: openSloName(row.name, "slo"), yaml: toOpenSlo({ id: row.id, ...inputOf(row) }) };
}

export type { SloRow };
