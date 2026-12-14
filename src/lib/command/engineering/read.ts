import prisma from "@/lib/prisma";
import type { AlertScope } from "@/lib/alerts/scope";
import { allows } from "@/lib/rbac/permissions";
import { query as tracesQuery } from "@/lib/apm/read";
import { buildServicesQuery } from "@/lib/apm/sql";
import { read as metricsRead } from "@/lib/infrastructure/read";
import { buildCurrentQuery } from "@/lib/infrastructure/sql";
import { connectorReadDataCollector } from "@/lib/platform/common";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { maskText } from "@/lib/platform/retention/sensitive";
import { redactSecretsForStorage } from "@/lib/platform/retention/content-fields";
import { consoleLog } from "@/utils/log";
import { codeCache, logsCache, nowCache } from "@/lib/command/engineering/cache";
import { deploysQuery, recentLogsQuery, slowestEndpointsQuery, trendQuery, LOG_SCAN_CHARS, type Window } from "@/lib/command/engineering/sql";
import {
	ENG_BUCKET_SEC,
	ENG_LIMITS,
	ENG_WINDOW_MS,
	saturationStatus,
	serviceStatus,
	statusRank,
	type EngAiCost,
	type EngCode,
	type EngCodeFinding,
	type EngCodeSummary,
	type EngCost,
	type EngDeploy,
	type EngEndpoint,
	type EngExternalApi,
	type EngExternalCost,
	type EngHealth,
	type EngHost,
	type EngLogItem,
	type EngLogLevel,
	type EngLogs,
	type EngMonitor,
	type EngNowSummary,
	type EngPerformance,
	type EngRepo,
	type EngRisks,
	type EngSection,
	type EngSeriesPoint,
	type EngServiceRow,
	type EngSignal,
	type EngStatus,
	type EngUptimeCounts,
	type EngWindow,
} from "@/lib/command/engineering/shared";

// SHIELD: Engineering command center — the reads behind /command.
//
// Everything is the caller's current project and environment (AlertScope: the
// session's config, checked to belong to the caller's organization; never an
// id from the request). Each section is read only when the caller's role
// allows the page it summarizes, and comes from the module that owns it:
// Services, Infrastructure, External APIs, Problems, Incidents, Alerts, SLOs,
// Issues, Uptime, AI code (repositories and costly code) and the LLM cost
// rollups. Nothing from Security, Finance or Compliance.
//
// Cost to the database per refresh of "now" (cached 15 s per environment):
// five trace reads (services, trend, slowest endpoints, deploys, external
// APIs) and two metric reads (host CPU, memory over the last 15 minutes),
// all bounded by the window (a day at most) and LIMITed; the rest is
// Postgres. "code" (cached 5 minutes): one rollup read for AI cost per app,
// one external API read when the caller sees costs, one AI-code findings
// read; repositories are Postgres. Logs (cached 10 s): one read.
//
// A part that fails or is slow is named in `partial`; the others still show.

export const ENG_ACCESS = {
	observability: "observability.read",
	alerts: "alerts.read",
	logs: "logs.read",
	costs: "costs.read",
	aiCode: "ai_code.read",
} as const;

/** How far back saturation looks: the latest five minutes of it decide. */
const SATURATION_LOOKBACK_MS = 15 * 60_000;
/** Each read gives up after this long, and the part is reported partial. */
const PART_TIMEOUT_MS = 12_000;
/** Costly code: the last 30 days of commits. */
const CODE_DAYS = 30;

export type EngCaller = {
	scope: AlertScope;
	permissions: Iterable<string>;
	/** The header's environment name (repositories are connected per environment). */
	environment: string;
	/** Whether the organization holds the Developer module (repositories, costly code). */
	developer: boolean;
};

type Row = Record<string, unknown>;

const num = (v: unknown): number => {
	const n = typeof v === "number" ? v : Number(v);
	return Number.isFinite(n) ? n : 0;
};
const numOrNull = (v: unknown): number | null => {
	if (v === null || v === undefined || v === "") return null;
	const n = typeof v === "number" ? v : Number(v);
	return Number.isFinite(n) ? n : null;
};
const str = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));

