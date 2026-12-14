import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { AlertError, type AlertScope } from "@/lib/alerts/scope";
import { isAlertSeverity } from "@/lib/alerts/kinds";
import { parseMonitorInput, stepProblem, type MonitorInput } from "@/lib/uptime/monitor";
// SHIELD: multi-step synthetics — steps, and secrets kept encrypted (never returned).
import { Prisma } from "@prisma/client";
import { applySecretsPatch, parseSecretsPatch, type StepResult, type SyntheticStep } from "@/lib/uptime/steps";
import { decryptMonitorSecrets, encryptMonitorSecrets } from "@/lib/uptime/secrets";
import { UPTIME_LIMITS, UPTIME_RANGES, type UptimeDetailView, type UptimeListView, type UptimeMonitorView, type UptimePoint, type UptimeRange } from "@/lib/uptime/shared";

// SHIELD: uptime monitoring — what the routes read and change. Monitors
// belong to the caller's project; the plan's monitor count is per
// organisation (billing is organisation-scoped). Every read and write names
// the caller's organisation and project, so an id from elsewhere is a 404.

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

type MonitorRow = NonNullable<Awaited<ReturnType<typeof prisma.uptimeMonitor.findFirst>>>;

const inProject = (scope: Pick<AlertScope, "organisationId" | "projectId">) => ({ organisationId: scope.organisationId, projectId: scope.projectId });

export type MonitorStatusCounts = { up: number; down: number; unknown: number };

/** SHIELD: Command — the enabled monitors of one project by status, per app ("" for none). */
export async function monitorStatusByService(scope: Pick<AlertScope, "organisationId" | "projectId">): Promise<Map<string, MonitorStatusCounts>> {
	const grouped = await prisma.uptimeMonitor.groupBy({ by: ["service", "status"], where: { ...inProject(scope), enabled: true }, _count: { _all: true } });
	const out = new Map<string, MonitorStatusCounts>();
	for (const g of grouped) {
		const counts = out.get(g.service) || { up: 0, down: 0, unknown: 0 };
		const status = g.status === "up" || g.status === "down" ? g.status : "unknown";
		counts[status] += g._count._all;
		out.set(g.service, counts);
	}
	return out;
}

/** How many monitors the organisation's plan allows: the plan's, else the deployment's cap. */
export async function monitorLimit(organisationId: string, env: Record<string, string | undefined> = process.env): Promise<number | null> {
	const cap = Number(env.UPTIME_MAX_MONITORS);
	const deploymentCap = Number.isInteger(cap) && cap >= 0 ? cap : UPTIME_LIMITS.defaultMaxMonitors;
	try {
		const { fairUseLimits } = await import("@/lib/base316/fair-use");
		const limits = await fairUseLimits(organisationId);
		const planned = limits?.uptimeMonitors;
		if (typeof planned === "number") return Math.min(planned, deploymentCap);
	} catch {
		// No plan known: the deployment's cap applies.
	}
	return deploymentCap;
}

function toView(row: MonitorRow, uptime: { day?: number | null; month?: number | null } = {}): UptimeMonitorView {
	return {
		id: row.id,
		name: row.name,
		service: row.service,
		url: row.url,
		method: row.method === "HEAD" ? "HEAD" : "GET",
		expectedStatus: row.expectedStatus,
		keyword: row.keyword,
		intervalMinutes: row.intervalMinutes,
		timeoutSeconds: row.timeoutSeconds,
		failAfter: row.failAfter,
		severity: isAlertSeverity(row.severity) ? row.severity : "critical",
		checkTls: row.checkTls,
		tlsWarnDays: row.tlsWarnDays,
		enabled: row.enabled,
		status: row.status === "up" || row.status === "down" ? row.status : "unknown",
		downSince: iso(row.downSince),
		lastCheckedAt: iso(row.lastCheckedAt),
		lastStatusCode: row.lastStatusCode,
		lastResponseMs: row.lastResponseMs,
		lastError: row.lastError,
		tlsExpiresAt: iso(row.tlsExpiresAt),
		uptime24h: uptime.day ?? null,
		uptime30d: uptime.month ?? null,
		createdAt: row.createdAt.toISOString(),
		kind: row.kind === "multistep" ? "multistep" : "http",
		steps: row.kind === "multistep" && Array.isArray(row.steps) ? (row.steps as unknown as SyntheticStep[]) : null,
		// The names only: a secret's value never leaves the server.
		secretNames: Object.keys(decryptMonitorSecrets(row.secretsEncrypted)).sort(),
	};
}

const share = (checks: number, failures: number) => (checks > 0 ? Math.max(0, checks - failures) / checks : null);

