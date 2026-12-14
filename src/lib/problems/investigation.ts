import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { AlertError, type AlertScope } from "@/lib/alerts/scope";
import { buildDeploysQuery, buildServiceSeriesQuery } from "@/lib/apm/sql";
import { buildCurrentQuery } from "@/lib/infrastructure/sql";
import type { ChangeEvent } from "@/lib/behavior/correlate";
import { SIGNAL_SPECS, isBehaviorSignal } from "@/lib/behavior/shared";
import { serviceOf } from "@/lib/incidents/policy";
import { workspaceOfRoute } from "@/lib/workspaces/routes";
import { problemDetail } from "@/lib/problems/store";
import { PROBLEM_ID, PROBLEM_LIMITS, type ProblemChange, type ProblemDetailView, type ProblemSignal } from "@/lib/problems/shared";
import {
	INVESTIGATION_LIMITS,
	aroundWindows,
	bandOf,
	changedRows,
	eventIdOf,
	investigationWindows,
	parseEventId,
	rankCauses,
	statOf,
	type AlertInvestigation,
	type ChangeItem,
	type ErrorChange,
	type HostStat,
	type Investigation,
	type LogRow,
	type MetricInvestigation,
	type MetricSeries,
	type OwnedElsewhere,
	type PatternChange,
	type Period,
	type Red,
	type RootInvestigation,
	type SeriesPoint,
	type SignalFacts,
	type SignalInvestigation,
	type Stat,
	type TraceRef,
} from "@/lib/problems/investigation-shared";
import {
	bucketSecOf,
	buildBehaviorSeriesQuery,
	buildDependenciesByPeriodQuery,
	buildErrorsByPeriodQuery,
	buildExampleTracesQuery,
	buildOperationsByPeriodQuery,
	buildPatternsByPeriodQuery,
	buildRecentLogsQuery,
	buildTotalsByPeriodQuery,
	type Built,
	type Split,
} from "@/lib/problems/investigation-sql";

// SHIELD: problem investigation — assembles what one panel shows from bounded
// reads (investigation-sql.ts), in the caller's organization, project and
// environment: the problem is found in scope first (store.ts problemDetail,
// a 404 otherwise) and every read names that environment's database. At most
// three reads run at once (prod ClickHouse is small), a part that fails is
// named in `partial` and the rest still show, and an answer is reused for
// INVESTIGATION_LIMITS.cacheMs per environment, problem and event.
//
// A record another workspace owns (a security detection, a WAF or RASP
// alert) answers with a short summary only: what, when, how often, where.

type Row = Record<string, unknown>;

export type InvestigationDeps = {
	/** A read of the environment's trace table (APM's bounded read). */
	traces(databaseConfigId: string, q: Built): Promise<Row[]>;
	/** Reads of the environment's own tables (logs, the behavior series), at most `budget` of them. */
	tenant(databaseConfigId: string, budget: number): Promise<(q: Built) => Promise<Row[]>>;
	/** A read of the environment's metric tables. */
	infra(databaseConfigId: string, q: Built): Promise<Row[]>;
	/** Flag and settings changes of the environment. */
	changes(tenant: { id: string; projectId: string; organisationId: string }, since: Date, until: Date): Promise<ChangeEvent[]>;
	now(): number;
};

export const liveInvestigationDeps: InvestigationDeps = {
	traces: async (id, q) => (await import("@/lib/apm/read")).query(id, q),
	tenant: async (id, budget) => {
		const { liveTenantIO } = await import("@/lib/behavior/clickhouse");
		const io = await liveTenantIO(id, AbortSignal.timeout(20_000), budget);
		return (q) => io.read(q.sql, q.params);
	},
	infra: async (id, q) => (await import("@/lib/infrastructure/read")).read(id, q),
	changes: async (t, since, until) => (await import("@/lib/behavior/live")).changes(t, since, until),
	now: () => Date.now(),
};

export type InvestigationOptions = {
	canReadLogs: boolean;
	/** SHIELD: Investigate an issue — false leaves out the raw recent log lines and the chart series (fewer reads; masked patterns only). */
	rawLogs?: boolean;
	charts?: boolean;
};

// ---------------------------------------------------------------- helpers