function withTimeout<T>(work: Promise<T>, ms = PART_TIMEOUT_MS): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	return Promise.race([
		work.finally(() => clearTimeout(timer)),
		new Promise<T>((_, reject) => {
			timer = setTimeout(() => reject(new Error("timeout")), ms);
		}),
	]);
}

/** One part: its value, or null and its name in `partial`. */
async function part<T>(name: string, partial: string[], read: () => Promise<T>): Promise<T | null> {
	try {
		return await withTimeout(read());
	} catch (err) {
		consoleLog(`Engineering command center: ${name} unavailable (${err instanceof Error ? err.name : "error"})`);
		partial.push(name);
		return null;
	}
}

const windowOf = (window: EngWindow, now: Date): Window => ({ since: new Date(now.getTime() - ENG_WINDOW_MS[window]), until: now });

/** Which sections the caller's role reaches. */
export function reach(caller: Pick<EngCaller, "permissions" | "developer">) {
	const grants = Array.from(caller.permissions);
	const may = (key: string) => allows(grants, key);
	const observability = may(ENG_ACCESS.observability);
	const alerts = may(ENG_ACCESS.alerts);
	return {
		health: observability,
		performance: observability,
		risks: observability || alerts,
		riskAlerts: alerts,
		riskTelemetry: observability,
		logs: may(ENG_ACCESS.logs),
		code: caller.developer && may(ENG_ACCESS.aiCode),
		costs: may(ENG_ACCESS.costs),
		aiCode: caller.developer && may(ENG_ACCESS.aiCode),
	};
}

export type EngReach = ReturnType<typeof reach>;

const reachKey = (r: EngReach) =>
	Object.entries(r)
		.filter(([, on]) => on)
		.map(([key]) => key)
		.sort()
		.join(",");

// ---------------------------------------------------------------- health

/** Uptime checks of the project, with counts per service. Postgres. */
async function readMonitors(scope: AlertScope): Promise<EngMonitor[]> {
	const rows = await prisma.uptimeMonitor.findMany({
		where: { organisationId: scope.organisationId, projectId: scope.projectId, enabled: true },
		select: { id: true, name: true, service: true, status: true, downSince: true, lastResponseMs: true },
		orderBy: { createdAt: "asc" },
		take: 100,
	});
	const ids = rows.map((r) => r.id);
	const checks = ids.length
		? await prisma.uptimeCheck.groupBy({
				by: ["monitorId", "ok"],
				where: { organisationId: scope.organisationId, monitorId: { in: ids }, checkedAt: { gte: new Date(Date.now() - 86_400_000) } },
				_count: { _all: true },
			})
		: [];
	const totals = new Map<string, { checks: number; failures: number }>();
	for (const c of checks) {
		const t = totals.get(c.monitorId) || { checks: 0, failures: 0 };
		t.checks += c._count._all;
		if (!c.ok) t.failures += c._count._all;
		totals.set(c.monitorId, t);
	}
	return rows.map((r) => {
		const t = totals.get(r.id);
		return {
			id: r.id,
			name: r.name,
			service: r.service || "",
			status: r.status === "up" || r.status === "down" ? r.status : "unknown",
			downSince: r.downSince ? r.downSince.toISOString() : null,
			lastResponseMs: r.lastResponseMs ?? null,
			uptime24h: t && t.checks ? Math.max(0, t.checks - t.failures) / t.checks : null,
		};
	});
}

export function uptimeByService(monitors: EngMonitor[]): Map<string, EngUptimeCounts> {
	const out = new Map<string, EngUptimeCounts>();
	for (const m of monitors) {
		if (!m.service) continue;
		const c = out.get(m.service) || { up: 0, down: 0, unknown: 0 };
		c[m.status] += 1;
		out.set(m.service, c);
	}
	return out;
}