/** Uptime over the last day (from checks) and 30 days (from daily totals), per monitor. */
async function uptimeOf(organisationId: string, ids: string[], now: Date): Promise<Map<string, { day: number | null; month: number | null }>> {
	const out = new Map<string, { day: number | null; month: number | null }>();
	if (!ids.length) return out;
	const [checks, days] = await Promise.all([
		prisma.uptimeCheck.groupBy({ by: ["monitorId", "ok"], where: { organisationId, monitorId: { in: ids }, checkedAt: { gte: new Date(now.getTime() - DAY_MS) } }, _count: { _all: true } }),
		prisma.uptimeDay.groupBy({ by: ["monitorId"], where: { organisationId, monitorId: { in: ids }, day: { gte: new Date(now.getTime() - 30 * DAY_MS) } }, _sum: { checks: true, failures: true } }),
	]);
	const dayTotals = new Map<string, { checks: number; failures: number }>();
	for (const row of checks) {
		const t = dayTotals.get(row.monitorId) || { checks: 0, failures: 0 };
		t.checks += row._count._all;
		if (!row.ok) t.failures += row._count._all;
		dayTotals.set(row.monitorId, t);
	}
	for (const id of ids) {
		const d = dayTotals.get(id);
		const m = days.find((r) => r.monitorId === id);
		out.set(id, { day: d ? share(d.checks, d.failures) : null, month: m ? share(m._sum.checks ?? 0, m._sum.failures ?? 0) : null });
	}
	return out;
}

export async function listMonitors(scope: AlertScope, now = new Date()): Promise<UptimeListView> {
	const [rows, used, limit] = await Promise.all([
		prisma.uptimeMonitor.findMany({ where: inProject(scope), orderBy: { createdAt: "asc" }, take: UPTIME_LIMITS.defaultMaxMonitors }),
		prisma.uptimeMonitor.count({ where: { organisationId: scope.organisationId } }),
		monitorLimit(scope.organisationId),
	]);
	const uptime = await uptimeOf(scope.organisationId, rows.map((r) => r.id), now);
	return { items: rows.map((r) => toView(r, uptime.get(r.id))), used, limit, canManage: scope.canManage };
}

async function findMonitor(scope: AlertScope, id: unknown): Promise<MonitorRow> {
	if (typeof id !== "string" || !ID.test(id)) throw new AlertError(getMessage().UPTIME_NOT_FOUND, 404);
	const row = await prisma.uptimeMonitor.findFirst({ where: { id, ...inProject(scope) } });
	if (!row) throw new AlertError(getMessage().UPTIME_NOT_FOUND, 404);
	return row;
}

/** SHIELD: multi-step synthetics — the secrets after the body's `secrets` patch (name: value, or null to remove). */
function secretsAfter(body: unknown, current: Record<string, string>): Record<string, string> {
	try {
		const patch = parseSecretsPatch(body && typeof body === "object" ? (body as Record<string, unknown>).secrets : undefined);
		return applySecretsPatch(current, patch);
	} catch (err) {
		throw new AlertError(stepProblem(err) || getMessage().ALERT_INVALID_BODY, 400);
	}
}

/** The row's columns for a monitor's input and secrets. */
function columns(input: MonitorInput, secrets: Record<string, string>) {
	const { steps, ...rest } = input;
	return {
		...rest,
		steps: steps ? (steps as unknown as Prisma.InputJsonArray) : Prisma.DbNull,
		secretsEncrypted: input.kind === "multistep" && Object.keys(secrets).length ? encryptMonitorSecrets(secrets) : null,
	};
}

export async function createMonitor(scope: AlertScope, body: unknown, now = new Date()): Promise<UptimeMonitorView> {
	const m = getMessage();
	const secrets = secretsAfter(body, {});
	const [err, input] = parseMonitorInput(body, undefined, new Set(Object.keys(secrets)));
	if (err || !input) throw new AlertError(err || m.ALERT_INVALID_BODY, 400);
	const [limit, used] = await Promise.all([monitorLimit(scope.organisationId), prisma.uptimeMonitor.count({ where: { organisationId: scope.organisationId } })]);
	if (limit !== null && used >= limit) throw new AlertError(m.UPTIME_LIMIT_REACHED(limit), 402);
	const row = await prisma.uptimeMonitor.create({ data: { ...columns(input, secrets), ...inProject(scope), nextCheckAt: now, createdByUserId: scope.userId } });
	return toView(row);
}

const inputOf = (row: MonitorRow): MonitorInput => ({
	name: row.name,
	service: row.service,
	url: row.url,
	method: row.method === "HEAD" ? "HEAD" : "GET",
	expectedStatus: row.expectedStatus,
	keyword: row.keyword,
	intervalMinutes: row.intervalMinutes,
	timeoutSeconds: row.timeoutSeconds,
	failAfter: row.failAfter,
	severity: isAlertSeverity(row.severity) ? row.severity : "critical",
	checkTls: row.checkTls,
	tlsWarnDays: row.tlsWarnDays,
	enabled: row.enabled,
	kind: row.kind === "multistep" ? "multistep" : "http",
	steps: row.kind === "multistep" && Array.isArray(row.steps) ? (row.steps as unknown as SyntheticStep[]) : null,
});