const num = (v: unknown): number => {
	const n = typeof v === "number" ? v : Number(v);
	return Number.isFinite(n) ? n : 0;
};
const str = (v: unknown, max = 300): string => (v == null ? "" : String(v)).slice(0, max);
const latencyOf = (v: unknown) => {
	const a = Array.isArray(v) ? v.map((x) => Number(x)) : [];
	const at = (i: number) => (Number.isFinite(a[i]) ? a[i] : null);
	return { p50: at(0), p95: at(1), p99: at(2) };
};
const truthy = (v: unknown) => v === true || v === 1 || v === "1" || v === "true";

/** At most `n` promises in flight. */
function limiter(n: number) {
	let active = 0;
	const queue: (() => void)[] = [];
	const next = () => {
		active--;
		queue.shift()?.();
	};
	return <T>(work: () => Promise<T>): Promise<T> =>
		new Promise<T>((resolve, reject) => {
			const start = () => {
				active++;
				work().then(resolve, reject).finally(next);
			};
			if (active < n) start();
			else queue.push(start);
		});
}

async function part<T>(name: string, partial: string[], read: () => Promise<T>, fallback: T): Promise<T> {
	try {
		return await read();
	} catch {
		partial.push(name);
		return fallback;
	}
}

const factsOf = (s: ProblemSignal): SignalFacts => ({
	type: s.type,
	title: s.title,
	node: s.node,
	severity: s.severity,
	startedAt: s.startedAt,
	lastAt: s.lastAt,
	value: typeof s.value === "number" && Number.isFinite(s.value) ? s.value : null,
});

const serviceOfNode = (node: string) => (node.startsWith("service:") ? node.slice("service:".length) : null);

/** A link the Engineering workspace may open: its own page, a relative path. */
export function engineeringLink(link: unknown): string | null {
	if (typeof link !== "string" || !link.startsWith("/") || link.startsWith("//") || link.length > 500) return null;
	return workspaceOfRoute(link) === "engineering" ? link : null;
}

/** Alert kinds a security product raises: their records are Security's. */
const SECURITY_ALERT_KIND = /^(rasp|waf|edge|guard|gateway|prompt_injection|secret|vulnerability|patch|attack|detection|security|auth|iast|threat|badge|dlp|models\.unapproved)/i;

/** Whether a record belongs to another workspace: a security kind, or its own page is another workspace's. */
export function ownedElsewhere(kind: string, link: unknown): boolean {
	if (SECURITY_ALERT_KIND.test(kind)) return true;
	if (typeof link !== "string" || !link.startsWith("/")) return false;
	const owner = workspaceOfRoute(link);
	return !!owner && owner !== "engineering";
}

const SECRET_KEY = /(pass|secret|token|key|auth|cookie|session|credential|signature|bearer|email|body|message|prompt|header)/i;

/** Up to 12 scalar entries of a JSON object, keys that may name a secret or free text left out, values clipped. */
export function scalarEntries(value: unknown, max = 12): { key: string; value: string }[] {
	if (!value || typeof value !== "object" || Array.isArray(value)) return [];
	const out: { key: string; value: string }[] = [];
	for (const [key, v] of Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1))) {
		if (out.length >= max) break;
		if (key.length > 80 || SECRET_KEY.test(key)) continue;
		if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") continue;
		out.push({ key, value: String(v).slice(0, 120) });
	}
	return out;
}

const statsByPeriod = (rows: Row[], keyOf: (r: Row) => string) => {
	const before = new Map<string, Stat>();
	const after = new Map<string, Stat>();
	for (const r of rows) {
		const s = statOf(num(r.calls), num(r.errors), latencyOf(r.latency));
		(r.period === "before" ? before : after).set(keyOf(r), s);
	}
	return { before, after };
};

function redOf(rows: Row[], windows: { baseline: Period; degraded: Period }): { red: { before: Red; after: Red } | null; instances: { before: Set<string>; after: Set<string> }; places: string[] } {
	const at = (p: "before" | "after") => rows.find((r) => r.period === p);
	const red = (r: Row | undefined, w: Period): Red => {
		const requests = num(r?.requests);
		return { requests, perMinute: requests / Math.max(1, (w.to - w.from) / 60_000), errorRate: requests ? num(r?.errors) / requests : 0, ...latencyOf(r?.latency) };
	};
	const ids = (r: Row | undefined) => new Set((Array.isArray(r?.instances) ? r!.instances : []).map((v: unknown) => str(v, 200)).filter(Boolean));
	const places = [...new Set([...(Array.isArray(at("after")?.places) ? (at("after")!.places as unknown[]) : []), ...(Array.isArray(at("before")?.places) ? (at("before")!.places as unknown[]) : [])].map((v) => str(v, 200)).filter(Boolean))].slice(0, 10);
	return {
		red: rows.length ? { before: red(at("before"), windows.baseline), after: red(at("after"), windows.degraded) } : null,
		instances: { before: ids(at("before")), after: ids(at("after")) },
		places,
	};
}