export function servicesFrom(rows: Row[], seconds: number, monitors: EngMonitor[], deploys: EngDeploy[]): EngHealth["services"] {
	const uptime = uptimeByService(monitors);
	const latestDeploy = new Map<string, EngDeploy>();
	for (const d of deploys) if (!latestDeploy.has(d.service) || latestDeploy.get(d.service)!.at < d.at) latestDeploy.set(d.service, d);
	const byService = new Map<string, EngServiceRow>();
	for (const r of rows) {
		const service = str(r.service);
		if (!service) continue;
		const requests = num(r.requests);
		const errors = num(r.errors);
		const latency = Array.isArray(r.latency) ? (r.latency as unknown[]).map(numOrNull) : [];
		const satisfied = num(r.satisfied);
		const tolerating = num(r.tolerating);
		const prior = byService.get(service);
		// The services query splits a service by environment and cluster; the page shows one row per service.
		if (prior) {
			const total = prior.requests + requests;
			prior.errorRate = total ? (prior.errorRate * prior.requests + errors) / total : 0;
			prior.p95 = Math.max(prior.p95 ?? 0, latency[1] ?? 0) || prior.p95;
			prior.requests = total;
			prior.perSecond = total / seconds;
			prior.lastSeen = Math.max(prior.lastSeen ?? 0, numOrNull(r.lastSeen) ?? 0) || prior.lastSeen;
			continue;
		}
		const checks = uptime.get(service) ?? null;
		const deploy = latestDeploy.get(service);
		byService.set(service, {
			service,
			environment: str(r.environment) || "default",
			requests,
			perSecond: requests / seconds,
			errorRate: requests ? errors / requests : 0,
			p95: latency[1] ?? null,
			apdex: requests ? (satisfied + tolerating / 2) / requests : null,
			lastSeen: numOrNull(r.lastSeen),
			status: "ok",
			uptime: checks,
			deploy: deploy ? { version: deploy.version, at: deploy.at } : null,
		});
	}
	// Services that have checks but no requests in the window still show.
	for (const [service, checks] of uptime) {
		if (byService.has(service)) continue;
		byService.set(service, { service, environment: "default", requests: 0, perSecond: 0, errorRate: 0, p95: null, apdex: null, lastSeen: null, status: "unknown", uptime: checks, deploy: null });
	}
	const list = [...byService.values()].map((s) => ({ ...s, status: s.requests || s.uptime ? serviceStatus(s.errorRate, s.uptime) : ("unknown" as EngStatus) }));
	list.sort((a, b) => statusRank(b.status) - statusRank(a.status) || b.requests - a.requests || a.service.localeCompare(b.service));
	return list;
}

export function deploysFrom(rows: Row[]): EngDeploy[] {
	return rows
		.map((r) => {
			const requests = num(r.requests);
			return { service: str(r.service), version: str(r.version).slice(0, 120), at: num(r.firstSeen), requests, errorRate: requests ? num(r.errors) / requests : 0 };
		})
		.filter((d) => d.service && d.version && d.at > 0)
		.slice(0, ENG_LIMITS.deploys);
}

function totalsOf(services: EngServiceRow[], seconds: number, trendP95: number | null): EngHealth["totals"] {
	const requests = services.reduce((n, s) => n + s.requests, 0);
	const errors = services.reduce((n, s) => n + s.errorRate * s.requests, 0);
	return {
		services: services.length,
		requests,
		perSecond: requests / seconds,
		errorRate: requests ? errors / requests : 0,
		p95: trendP95,
		degraded: services.filter((s) => s.status === "warning" || s.status === "critical").length,
	};
}

// ---------------------------------------------------------------- performance

export function seriesFrom(rows: Row[]): EngSeriesPoint[] {
	return rows.map((r) => ({ at: num(r.at), requests: num(r.requests), errors: num(r.errors), p95: numOrNull(r.p95) })).filter((p) => p.at > 0);
}

export function endpointsFrom(rows: Row[]): EngEndpoint[] {
	return rows.slice(0, ENG_LIMITS.endpoints).map((r) => {
		const requests = num(r.requests);
		const latency = Array.isArray(r.latency) ? (r.latency as unknown[]).map(numOrNull) : [];
		return { service: str(r.service), operation: str(r.operation).slice(0, 200), requests, errorRate: requests ? num(r.errors) / requests : 0, p95: latency[0] ?? null, p99: latency[1] ?? null };
	});
}