export async function updateMonitor(scope: AlertScope, id: unknown, body: unknown, now = new Date()): Promise<UptimeMonitorView> {
	const row = await findMonitor(scope, id);
	const secrets = secretsAfter(body, decryptMonitorSecrets(row.secretsEncrypted));
	const [err, input] = parseMonitorInput(body, inputOf(row), new Set(Object.keys(secrets)));
	if (err || !input) throw new AlertError(err || getMessage().ALERT_INVALID_BODY, 400);
	// A new address, new steps or a switch back on is checked at once.
	const changedSteps = JSON.stringify(input.steps) !== JSON.stringify(inputOf(row).steps);
	const recheck = input.url !== row.url || changedSteps || (input.enabled && !row.enabled) ? { nextCheckAt: now, consecutiveFailures: 0 } : {};
	await prisma.uptimeMonitor.updateMany({ where: { id: row.id, ...inProject(scope) }, data: { ...columns(input, secrets), ...recheck } });
	return toView(await findMonitor(scope, row.id));
}

export async function deleteMonitor(scope: AlertScope, id: unknown): Promise<void> {
	const row = await findMonitor(scope, id);
	await prisma.uptimeMonitor.deleteMany({ where: { id: row.id, ...inProject(scope) } });
	// Its open alert is over: nothing will resolve it now.
	const open = await prisma.alertEvent.findUnique({ where: { organisationId_openKey: { organisationId: scope.organisationId, openKey: `uptime:${row.id}` } } });
	if (open) {
		const { resolveAlert } = await import("@/lib/alerts/store");
		await resolveAlert(open.id, new Date());
	}
}

export function parseRange(value: unknown): UptimeRange {
	return (UPTIME_RANGES as readonly unknown[]).includes(value) ? (value as UptimeRange) : "24h";
}

/** Points for the chart: checks bucketed (24 h by 15 minutes, 7 d by hour), or the days (30 d). */
export async function monitorDetail(scope: AlertScope, id: unknown, rawRange: unknown, now = new Date()): Promise<UptimeDetailView> {
	const row = await findMonitor(scope, id);
	const range = parseRange(rawRange);
	const uptime = (await uptimeOf(scope.organisationId, [row.id], now)).get(row.id);
	const recentRows = await prisma.uptimeCheck.findMany({
		where: { monitorId: row.id, organisationId: scope.organisationId },
		orderBy: { checkedAt: "desc" },
		take: 20,
		select: { checkedAt: true, ok: true, statusCode: true, responseMs: true, error: true, steps: true },
	});
	const m = getMessage();
	const recent = recentRows.map((r) => ({
		at: r.checkedAt.toISOString(),
		ok: r.ok,
		statusCode: r.statusCode,
		responseMs: r.responseMs,
		error: r.error ? m.UPTIME_ERRORS[r.error] || r.error : null,
		// SHIELD: multi-step synthetics — each step's outcome (codes and numbers only).
		...(Array.isArray(r.steps) ? { steps: r.steps as unknown as StepResult[] } : {}),
	}));

	let points: UptimePoint[] = [];
	let checks = 0;
	let failures = 0;
	if (range === "30d") {
		const days = await prisma.uptimeDay.findMany({
			where: { monitorId: row.id, organisationId: scope.organisationId, day: { gte: new Date(now.getTime() - 30 * DAY_MS) } },
			orderBy: { day: "asc" },
		});
		points = days.map((d) => {
			const good = d.checks - d.failures;
			checks += d.checks;
			failures += d.failures;
			return { at: d.day.toISOString(), checks: d.checks, failures: d.failures, avgMs: good > 0 ? Math.round(Number(d.totalMs) / good) : null, maxMs: d.maxMs || null };
		});
	} else {
		const span = range === "7d" ? 7 * DAY_MS : DAY_MS;
		const bucketMs = range === "7d" ? HOUR_MS : 15 * 60_000;
		const since = new Date(now.getTime() - span);
		const rows = await prisma.uptimeCheck.findMany({
			where: { monitorId: row.id, organisationId: scope.organisationId, checkedAt: { gte: since } },
			orderBy: { checkedAt: "asc" },
			take: 20_000,
			select: { checkedAt: true, ok: true, responseMs: true },
		});
		const buckets = new Map<number, { checks: number; failures: number; total: number; good: number; max: number }>();
		for (const r of rows) {
			const key = Math.floor(r.checkedAt.getTime() / bucketMs) * bucketMs;
			const b = buckets.get(key) || { checks: 0, failures: 0, total: 0, good: 0, max: 0 };
			b.checks += 1;
			if (!r.ok) b.failures += 1;
			else if (r.responseMs !== null) {
				b.total += r.responseMs;
				b.good += 1;
				b.max = Math.max(b.max, r.responseMs);
			}
			buckets.set(key, b);
			checks += 1;
			if (!r.ok) failures += 1;
		}
		points = Array.from(buckets.entries())
			.sort((a, b) => a[0] - b[0])
			.map(([at, b]) => ({ at: new Date(at).toISOString(), checks: b.checks, failures: b.failures, avgMs: b.good ? Math.round(b.total / b.good) : null, maxMs: b.good ? b.max : null }));
	}
	return { ...toView(row, uptime), range, uptime: share(checks, failures), points, recent };
}