function seriesOf(rows: Row[], bucketSec: number, split: number) {
	const perMinute = 60 / bucketSec;
	const requests: SeriesPoint[] = [];
	const errorRate: SeriesPoint[] = [];
	const p95: SeriesPoint[] = [];
	for (const r of rows.slice(0, INVESTIGATION_LIMITS.maxPoints)) {
		const at = num(r.at);
		const n = num(r.requests);
		requests.push({ at, value: n * perMinute });
		errorRate.push({ at, value: n ? num(r.errors) / n : 0 });
		const l = latencyOf(r.latency).p95;
		if (l != null) p95.push({ at, value: l });
	}
	const withBand = (points: SeriesPoint[]): MetricSeries => ({ points, band: bandOf(points, split) });
	return { requests: withBand(requests), errorRate: withBand(errorRate), p95: withBand(p95), bucketSec };
}

function errorChanges(rows: Row[]): ErrorChange[] {
	const by = new Map<string, ErrorChange>();
	for (const r of rows) {
		const operation = str(r.operation, 200);
		const type = str(r.type, 200);
		const key = `${operation}\u0000${type}`;
		const e = by.get(key) ?? { operation, type, before: 0, after: 0, isNew: false, traceId: "", spanId: "" };
		if (r.period === "before") e.before += num(r.count);
		else {
			e.after += num(r.count);
			e.traceId = str(r.traceId, 64);
			e.spanId = str(r.spanId, 64);
		}
		if (!e.traceId) {
			e.traceId = str(r.traceId, 64);
			e.spanId = str(r.spanId, 64);
		}
		by.set(key, e);
	}
	return [...by.values()]
		.map((e) => ({ ...e, isNew: e.before === 0 && e.after > 0 }))
		.sort((a, b) => b.after - b.before - (a.after - a.before) || b.after - a.after || (a.type < b.type ? -1 : 1));
}

function patternChanges(rows: Row[]): PatternChange[] {
	const by = new Map<string, PatternChange>();
	for (const r of rows) {
		const template = str(r.template, 200);
		const level = str(r.level, 10);
		const key = `${level}\u0000${template}`;
		const p = by.get(key) ?? { template, level, before: 0, after: 0, isNew: false };
		if (r.period === "before") p.before += num(r.occurrences);
		else p.after += num(r.occurrences);
		by.set(key, p);
	}
	return [...by.values()]
		.map((p) => ({ ...p, isNew: p.before === 0 && p.after > 0 }))
		.sort((a, b) => b.after - b.before - (a.after - a.before) || b.after - a.after || (a.template < b.template ? -1 : 1));
}

function tracesOf(rows: Row[]): { slowest: TraceRef[]; failing: TraceRef[] } {
	const ref = (r: Row): TraceRef => ({ traceId: str(r.traceId, 64), spanId: str(r.spanId, 64), operation: str(r.operation, 200), ms: num(r.ms), error: truthy(r.error), at: num(r.at) });
	return {
		slowest: rows.filter((r) => r.sample === "slow").map(ref).filter((t) => t.spanId).slice(0, INVESTIGATION_LIMITS.traces),
		failing: rows.filter((r) => r.sample === "error").map(ref).filter((t) => t.spanId).slice(0, INVESTIGATION_LIMITS.traces),
	};
}

const objectOf = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

function logsOf(rows: Row[]): LogRow[] {
	return rows.slice(0, INVESTIGATION_LIMITS.logs).map((r) => ({
		Timestamp: str(r.Timestamp, 40),
		SeverityText: str(r.SeverityText, 20),
		SeverityNumber: num(r.SeverityNumber),
		ServiceName: str(r.ServiceName, 200),
		Body: str(r.Body, 4000),
		TraceId: str(r.TraceId, 64),
		SpanId: str(r.SpanId, 64),
		LogAttributes: objectOf(r.LogAttributes),
		ResourceAttributes: objectOf(r.ResourceAttributes),
	}));
}