export function hostsFrom(cpu: Row[], memory: Row[]): EngHost[] {
	const byName = new Map<string, EngHost>();
	const add = (rows: Row[], key: "cpu" | "memory") => {
		for (const r of rows) {
			const name = str(r.entity);
			if (!name) continue;
			const host = byName.get(name) || { name, cpu: null, memory: null, services: [], status: "ok" as EngStatus };
			host[key] = numOrNull(r.value);
			host.services = [...new Set([...host.services, ...(Array.isArray(r.services) ? (r.services as unknown[]).map(str) : [])])].filter(Boolean).slice(0, 5);
			byName.set(name, host);
		}
	};
	add(cpu, "cpu");
	add(memory, "memory");
	const hosts = [...byName.values()].map((h) => ({ ...h, status: saturationStatus(h.cpu, h.memory) }));
	const top = (h: EngHost) => Math.max(h.cpu ?? 0, h.memory ?? 0);
	hosts.sort((a, b) => top(b) - top(a) || a.name.localeCompare(b.name));
	return hosts.slice(0, ENG_LIMITS.hosts);
}

async function readExternal(scope: AlertScope, window: EngWindow, canSeeCosts: boolean, now: Date) {
	const { readExternalApis } = await import("@/lib/external-apis/read");
	return readExternalApis(
		{ databaseConfigId: scope.databaseConfigId, projectId: scope.projectId, canSeeCosts, canManagePrices: false },
		{ range: window, service: null, errorsOnly: false },
		now
	);
}

// ---------------------------------------------------------------- risks

const SEVERITY_RANK = { critical: 2, warning: 1, info: 0 } as const;
const asSeverity = (v: unknown): EngSignal["severity"] => (v === "critical" || v === "warning" ? v : "info");

async function readRiskRecords(scope: AlertScope, r: EngReach, partial: string[]) {
	const [problems, incidents, alerts, slos, issues] = await Promise.all([
		r.riskAlerts || r.riskTelemetry
			? part("problems", partial, async () => (await import("@/lib/problems/store")).listProblems(scope, "open"))
			: Promise.resolve(null),
		r.riskAlerts ? part("incidents", partial, async () => (await import("@/lib/incidents/store")).listIncidents(scope, "open")) : Promise.resolve(null),
		r.riskAlerts ? part("alerts", partial, async () => (await import("@/lib/alerts/service")).alertsOverview(scope.organisationId, scope.projectId)) : Promise.resolve(null),
		r.riskTelemetry
			? part("slos", partial, async () => {
					// The stored readings only: the SLO page refreshes them, this never reads ClickHouse for them.
					const { toSloView } = await import("@/lib/slo/store");
					const rows = await prisma.serviceLevelObjective.findMany({
						where: { organisationId: scope.organisationId, projectId: scope.projectId, databaseConfigId: scope.databaseConfigId },
						take: 100,
					});
					return rows.map(toSloView);
				})
			: Promise.resolve(null),
		r.riskTelemetry ? part("issues", partial, async () => (await import("@/lib/issues/store")).listIssues(scope, { status: "open", sort: "last_seen" })) : Promise.resolve(null),
	]);
	return { problems, incidents, alerts, slos, issues };
}

type RiskRecords = Awaited<ReturnType<typeof readRiskRecords>>;

/** Issues first seen or regressed this recently count as an error spike. */
const NEW_ISSUE_MS = 24 * 3_600_000;

export function signalsFrom(records: RiskRecords, monitors: EngMonitor[] | null, hosts: EngHost[] | null, canManage: boolean, now: Date): EngRisks {
	const signals: EngSignal[] = [];
	for (const p of records.problems?.items ?? []) {
		signals.push({
			id: p.id,
			kind: "problem",
			severity: asSeverity(p.severity),
			title: p.title,
			service: p.rootLabel || "",
			at: p.lastSignalAt,
			detail: String(p.signalCount),
			acknowledged: Boolean(p.acknowledgedAt),
			href: `/telemetry/problems/${encodeURIComponent(p.id)}`,
			actions: canManage && !p.acknowledgedAt ? ["acknowledge"] : [],
		});
	}
	for (const i of records.incidents?.items ?? []) {
		signals.push({
			id: i.id,
			kind: "incident",
			severity: asSeverity(i.severity),
			title: i.title,
			service: i.service,
			at: i.lastAlertAt,
			detail: String(i.alertCount),
			acknowledged: i.status === "acknowledged",
			href: `/alerts/incidents?${new URLSearchParams({ incident: i.id }).toString()}`,
			actions: canManage && i.status === "triggered" ? ["acknowledge"] : [],
		});
	}
	for (const a of records.alerts?.latest ?? []) {
		if (a.status !== "firing") continue;
		signals.push({ id: a.id, kind: "alert", severity: asSeverity(a.severity), title: a.title, service: "", at: a.firedAt, detail: "", acknowledged: false, href: "/alerts", actions: [] });
	}
	for (const s of records.slos ?? []) {
		const snapshot = s.snapshot;
		if (!snapshot || (snapshot.status !== "breached" && snapshot.status !== "at_risk")) continue;
		signals.push({
			id: s.id,
			kind: "slo",
			severity: snapshot.status === "breached" ? "critical" : "warning",
			title: s.name,
			service: s.service,
			at: snapshot.at ?? null,
			detail: typeof snapshot.burnRate === "number" ? snapshot.burnRate.toFixed(1) : "",
			acknowledged: false,
			href: `/telemetry/slos/${encodeURIComponent(s.id)}`,
			actions: [],
		});
	}
	for (const i of records.issues?.items ?? []) {
		const since = Date.parse(i.regressedAt || i.firstSeen);
		if (!Number.isFinite(since) || now.getTime() - since > NEW_ISSUE_MS) continue;
		signals.push({
			id: i.id,
			kind: "issue",
			severity: i.regressedAt ? "critical" : "warning",
			title: i.title,
			service: i.service,
			at: i.lastSeen,
			detail: String(i.count),
			acknowledged: false,
			href: `/telemetry/issues?${new URLSearchParams({ issue: i.id }).toString()}`,
			actions: [],
		});
	}
	for (const m of monitors ?? []) {
		if (m.status !== "down") continue;
		signals.push({ id: m.id, kind: "uptime", severity: "critical", title: m.name, service: m.service, at: m.downSince, detail: "", acknowledged: false, href: "/telemetry/uptime", actions: [] });
	}
	for (const h of hosts ?? []) {
		if (h.status !== "critical" && h.status !== "warning") continue;
		const top = Math.max(h.cpu ?? 0, h.memory ?? 0);
		signals.push({
			id: h.name,
			kind: "saturation",
			severity: h.status === "critical" ? "critical" : "warning",
			title: h.name,
			service: h.services[0] ?? "",
			at: null,
			detail: `${Math.round(top * 100)}%`,
			acknowledged: false,
			href: "/telemetry/infrastructure",
			actions: [],
		});
	}
	const counts = {
		problems: records.problems?.counts.open ?? 0,
		incidents: records.incidents?.items.length ?? 0,
		alerts: records.alerts?.open ?? 0,
		slos: signals.filter((s) => s.kind === "slo").length,
		issues: signals.filter((s) => s.kind === "issue").length,
		uptime: signals.filter((s) => s.kind === "uptime").length,
		saturation: signals.filter((s) => s.kind === "saturation").length,
	};
	signals.sort(
		(a, b) =>
			Number(a.acknowledged) - Number(b.acknowledged) ||
			SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] ||
			(b.at ? Date.parse(b.at) : 0) - (a.at ? Date.parse(a.at) : 0)
	);
	return { signals: signals.slice(0, ENG_LIMITS.signals), counts, canManage };
}

// ---------------------------------------------------------------- now

export async function readEngineeringNow(caller: EngCaller, window: EngWindow, now = new Date()): Promise<EngNowSummary> {
	const r = reach(caller);
	const key = `${caller.scope.databaseConfigId}|${caller.scope.projectId}|${window}|now|${reachKey(r)}|${caller.scope.canManage ? "m" : "-"}`;
	return nowCache.get(key, () => readNow(caller, r, window, now));
}