function hostsOf(cpu: Row[], memory: Row[]): HostStat[] {
	const by = new Map<string, HostStat>();
	const add = (rows: Row[], metric: "cpu" | "memory") => {
		for (const r of rows) {
			const entity = str(r.entity, 200);
			if (!entity) continue;
			const h = by.get(entity) ?? { entity, cpu: null, memory: null };
			const v = Number(r.value);
			h[metric] = Number.isFinite(v) ? v : null;
			by.set(entity, h);
		}
	};
	add(cpu, "cpu");
	add(memory, "memory");
	return [...by.values()].sort((a, b) => Math.max(b.cpu ?? 0, b.memory ?? 0) - Math.max(a.cpu ?? 0, a.memory ?? 0) || (a.entity < b.entity ? -1 : 1)).slice(0, 10);
}

/** Changes from an hour before the start to the window's end, nearest the start first; a change naming another service is left out. */
export function changeItems(start: number, label: string, events: ChangeEvent[], stored: ProblemChange | null): ChangeItem[] {
	const items: ChangeItem[] = [];
	const seen = new Set<string>();
	for (const e of events) {
		if (!Number.isFinite(e.at) || (e.entity && e.entity !== label)) continue;
		const key = `${e.kind}\u0000${e.label}\u0000${e.at}`;
		if (seen.has(key)) continue;
		seen.add(key);
		items.push({ kind: e.kind, label: str(e.label, 120), at: e.at, minutesBefore: Math.round((start - e.at) / 60_000), sameEntity: !!e.entity && e.entity === label });
	}
	if (stored && !items.some((i) => i.kind === stored.kind && i.label === stored.label)) {
		const at = Date.parse(stored.at);
		if (Number.isFinite(at)) items.push({ kind: stored.kind, label: stored.label, at, minutesBefore: stored.minutesBefore, sameEntity: stored.sameEntity });
	}
	return items.sort((a, b) => Math.abs(start - a.at) - Math.abs(start - b.at) || b.at - a.at).slice(0, 20);
}

// ---------------------------------------------------------------- panels

async function readLogs(deps: InvestigationDeps, databaseConfigId: string, partial: string[], opts: InvestigationOptions, service: string | null, reads: { patterns?: Split; recent?: Period }) {
	if (!service || (!reads.patterns && !reads.recent)) return { patterns: [] as PatternChange[], logs: [] as LogRow[] };
	if (!opts.canReadLogs) {
		partial.push("logs_denied");
		return { patterns: [], logs: [] };
	}
	const read = await deps.tenant(databaseConfigId, 2).catch(() => null);
	if (!read) {
		partial.push("logs");
		return { patterns: [], logs: [] };
	}
	const [patterns, logs] = await Promise.all([
		reads.patterns ? part("patterns", partial, () => read(buildPatternsByPeriodQuery(reads.patterns!, service)), [] as Row[]) : Promise.resolve([] as Row[]),
		reads.recent ? part("logs", partial, () => read(buildRecentLogsQuery(reads.recent!, service)), [] as Row[]) : Promise.resolve([] as Row[]),
	]);
	return { patterns: patternChanges(patterns), logs: logsOf(logs) };
}

export async function rootInvestigation(scope: AlertScope, p: ProblemDetailView, deps: InvestigationDeps, opts: InvestigationOptions): Promise<RootInvestigation> {
	const root = p.rootCause;
	const node = root?.node ?? p.rootNode;
	const label = root?.label ?? p.rootLabel;
	const service = (root?.kind ?? (node.startsWith("service:") ? "service" : "other")) === "service" ? label : null;
	const start = root?.startedAt ?? Date.parse(p.startedAt);
	const windows = investigationWindows(start, p.closedAt ? Date.parse(p.closedAt) : null, deps.now());
	return compareTarget(scope, { node, label, service, start, windows, storedChange: root?.change ?? null }, deps, opts);
}

/**
 * SHIELD: Investigate an issue — the root investigation's comparison for any
 * service or dependency and windows: the baseline against the degraded
 * window, what changed, and the ranked likely causes. The problem's root
 * investigation is one caller; the issue investigation's compare_app tool is
 * the other.
 */
export type CompareTarget = {
	node: string;
	label: string;
	service: string | null;
	start: number;
	windows: { baseline: Period; degraded: Period; truncated: boolean };
	storedChange: ProblemChange | null;
};