async function readNow(caller: EngCaller, r: EngReach, window: EngWindow, now: Date): Promise<EngNowSummary> {
	const { scope } = caller;
	const tenant = scope.databaseConfigId;
	const partial: string[] = [];
	const denied: EngSection[] = [];
	if (!r.health) denied.push("health");
	if (!r.performance) denied.push("performance");
	if (!r.risks) denied.push("risks");
	const w = windowOf(window, now);
	const seconds = ENG_WINDOW_MS[window] / 1000;
	const recent: Window = { since: new Date(now.getTime() - SATURATION_LOOKBACK_MS), until: now };
	const telemetry = r.health || r.performance || r.riskTelemetry;

	const [services, trend, endpoints, deploys, cpu, memory, external, monitors, records] = await Promise.all([
		r.health ? part("services", partial, () => tracesQuery(tenant, buildServicesQuery("__TRACES__", w))) : Promise.resolve(null),
		r.performance ? part("trend", partial, () => tracesQuery(tenant, trendQuery(w, ENG_BUCKET_SEC[window]))) : Promise.resolve(null),
		r.performance ? part("endpoints", partial, () => tracesQuery(tenant, slowestEndpointsQuery(w))) : Promise.resolve(null),
		r.health ? part("deploys", partial, () => tracesQuery(tenant, deploysQuery(w))) : Promise.resolve(null),
		telemetry ? part("hosts", partial, () => metricsRead(tenant, buildCurrentQuery("cpu", recent, {}))) : Promise.resolve(null),
		telemetry ? part("hosts", partial, () => metricsRead(tenant, buildCurrentQuery("memory", recent, {}))) : Promise.resolve(null),
		r.performance ? part("external_apis", partial, () => readExternal(scope, window, false, now)) : Promise.resolve(null),
		telemetry ? part("uptime", partial, () => readMonitors(scope)) : Promise.resolve(null),
		r.risks ? readRiskRecords(scope, r, partial) : Promise.resolve(null),
	]);

	const deployList = deploys ? deploysFrom(deploys) : [];
	const serviceList = services ? servicesFrom(services, seconds, monitors ?? [], deployList).slice(0, ENG_LIMITS.services) : [];
	const series = trend ? seriesFrom(trend) : [];
	const hosts = cpu || memory ? hostsFrom(cpu ?? [], memory ?? []) : null;
	const trendP95 = series.reduce<number | null>((max, p) => (p.p95 === null ? max : Math.max(max ?? 0, p.p95)), null);

	const health: EngHealth | null = r.health
		? { services: serviceList, totals: totalsOf(serviceList, seconds, trendP95), deploys: deployList, monitors: (monitors ?? []).slice(0, 20) }
		: null;
	const externalApis: EngExternalApi[] = (external?.hosts ?? []).slice(0, ENG_LIMITS.externalApis).map((h) => ({
		host: h.host,
		kind: h.kind,
		provider: h.provider,
		calls: h.calls,
		errorRate: h.errorRate,
		p95: h.p95,
		services: h.services.slice(0, 5),
	}));
	const performance: EngPerformance | null = r.performance ? { series, endpoints: endpoints ? endpointsFrom(endpoints) : [], hosts: hosts ?? [], externalApis } : null;
	const risks = r.risks && records ? signalsFrom(records, r.riskTelemetry ? monitors : null, r.riskTelemetry ? hosts : null, scope.canManage, now) : null;

	return {
		part: "now",
		window,
		generatedAt: now.toISOString(),
		health,
		performance,
		risks,
		denied,
		partial: [...new Set(partial)],
		setup: {
			traces: Boolean(services?.length || trend?.length),
			logs: null,
			infrastructure: Boolean(cpu?.length || memory?.length),
			uptime: Boolean(monitors?.length),
			repositories: null,
		},
	};
}

// ---------------------------------------------------------------- code and cost

export function repoFrom(record: { repoKey: string; entry: { at: string; ok: boolean; message?: string; posture?: import("@/lib/platform/ai-code/repo-posture").RepoPosture } | null }): EngRepo {
	const posture = record.entry?.ok ? record.entry.posture : undefined;
	const criticalHigh = posture?.dependencyAlerts?.openCriticalHigh ?? null;
	const scanning = posture?.secretScanning;
	const secretScanning: EngRepo["secretScanning"] = !scanning ? "unknown" : !scanning.enabled ? "off" : scanning.pushProtection ? "push_protection" : "on";
	const status: EngStatus = !posture
		? "unknown"
		: (criticalHigh ?? 0) > 0
			? "critical"
			: secretScanning === "off" || posture.protection?.protected === false
				? "warning"
				: "ok";
	return {
		repoKey: record.repoKey,
		criticalHigh,
		secretScanning,
		codeScanning: posture?.codeScanning ? { analyses: posture.codeScanning.analyses, lastAnalysisAt: posture.codeScanning.lastAnalysisAt } : null,
		branchProtected: posture?.protection ? posture.protection.protected : null,
		codeowners: posture?.codeowners ? posture.codeowners.present : null,
		readAt: record.entry?.at ?? null,
		readError: record.entry && !record.entry.ok ? (record.entry.message || "").slice(0, 200) || null : null,
		status,
	};
}

export function codeFrom(records: Parameters<typeof repoFrom>[0][]): EngCode {
	const repos = records.map(repoFrom);
	repos.sort((a, b) => statusRank(b.status) - statusRank(a.status) || (b.criticalHigh ?? -1) - (a.criticalHigh ?? -1) || a.repoKey.localeCompare(b.repoKey));
	return {
		repos: repos.slice(0, ENG_LIMITS.repos),
		totals: {
			repos: repos.length,
			criticalHigh: repos.reduce((n, r) => n + (r.criticalHigh ?? 0), 0),
			withoutSecretScanning: repos.filter((r) => r.secretScanning === "off").length,
			unread: repos.filter((r) => r.status === "unknown").length,
		},
	};
}

async function readAiCostByApp(scope: AlertScope, w: Window, environment: string): Promise<EngAiCost[]> {
	const { getCostByApplication } = await import("@/lib/platform/llm/cost");
	const res = (await getCostByApplication({
		timeLimit: { start: w.since.toISOString(), end: w.until.toISOString(), type: "custom" },
		databaseConfigId: scope.databaseConfigId,
		environment,
	})) as { err?: unknown; data?: unknown };
	if (res?.err) {
		if (isMissingTable(res.err)) return [];
		throw new Error("ai cost read failed");
	}
	const rows = Array.isArray(res?.data) ? (res.data as Row[]) : [];
	return rows
		.map((row) => ({ app: str(row.applicationName ?? row.application), amount: num(row.cost ?? row.total_cost) }))
		.filter((row) => row.app && row.amount > 0)
		.sort((a, b) => b.amount - a.amount)
		.slice(0, ENG_LIMITS.aiCostApps);
}

export function externalCostsFrom(hosts: { host: string; cost: { amount: number; basis: "usage" | "rate" } | null }[]): EngExternalCost[] {
	return hosts
		.filter((h) => h.cost && h.cost.amount > 0)
		.map((h) => ({ host: h.host, amount: h.cost!.amount, basis: h.cost!.basis }))
		.sort((a, b) => b.amount - a.amount)
		.slice(0, ENG_LIMITS.externalApis);
}

export function findingsFrom(rows: { repo_key: string; file_path: string; line: number; cost_driver: string; severity: string; title: string; committed_at: string }[]): EngCodeFinding[] {
	return rows.slice(0, ENG_LIMITS.codeFindings).map((f) => ({
		repoKey: str(f.repo_key),
		filePath: str(f.file_path).slice(0, 300),
		line: num(f.line),
		driver: str(f.cost_driver),
		severity: str(f.severity),
		title: str(f.title).slice(0, 200),
		committedAt: str(f.committed_at),
	}));
}

export async function readEngineeringCode(caller: EngCaller, window: EngWindow, now = new Date()): Promise<EngCodeSummary> {
	const r = reach(caller);
	const key = `${caller.scope.databaseConfigId}|${caller.scope.projectId}|${caller.environment}|${window}|code|${reachKey(r)}`;
	return codeCache.get(key, () => readCode(caller, r, window, now));
}