export async function compareTarget(
	scope: Pick<AlertScope, "organisationId" | "projectId" | "databaseConfigId">,
	target: CompareTarget,
	deps: InvestigationDeps,
	opts: InvestigationOptions
): Promise<RootInvestigation> {
	const { node, label, service, start, windows } = target;
	const split: Split = { from: windows.baseline.from, split: windows.degraded.from, to: windows.degraded.to };
	const partial: string[] = [];
	const run = limiter(3);
	const db = scope.databaseConfigId;
	const t = (name: string, q: Built) => run(() => part(name, partial, () => deps.traces(db, q), [] as Row[]));
	const bucketSec = bucketSecOf({ from: split.from, to: split.to });
	const degradedSec = Math.max(60, Math.round((windows.degraded.to - windows.degraded.from) / 1000));
	const since = new Date(windows.baseline.from);
	const until = new Date(windows.degraded.to);

	const [totals, series, ops, depRows, errRows, deployRows, examples, cpu, memory, events, logs] = await Promise.all([
		service ? t("totals", buildTotalsByPeriodQuery("__TRACES__", split, service)) : Promise.resolve([] as Row[]),
		service && opts.charts !== false ? t("series", buildServiceSeriesQuery("__TRACES__", { since, until }, bucketSec, service)) : Promise.resolve([] as Row[]),
		service ? t("endpoints", buildOperationsByPeriodQuery("__TRACES__", split, service)) : Promise.resolve([] as Row[]),
		t("dependencies", buildDependenciesByPeriodQuery("__TRACES__", split, service ? { service } : { target: label })),
		service ? t("errors", buildErrorsByPeriodQuery("__TRACES__", split, service)) : Promise.resolve([] as Row[]),
		service ? t("deploys", buildDeploysQuery("__TRACES__", { since, until }, service)) : Promise.resolve([] as Row[]),
		service ? t("traces", buildExampleTracesQuery("__TRACES__", windows.degraded, service)) : Promise.resolve([] as Row[]),
		service ? run(() => part("infra", partial, () => deps.infra(db, buildCurrentQuery("cpu", { since: new Date(windows.degraded.from), until }, { service }, degradedSec)), [] as Row[])) : Promise.resolve([] as Row[]),
		service ? run(() => part("infra", partial, () => deps.infra(db, buildCurrentQuery("memory", { since: new Date(windows.degraded.from), until }, { service }, degradedSec)), [] as Row[])) : Promise.resolve([] as Row[]),
		part("changes", partial, () => deps.changes({ id: db, projectId: scope.projectId, organisationId: scope.organisationId }, since, until), [] as ChangeEvent[]),
		readLogs(deps, db, partial, opts, service, { patterns: split, recent: opts.rawLogs === false ? undefined : windows.degraded }),
	]);

	const { red, instances, places } = redOf(totals, windows);
	const opStats = statsByPeriod(ops, (r) => str(r.name, 200));
	const endpoints = changedRows(opStats.before, opStats.after);
	const depKey = (r: Row) => `${str(r.kind, 20)}\u0000${str(r.target, 200)}\u0000${str(r.name, 200)}`;
	const depStats = statsByPeriod(depRows, depKey);
	const dependencies = changedRows(depStats.before, depStats.after, (key) => {
		const [kind, target, name] = key.split("\u0000");
		return { kind: kind === "database" ? "database" : "external", target, name: name || target };
	});
	const errors = errorChanges(errRows);
	// A version first seen after the window opened is a release (the first one was already running).
	const releases: ChangeEvent[] = deployRows
		.map((r) => ({ kind: "deploy" as const, label: str(r.version, 80), at: num(r.firstSeen), entity: service }))
		.filter((d, i) => i > 0 && d.label);
	const changes = changeItems(start, label, [...events, ...releases], target.storedChange);
	const newInstances = [...instances.after].filter((id) => !instances.before.has(id)).length;
	const goneInstances = instances.after.size ? [...instances.before].filter((id) => !instances.after.has(id)).length : 0;
	const hosts = hostsOf(cpu, memory);
	const causes = rankCauses({ red, endpoints, dependencies, errors, patterns: logs.patterns, hosts, newInstances, goneInstances, changes });
	const rows = INVESTIGATION_LIMITS.rows;
	return {
		kind: "root",
		node,
		label,
		service,
		windows,
		red,
		charts: service ? seriesOf(series, bucketSec, split.split) : null,
		endpoints: endpoints.slice(0, rows),
		dependencies: dependencies.slice(0, rows),
		errors: errors.slice(0, rows),
		patterns: logs.patterns.slice(0, rows),
		logs: logs.logs,
		infra: { hosts, instancesBefore: instances.before.size, instancesAfter: instances.after.size, newInstances, goneInstances, places },
		changes,
		traces: tracesOf(examples),
		causes,
		partial: [...new Set(partial)],
	};
}

const SPAN_SIGNALS = new Set(["request_rate", "error_rate", "latency_p50", "latency_p95", "ai_tokens", "ai_spend"]);

async function anomalyInvestigation(scope: AlertScope, signal: ProblemSignal, deps: InvestigationDeps, opts: InvestigationOptions): Promise<MetricInvestigation | OwnedElsewhere> {
	const finding = await prisma.behaviorFinding.findFirst({
		where: { id: signal.sourceId, databaseConfigId: scope.databaseConfigId },
		select: { kind: true, category: true, signal: true, entity: true, dimension: true, value: true, evidence: true, occurrences: true, firstSeenAt: true, lastSeenAt: true },
	});
	if (finding?.category === "security") return elsewhere(signal, finding.entity || serviceOfNode(signal.node), finding.occurrences, finding.firstSeenAt.getTime(), finding.lastSeenAt.getTime());
	const now = deps.now();
	const windows = aroundWindows(signal.startedAt, signal.lastAt, now);
	const partial: string[] = [];
	const service = finding?.entity || serviceOfNode(signal.node);
	const metric = finding && isBehaviorSignal(finding.signal) ? finding.signal : str(finding?.signal ?? signal.title.split(" ")[0], 40);
	const evidence = objectOf(finding?.evidence);
	const expected = typeof evidence.expected === "number" ? evidence.expected : null;
	const spread = typeof evidence.spread === "number" ? evidence.spread : 0;
	const db = scope.databaseConfigId;
	const split: Split = { from: windows.before.from, split: windows.spike.from, to: windows.spike.to };
	const spans = SPAN_SIGNALS.has(metric);
	const isLog = isBehaviorSignal(metric) && SIGNAL_SPECS[metric].source === "logs";
	const run = limiter(3);
	const [series, ops, examples, logs] = await Promise.all([
		finding
			? part(
					"series",
					partial,
					async () => (await deps.tenant(db, 1))(buildBehaviorSeriesQuery(finding.signal, finding.entity, finding.dimension ?? "", windows.chart)),
					[] as Row[]
				)
			: Promise.resolve([] as Row[]),
		service && spans ? run(() => part("endpoints", partial, () => deps.traces(db, buildOperationsByPeriodQuery("__TRACES__", split, service)), [] as Row[])) : Promise.resolve([] as Row[]),
		service ? run(() => part("traces", partial, () => deps.traces(db, buildExampleTracesQuery("__TRACES__", windows.spike, service)), [] as Row[])) : Promise.resolve([] as Row[]),
		readLogs(deps, db, partial, opts, service, { patterns: isLog ? split : undefined, recent: windows.spike }),
	]);
	const opStats = statsByPeriod(ops, (r) => str(r.name, 200));
	return {
		kind: "metric",
		signal: factsOf(signal),
		metric,
		change: str(finding?.kind ?? "spike", 20),
		service,
		link: engineeringLink(signal.link),
		windows,
		series: { points: series.map((r) => ({ at: num(r.at), value: num(r.value) })), band: expected != null ? { expected, low: Math.max(0, expected - spread), high: expected + spread } : null },
		threshold: typeof evidence.threshold === "number" ? evidence.threshold : null,
		expected,
		observed: finding ? finding.value : factsOf(signal).value,
		endpoints: changedRows(opStats.before, opStats.after).slice(0, INVESTIGATION_LIMITS.rows),
		patterns: logs.patterns.slice(0, INVESTIGATION_LIMITS.rows),
		traces: tracesOf(examples),
		logs: logs.logs,
		partial: [...new Set(partial)],
	};
}