async function readCode(caller: EngCaller, r: EngReach, window: EngWindow, now: Date): Promise<EngCodeSummary> {
	const { scope } = caller;
	const partial: string[] = [];
	const denied: EngSection[] = [];
	if (!r.code) denied.push("code");
	if (!r.costs && !r.aiCode) denied.push("cost");
	const w = windowOf(window, now);
	const codeWindow = { since: new Date(now.getTime() - CODE_DAYS * 86_400_000), until: now };

	const [repos, aiByApp, external, findings] = await Promise.all([
		r.code
			? part("repositories", partial, async () => (await import("@/lib/platform/ai-code/repo-posture-store")).listRepoPostures(scope.projectId, caller.environment))
			: Promise.resolve(null),
		r.costs ? part("ai_cost", partial, () => readAiCostByApp(scope, w, caller.environment)) : Promise.resolve(null),
		r.costs ? part("external_api_cost", partial, () => readExternal(scope, window, true, now)) : Promise.resolve(null),
		r.aiCode
			? part("code_findings", partial, async () => (await import("@/lib/platform/ai-code/queries")).listCostFindings(scope.databaseConfigId, codeWindow, { limit: ENG_LIMITS.codeFindings }))
			: Promise.resolve(null),
	]);

	const cost: EngCost | null =
		r.costs || r.aiCode
			? {
					aiByApp: r.costs ? aiByApp : null,
					externalApis: r.costs && external ? externalCostsFrom(external.hosts) : null,
					codeFindings: r.aiCode && findings ? findingsFrom(findings) : null,
					currency: "USD",
				}
			: null;
	return {
		part: "code",
		window,
		generatedAt: now.toISOString(),
		code: r.code && repos ? codeFrom(repos) : null,
		cost,
		denied,
		partial,
	};
}

// ---------------------------------------------------------------- logs

const LOG_MESSAGE_CHARS = 240;

/** One line, secrets and sensitive values masked, then cut: masking first means no half value survives the cut. */
export function safeLogMessage(raw: string): string {
	const line = raw.slice(0, LOG_SCAN_CHARS).replace(/\s+/g, " ").trim();
	return maskText(redactSecretsForStorage(line)).slice(0, LOG_MESSAGE_CHARS);
}

export function logsFrom(rows: Row[]): { items: EngLogItem[]; truncated: boolean } {
	const items: EngLogItem[] = [];
	for (const row of rows.slice(0, ENG_LIMITS.logs)) {
		const id = str(row.row_id).replace(/[^0-9]/g, "");
		const ms = Number(row.ts_ms);
		if (!id || !Number.isFinite(ms) || ms <= 0) continue;
		items.push({
			id,
			at: new Date(ms).toISOString(),
			service: str(row.service).slice(0, 200),
			level: row.level === "error" ? "error" : "warning",
			levelText: str(row.level_text).slice(0, 32),
			message: safeLogMessage(str(row.message)),
			traceId: str(row.trace_id).replace(/[^0-9a-fA-F]/g, "").slice(0, 64),
			spanId: str(row.span_id).replace(/[^0-9a-fA-F]/g, "").slice(0, 32),
		});
	}
	return { items, truncated: rows.length > ENG_LIMITS.logs };
}

export async function readEngineeringLogs(scope: AlertScope, window: EngWindow, level: EngLogLevel, service: string | null, now = new Date()): Promise<EngLogs> {
	const key = `${scope.databaseConfigId}|${window}|${level}|${service ?? ""}`;
	return logsCache.get(key, async () => {
		const q = recentLogsQuery(windowOf(window, now), level, service);
		const { err, data } = await withTimeout(
			connectorReadDataCollector({ query: q.sql, query_params: q.params, clickhouse_settings: { max_execution_time: 10 } }, "query", scope.databaseConfigId)
		);
		if (err && !isMissingTable(err)) throw new Error("log read failed");
		const rows = !err && Array.isArray(data) ? (data as Row[]) : [];
		return { window, level, service, generatedAt: now.toISOString(), ...logsFrom(rows) };
	});
}