async function errorJumpInvestigation(scope: AlertScope, signal: ProblemSignal, deps: InvestigationDeps, opts: InvestigationOptions): Promise<MetricInvestigation> {
	const now = deps.now();
	const windows = aroundWindows(signal.startedAt, signal.lastAt, now);
	const partial: string[] = [];
	const service = serviceOfNode(signal.node) ?? signal.sourceId;
	const db = scope.databaseConfigId;
	const split: Split = { from: windows.before.from, split: windows.spike.from, to: windows.spike.to };
	const run = limiter(3);
	const [series, ops, examples, logs] = await Promise.all([
		run(() => part("series", partial, () => deps.traces(db, buildServiceSeriesQuery("__TRACES__", { since: new Date(windows.chart.from), until: new Date(windows.chart.to) }, 60, service)), [] as Row[])),
		run(() => part("endpoints", partial, () => deps.traces(db, buildOperationsByPeriodQuery("__TRACES__", split, service)), [] as Row[])),
		run(() => part("traces", partial, () => deps.traces(db, buildExampleTracesQuery("__TRACES__", windows.spike, service)), [] as Row[])),
		readLogs(deps, db, partial, opts, service, { recent: windows.spike }),
	]);
	const points = series.map((r) => ({ at: num(r.at), value: num(r.requests) ? num(r.errors) / num(r.requests) : 0 }));
	const before = series.filter((r) => num(r.at) < windows.spike.from);
	const baseRequests = before.reduce((n, r) => n + num(r.requests), 0);
	const expected = baseRequests ? before.reduce((n, r) => n + num(r.errors), 0) / baseRequests : null;
	const opStats = statsByPeriod(ops, (r) => str(r.name, 200));
	return {
		kind: "metric",
		signal: factsOf(signal),
		metric: "error_rate",
		change: "jump",
		service,
		link: engineeringLink(signal.link),
		windows,
		series: { points, band: bandOf(points, windows.spike.from) },
		threshold: Math.max(PROBLEM_LIMITS.errorJumpMinRate, (expected ?? 0) * PROBLEM_LIMITS.errorJumpFactor),
		expected,
		observed: factsOf(signal).value,
		endpoints: changedRows(opStats.before, opStats.after).slice(0, INVESTIGATION_LIMITS.rows),
		patterns: [],
		traces: tracesOf(examples),
		logs: logs.logs,
		partial: [...new Set(partial)],
	};
}

function elsewhere(signal: ProblemSignal, service: string | null, count: number, firstSeen: number, lastSeen: number): OwnedElsewhere {
	return { kind: "elsewhere", signal: factsOf(signal), service: service ? str(service, 200) : null, count: Math.max(1, count), firstSeen, lastSeen };
}

async function alertInvestigation(scope: AlertScope, signal: ProblemSignal, deps: InvestigationDeps, opts: InvestigationOptions): Promise<AlertInvestigation | OwnedElsewhere> {
	const row = await prisma.alertEvent.findFirst({
		where: {
			id: signal.sourceId,
			organisationId: scope.organisationId,
			OR: [{ databaseConfigId: scope.databaseConfigId }, { projectId: scope.projectId, databaseConfigId: null }],
		},
		select: { kind: true, status: true, value: true, occurrences: true, firedAt: true, lastSeenAt: true, resolvedAt: true, ruleId: true, attributes: true, link: true },
	});
	const service = (row ? serviceOf(row) : "") || serviceOfNode(signal.node);
	if (row && ownedElsewhere(row.kind, row.link)) return elsewhere(signal, service, row.occurrences, row.firedAt.getTime(), row.lastSeenAt.getTime());
	const now = deps.now();
	const firedAt = row?.firedAt.getTime() ?? signal.startedAt;
	const lastAt = row?.resolvedAt?.getTime() ?? Math.max(row?.lastSeenAt.getTime() ?? signal.lastAt, firedAt) + 5 * 60_000;
	const window: Period = { from: firedAt - 15 * 60_000, to: Math.min(now, lastAt, firedAt + INVESTIGATION_LIMITS.maxDegradedMs) };
	if (window.to <= window.from) window.to = window.from + 1;
	const partial: string[] = [];
	const rule = row?.ruleId
		? await prisma.alertRule.findFirst({ where: { id: row.ruleId, organisationId: scope.organisationId, projectId: scope.projectId }, select: { name: true, type: true, params: true } }).catch(() => {
				partial.push("rule");
				return null;
			})
		: null;
	const db = scope.databaseConfigId;
	const [examples, logs] = await Promise.all([
		service ? part("traces", partial, () => deps.traces(db, buildExampleTracesQuery("__TRACES__", window, service)), [] as Row[]) : Promise.resolve([] as Row[]),
		readLogs(deps, db, partial, opts, service, { recent: window }),
	]);
	return {
		kind: "alert",
		signal: factsOf(signal),
		alert: row
			? {
					kind: str(row.kind, 80),
					status: str(row.status, 20),
					value: row.value ?? null,
					occurrences: row.occurrences,
					firedAt,
					lastSeenAt: row.lastSeenAt.getTime(),
					resolvedAt: row.resolvedAt?.getTime() ?? null,
					rule: rule ? { name: str(rule.name, 200), type: str(rule.type, 80), condition: scalarEntries(rule.params) } : null,
					attributes: scalarEntries(row.attributes),
					link: engineeringLink(row.link),
				}
			: null,
		service,
		window,
		traces: tracesOf(examples),
		logs: logs.logs,
		partial: [...new Set(partial)],
	};
}

async function detectionInvestigation(scope: AlertScope, signal: ProblemSignal): Promise<OwnedElsewhere> {
	const finding = await prisma.behaviorFinding
		.findFirst({ where: { id: signal.sourceId, databaseConfigId: scope.databaseConfigId }, select: { entity: true, occurrences: true, firstSeenAt: true, lastSeenAt: true } })
		.catch(() => null);
	if (finding) return elsewhere(signal, finding.entity || serviceOfNode(signal.node), finding.occurrences, finding.firstSeenAt.getTime(), finding.lastSeenAt.getTime());
	return elsewhere(signal, serviceOfNode(signal.node), 1, signal.startedAt, signal.lastAt || signal.startedAt);
}

async function signalInvestigation(scope: AlertScope, signal: ProblemSignal, deps: InvestigationDeps): Promise<SignalInvestigation> {
	const now = deps.now();
	const service = serviceOfNode(signal.node);
	const window: Period = { from: signal.startedAt, to: Math.min(now, Math.max(signal.lastAt, signal.startedAt + INVESTIGATION_LIMITS.minDegradedMs), signal.startedAt + INVESTIGATION_LIMITS.maxDegradedMs) };
	if (window.to <= window.from) window.to = window.from + 1;
	const partial: string[] = [];
	const examples = service ? await part("traces", partial, () => deps.traces(scope.databaseConfigId, buildExampleTracesQuery("__TRACES__", window, service)), [] as Row[]) : [];
	return { kind: "signal", signal: factsOf(signal), service, link: engineeringLink(signal.link), window, traces: tracesOf(examples), partial };
}

// ---------------------------------------------------------------- entry

type Cached = { at: number; value: Investigation };
const cache = new Map<string, Cached>();
const CACHE_ENTRIES = 200;

export const clearInvestigationCache = () => cache.clear();

/** The problem (in the caller's scope) and the event it names, or a 400 / 404. */
export async function resolveEvent(scope: AlertScope, problemId: unknown, eventValue: unknown): Promise<{ problem: ProblemDetailView; event: string; signal: ProblemSignal | null }> {
	const m = getMessage();
	const event = parseEventId(eventValue);
	if (!event) throw new AlertError(m.PROBLEM_INV_INVALID_EVENT, 400);
	if (typeof problemId !== "string" || !PROBLEM_ID.test(problemId)) throw new AlertError(m.PROBLEM_NOT_FOUND, 404);
	const problem = await problemDetail(scope, problemId);
	if (event.kind === "root") return { problem, event: eventIdOf(event), signal: null };
	const signal = problem.signals.find((s) => s.type === event.type && s.sourceId === event.sourceId) ?? null;
	if (!signal) throw new AlertError(m.PROBLEM_INV_EVENT_NOT_FOUND, 404);
	return { problem, event: eventIdOf(event), signal };
}

export async function investigate(
	scope: AlertScope,
	problemId: unknown,
	eventValue: unknown,
	opts: InvestigationOptions,
	deps: InvestigationDeps = liveInvestigationDeps
): Promise<{ problem: ProblemDetailView; investigation: Investigation }> {
	const { problem, event, signal } = await resolveEvent(scope, problemId, eventValue);
	const key = `${scope.organisationId}\u0000${scope.databaseConfigId}\u0000${problem.id}\u0000${event}\u0000${opts.canReadLogs ? 1 : 0}`;
	const now = deps.now();
	const hit = cache.get(key);
	if (hit && now - hit.at < INVESTIGATION_LIMITS.cacheMs) return { problem, investigation: hit.value };
	let investigation: Investigation;
	if (!signal) investigation = await rootInvestigation(scope, problem, deps, opts);
	else if (signal.type === "anomaly") investigation = await anomalyInvestigation(scope, signal, deps, opts);
	else if (signal.type === "error_jump") investigation = await errorJumpInvestigation(scope, signal, deps, opts);
	else if (signal.type === "alert") investigation = await alertInvestigation(scope, signal, deps, opts);
	else if (signal.type === "detection") investigation = await detectionInvestigation(scope, signal);
	else investigation = await signalInvestigation(scope, signal, deps);
	if (cache.size >= CACHE_ENTRIES) cache.delete(cache.keys().next().value as string);
	cache.set(key, { at: now, value: investigation });
	return { problem, investigation };
}

