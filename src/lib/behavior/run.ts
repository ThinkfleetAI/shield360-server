import { dedupePart } from "@/lib/alerts/place";
import type { AlertEventInput } from "@/lib/alerts/emit";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { consoleLog } from "@/utils/log";
import { baselineFor, bucketOf, zeroFill, WARMUP_MS, type Baseline, type Point } from "@/lib/behavior/baseline";
import { MissingTable, isOverload, type TenantIO } from "@/lib/behavior/io";
import { correlateChange, deploysFrom, CORRELATION_WINDOW_MS, type ChangeEvent } from "@/lib/behavior/correlate";
import { findingSummary, findingTitle } from "@/lib/behavior/describe";
import { absoluteFloorOf, detectAnomaly, detectDrift, predictBreach, predictionThreshold, DRIFT_BUCKETS, PREDICT_POINTS, type Thresholds } from "@/lib/behavior/detect";
import { ALL_OF, judgedKey, planFindings, type Detection, type FindingPlan, type StoredFinding } from "@/lib/behavior/findings";
import { RELEASE_SIGNAL, SERIES_TABLE, TEMPLATES_TABLE, TICK_SIGNAL } from "@/lib/behavior/schema";
import {
	BEHAVIOR_SIGNALS,
	BEHAVIOR_SOURCES,
	BUCKET_MS,
	SENSITIVITY_Z,
	SIGNAL_SPECS,
	isBehaviorSignal,
	type BehaviorSettingsView,
	type BehaviorSeverity,
	type BehaviorSource,
	type BehaviorSignal,
} from "@/lib/behavior/shared";
import { historyQuery, iastQuery, knownTemplatesQuery, lastTickQuery, logCountsQuery, logSamplesQuery, raspQuery, releasesQuery, spansQuery, SQL_LIMITS } from "@/lib/behavior/sql";
import { groupTemplates } from "@/lib/behavior/templates";

// SHIELD: behavior engine — the scheduled run.
//
// Every ten minutes, for each project environment (database config) whose
// organisation has the engine on, one after another within the run's time
// budget:
//
//   1. Collect. The buckets since the last one processed (at most an hour of
//      them) are read from the tenant's raw spans and logs — and, where the
//      organisation holds Security, its runtime protection events and IAST
//      reports — as a handful of grouped, windowed, row-capped queries, and
//      written to the compact series with a `_tick` per bucket.
//   2. Judge. The latest bucket of every series is compared with its baseline
//      (baseline.ts), checked for drift and trend (detect.ts); new error log
//      templates are compared with the ones the app has produced before.
//   3. Explain. Anything found is linked to the nearest flag change, release
//      or settings change (correlate.ts).
//   4. Record. Findings are created, refreshed, reopened or resolved
//      (findings.ts) and alerts raised through the alert pipeline.
//
// Bounded and fail-safe: each tenant has a query budget and a timeout, the
// run has a time budget and a tenant cap (and starts at a rotating offset, so
// a run cut short reaches the others next time), and only one run is active
// per process. A tenant whose reads are refused for size or time is skipped
// and logged; a failed read of spans or logs writes nothing for those buckets
// (no tick), so a gap is never mistaken for silence. Nothing here touches the
// ingest path: it reads with the tenant's background or reader login.

export const RUN_LIMITS = {
	/** The run stops starting tenants after this long; the rest go next run. */
	timeBudgetMs: 4 * 60_000,
	/** One tenant's work is abandoned after this long. */
	tenantTimeoutMs: 60_000,
	tenantsPerRun: 500,
	/** Buckets one run may catch up for a tenant: an hour. */
	maxCatchupBuckets: 6,
	/** Data younger than this is not judged: late spans are still arriving. */
	lagMs: 2 * 60_000,
	/** A new log template needs this many records in the sample to be reported. */
	newPatternMinCount: 2,
	/** A tenant without the engine's tables is not tried again for this long. */
	missingTablesBackoffMs: 6 * 60 * 60_000,
} as const;

const SEASONAL_DAYS = 28;

export type BehaviorTenant = { id: string; projectId: string; organisationId: string };

export type BehaviorDeps = {
	tenants(): Promise<BehaviorTenant[]>;
	settings(organisationIds: string[]): Promise<Map<string, BehaviorSettingsView>>;
	/**
	 * Whether the organisation holds a module: Observability for the engine at
	 * all, Security for runtime protection and IAST signals.
	 */
	allowsModule(organisationId: string, module: "observability" | "security"): Promise<boolean>;
	io(tenantId: string, signal: AbortSignal): Promise<TenantIO>;
	/** Flag and settings changes of the environment in a time range. */
	changes(tenant: BehaviorTenant, since: Date, until: Date): Promise<ChangeEvent[]>;
	stored(databaseConfigId: string): Promise<StoredFinding[]>;
	apply(place: { organisationId: string; projectId: string; databaseConfigId: string }, plan: FindingPlan, now: Date): Promise<Map<string, string>>;
	markAlerted(databaseConfigId: string, id: string, severity: BehaviorSeverity, now: Date): Promise<void>;
	emit(input: AlertEventInput): Promise<unknown>;
	clock(): number;
};

export type TenantOutcome =
	| { tenantId: string; status: "idle" | "no_tables" }
	| { tenantId: string; status: "skipped"; reason: "overload" | "error" | "timeout" }
	| { tenantId: string; status: "ok"; buckets: number; series: number; detections: number; created: number; resolved: number; alerts: number; partial: boolean };

type Row = Record<string, unknown>;
type SeriesRow = { bucket_start: string; signal: string; entity: string; dimension: string; value: number };

const num = (v: unknown) => {
	const n = typeof v === "number" ? v : Number(v);
	return Number.isFinite(n) ? n : 0;
};
const str = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const chTime = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
const seriesKey = (signal: string, entity: string, dimension: string) => `${signal}\u0000${entity}\u0000${dimension}`;

// ---------------------------------------------------------------- collect

/** Series rows from the span read. Ratios and levels only where the bucket had requests. */
export function spanSeries(rows: Row[]): SeriesRow[] {
	const out: SeriesRow[] = [];
	for (const row of rows) {
		const at = num(row.bucket) * 1000;
		const entity = str(row.entity).slice(0, 256);
		if (!at) continue;
		const bucket_start = chTime(at);
		const push = (signal: string, value: number, dimension = "") => out.push({ bucket_start, signal, entity, dimension, value });
		const requests = num(row.requests);
		push("request_rate", requests);
		if (requests > 0) {
			push("error_rate", num(row.errors) / requests);
			const q = Array.isArray(row.latency_ns) ? row.latency_ns.map(num) : [];
			if (q.length >= 2) {
				push("latency_p50", q[0] / 1e6);
				push("latency_p95", q[1] / 1e6);
			}
		}
		if (num(row.tokens) > 0) push("ai_tokens", num(row.tokens));
		if (num(row.cost) > 0) push("ai_spend", num(row.cost));
		for (const release of Array.isArray(row.releases) ? row.releases : []) {
			const name = str(release).slice(0, 128);
			if (name) push(RELEASE_SIGNAL, 1, name);
		}
	}
	return out;
}

export function logSeries(rows: Row[]): SeriesRow[] {
	const out: SeriesRow[] = [];
	for (const row of rows) {
		const at = num(row.bucket) * 1000;
		if (!at) continue;
		const base = { bucket_start: chTime(at), entity: str(row.entity).slice(0, 256), dimension: "" };
		out.push({ ...base, signal: "log_volume", value: num(row.total) });
		if (num(row.errors) > 0) out.push({ ...base, signal: "error_log_rate", value: num(row.errors) });
		// SHIELD: system logs — a host's or workload's error share, where it logged at all.
		if (num(row.system) > 0 && num(row.total) > 0) out.push({ ...base, signal: "system_error_rate", value: num(row.errors) / num(row.total) });
	}
	return out;
}

export function securitySeries(rasp: Row[], iast: Row[]): SeriesRow[] {
	const out: SeriesRow[] = [];
	for (const row of rasp) {
		const at = num(row.bucket) * 1000;
		if (at) out.push({ bucket_start: chTime(at), signal: "rasp_events", entity: str(row.entity).slice(0, 256), dimension: str(row.dimension).slice(0, 64), value: num(row.events) });
	}
	for (const row of iast) {
		const at = num(row.bucket) * 1000;
		if (at) out.push({ bucket_start: chTime(at), signal: "iast_new", entity: str(row.entity).slice(0, 256), dimension: "", value: num(row.findings) });
	}
	return out;
}

/** The window to process: from the bucket after the last tick, at most maxCatchupBuckets, up to the last complete bucket. */
export function processWindow(lastTickSeconds: number, now: number): { from: number; to: number; buckets: number } {
	const to = bucketOf(now - RUN_LIMITS.lagMs);
	const earliest = to - RUN_LIMITS.maxCatchupBuckets * BUCKET_MS;
	const next = lastTickSeconds > 0 ? lastTickSeconds * 1000 + BUCKET_MS : to - BUCKET_MS;
	const from = Math.max(next, earliest);
	return { from, to, buckets: Math.max(0, Math.round((to - from) / BUCKET_MS)) };
}

// ------------------------------------------------------------------ judge

export type SeriesHistory = Map<string, { signal: string; entity: string; dimension: string; points: Point[] }>;

/** Buckets processed (`""`) and, per source, buckets that source answered completely. */
export type Ticks = Partial<Record<BehaviorSource | "", number[]>>;

export function historyFrom(rows: Row[]): { series: SeriesHistory; ticks: Ticks } {
	const series: SeriesHistory = new Map();
	const ticks: Ticks = {};
	for (const row of rows) {
		const signal = str(row.signal);
		const entity = str(row.entity);
		const dimension = str(row.dimension);
		const points: Point[] = (Array.isArray(row.points) ? row.points : [])
			.map((p) => (Array.isArray(p) ? { at: num(p[0]) * 1000, value: num(p[1]) } : null))
			.filter((p): p is Point => !!p && p.at > 0);
		if (signal === TICK_SIGNAL) ticks[dimension as BehaviorSource | ""] = points.map((p) => p.at);
		else series.set(seriesKey(signal, entity, dimension), { signal, entity, dimension, points });
	}
	return { series, ticks };
}

/** Adds the rows just written, so the judgement never depends on reading its own write back. */
export function mergeCollected(history: SeriesHistory, rows: SeriesRow[]) {
	for (const row of rows) {
		if (!isBehaviorSignal(row.signal)) continue;
		const at = Date.parse(`${row.bucket_start.replace(" ", "T")}Z`);
		const key = seriesKey(row.signal, row.entity, row.dimension);
		const entry = history.get(key) || { signal: row.signal, entity: row.entity, dimension: row.dimension, points: [] };
		entry.points = entry.points.filter((p) => p.at !== at).concat({ at, value: row.value });
		history.set(key, entry);
	}
}

export type JudgeInput = {
	history: SeriesHistory;
	ticks: Ticks;
	target: number;
	z: Thresholds;
	horizonMinutes: number;
	security: boolean;
};

const RECENT_POINTS = PREDICT_POINTS;

/** Spikes, drops, drift and predictions for the latest bucket of every series. Pure. */
export function judge(input: JudgeInput): { detections: Detection[]; judged: Set<string> } {
	const { history, ticks, target, z } = input;
	const detections: Detection[] = [];
	const judged = new Set<string>();
	// The volume a ratio or level is judged on: its spec's base signal
	// (requests for the span signals, log records for system_error_rate).
	const baseAt = (signal: string, entity: string, at: number) => {
		const entry = history.get(seriesKey(signal, entity, ""));
		return entry?.points.find((p) => p.at === at)?.value ?? 0;
	};
	for (const entry of history.values()) {
		if (!isBehaviorSignal(entry.signal)) continue;
		const spec = SIGNAL_SPECS[entry.signal];
		if (spec.category === "security" && !input.security) continue;
		// A count is zero only in buckets its source answered completely (no row cap hit, the table there).
		const points = (spec.kind === "count" ? zeroFill(entry.points, ticks[spec.source] ?? []) : entry.points).filter((p) => p.at <= target).sort((a, b) => a.at - b.at);
		const current = points.find((p) => p.at === target);
		if (!current) continue;
		const floor = absoluteFloorOf(spec);
		const result = baselineFor(points, target, floor);
		if (result.status !== "ready") continue;
		const baseline = result.baseline;
		const baseVolume = spec.baseSignal ? baseAt(spec.baseSignal, entry.entity, target) : undefined;
		if (spec.baseSignal && spec.minBase !== undefined && (baseVolume ?? 0) < spec.minBase) continue;
		// Judged: a current measurement against a ready baseline with enough traffic. Only then may quiet mean recovered.
		judged.add(judgedKey(entry.signal, entry.entity, entry.dimension));
		const recent = points.slice(-RECENT_POINTS).map((p) => Math.round(p.value * 1e6) / 1e6);
		const evidence = (b: Baseline, score?: number) => ({
			expected: b.median,
			spread: b.spread,
			baselineKind: b.kind,
			baselinePoints: b.points,
			...(score !== undefined ? { score: Math.round(score * 10) / 10 } : {}),
			recent,
		});
		const common = { category: spec.category, signal: entry.signal, entity: entry.entity, dimension: entry.dimension, value: current.value };

		const anomaly = detectAnomaly(spec, current.value, baseline, z, baseVolume);
		if (anomaly) {
			detections.push({ ...common, kind: anomaly.kind, severity: anomaly.severity, evidence: evidence(baseline, anomaly.score), at: target });
			continue;
		}
		// A prediction (when it will cross) says more than drift (that it is high), so it comes first.
		const threshold = predictionThreshold(spec, baseline, z, current.value);
		const prediction = predictBreach(spec, points, threshold, input.horizonMinutes);
		if (prediction) {
			detections.push({
				...common,
				kind: "prediction",
				severity: prediction.severity,
				evidence: { ...evidence(baseline), threshold: prediction.threshold, etaMinutes: prediction.etaMinutes, slopePerHour: prediction.slopePerHour },
				at: target,
			});
			continue;
		}
		// Drift: each of the last buckets against the baseline it would have had.
		const tail = points.slice(-DRIFT_BUCKETS);
		if (tail.length === DRIFT_BUCKETS && tail[0].at === target - (DRIFT_BUCKETS - 1) * BUCKET_MS) {
			const judgedTail = tail.map((p) => {
				const b = baselineFor(points, p.at, floor);
				return b.status === "ready" ? { value: p.value, baseline: b.baseline, baseVolume: spec.baseSignal ? baseAt(spec.baseSignal, entry.entity, p.at) : undefined } : null;
			});
			if (judgedTail.every(Boolean)) {
				const drift = detectDrift(spec, judgedTail as NonNullable<(typeof judgedTail)[number]>[], z);
				if (drift) {
					detections.push({ ...common, kind: "drift", severity: drift.severity, evidence: evidence(baseline, drift.score), at: tail[0].at });
					continue;
				}
			}
		}
	}
	return { detections, judged };
}

// ------------------------------------------------------------- one tenant

const missingTables = new Map<string, number>();
/** For tests. */
export function resetBehaviorRunState() {
	missingTables.clear();
	running = false;
	resumeAfter = null;
}

async function collectTemplates(io: TenantIO, samples: Row[], latest: number): Promise<{ detections: Detection[]; rows: Row[] }> {
	const groups = groupTemplates(samples.map((r) => ({ entity: str(r.entity).slice(0, 256), body: str(r.body) })));
	if (!groups.length) return { detections: [], rows: [] };
	const query = knownTemplatesQuery(groups.map((g) => g.hash), Array.from(new Set(groups.map((g) => g.entity))));
	const known = await io.read(query.sql, query.params);
	const seen = new Map<string, { first: number; last: number }>();
	const oldest = new Map<string, number>();
	for (const row of known) {
		if (str(row.hash)) seen.set(str(row.hash), { first: num(row.first_seen) * 1000, last: num(row.last_seen) * 1000 });
		else if (num(row.oldest) > 0) oldest.set(str(row.entity), num(row.oldest) * 1000);
	}
	const detections: Detection[] = [];
	const rows: Row[] = [];
	for (const g of groups) {
		const hit = seen.get(g.hash);
		if (hit) {
			// Refresh last_seen at most every six hours: it only keeps the template from expiring.
			if (latest - hit.last >= 6 * 60 * 60_000) rows.push({ entity: g.entity, template_hash: g.hash, template: g.template, first_seen: chTime(hit.first), last_seen: chTime(latest) });
			continue;
		}
		rows.push({ entity: g.entity, template_hash: g.hash, template: g.template, first_seen: chTime(latest), last_seen: chTime(latest) });
		const since = oldest.get(g.entity);
		// Past warm-up only: an app's first day of logs is all "new".
		if (since && latest - since >= WARMUP_MS && g.count >= RUN_LIMITS.newPatternMinCount) {
			detections.push({
				kind: "new_pattern",
				category: "observability",
				signal: "log_pattern",
				entity: g.entity,
				dimension: g.hash,
				severity: "warning",
				value: g.count,
				evidence: { template: g.template, occurrences: g.count },
				at: latest,
			});
		}
	}
	return { detections, rows };
}

export async function runTenant(tenant: BehaviorTenant, settings: BehaviorSettingsView, security: boolean, deps: BehaviorDeps, signal: AbortSignal): Promise<TenantOutcome> {
	const tenantId = tenant.id;
	const now = deps.clock();
	const io = await deps.io(tenantId, signal);
	const read = (q: { sql: string; params: Record<string, unknown> }) => io.read(q.sql, q.params);

	const last = await read(lastTickQuery(now));
	const window = processWindow(num(last[0]?.last), now);
	if (!window.buckets) return { tenantId, status: "idle" };
	const latest = window.to - BUCKET_MS;

	// 1. Collect. A read that fails writes nothing (the tenant is skipped and
	// retried); a raw table that is not there leaves its source unknown for
	// these buckets, never silent. A bucket whose read hit the per-bucket row
	// cap is not complete for its source either: apps past the cap are unknown.
	const sourceRead = async (q: { sql: string; params: Record<string, unknown> }): Promise<Row[] | null> => {
		try {
			return await io.read(q.sql, q.params, { missingTable: "throw" });
		} catch (err) {
			if (err instanceof MissingTable) return null;
			throw err;
		}
	};
	const [spans, logs] = await Promise.all([sourceRead(spansQuery(window, window.buckets)), sourceRead(logCountsQuery(window, window.buckets))]);
	const rows: SeriesRow[] = [...spanSeries(spans ?? []), ...logSeries(logs ?? [])];
	let partial = !spans || !logs;
	let securityRows: Row[] | null = null;
	if (security) {
		try {
			const raspSql = raspQuery(tenantId, window, window.buckets);
			const iastSql = iastQuery(tenantId, window);
			const rasp = await io.readCollector(raspSql.sql, raspSql.params);
			const iast = await io.readCollector(iastSql.sql, iastSql.params);
			rows.push(...securitySeries(rasp, iast));
			securityRows = rasp;
		} catch (err) {
			if (isOverload(err)) throw err;
			partial = true;
		}
	}
	const securityRead = securityRows !== null;
	const complete = (read: Row[] | null, cap: number) => {
		if (!read) return () => false;
		const perBucket = new Map<number, number>();
		for (const r of read) perBucket.set(num(r.bucket), (perBucket.get(num(r.bucket)) ?? 0) + 1);
		return (at: number) => (perBucket.get(at / 1000) ?? 0) < cap;
	};
	const sourceComplete: Record<BehaviorSource, (at: number) => boolean> = {
		spans: complete(spans, SQL_LIMITS.entitiesPerBucket),
		logs: complete(logs, SQL_LIMITS.entitiesPerBucket),
		security: complete(securityRows, SQL_LIMITS.entitiesPerBucket),
	};
	const written: Ticks = { "": [] };
	for (let at = window.from; at < window.to; at += BUCKET_MS) {
		rows.push({ bucket_start: chTime(at), signal: TICK_SIGNAL, entity: "", dimension: "", value: 1 });
		written[""]!.push(at);
		for (const source of BEHAVIOR_SOURCES) {
			if (!sourceComplete[source](at)) continue;
			rows.push({ bucket_start: chTime(at), signal: TICK_SIGNAL, entity: "", dimension: source, value: 1 });
			(written[source] ??= []).push(at);
		}
	}
	// A database without the engine's tables (its migration has not run) is
	// left alone for a while rather than read again every run.
	if ((await io.insert(SERIES_TABLE, rows)) === "missing") {
		missingTables.set(tenantId, now);
		return { tenantId, status: "no_tables" };
	}

	// Templates from a sample of the latest bucket's error logs.
	let templateDetections: Detection[] = [];
	let templatesRead = false;
	if (logs) {
		try {
			const samples = await read(logSamplesQuery({ from: latest, to: window.to }));
			const templates = await collectTemplates(io, samples, latest);
			templateDetections = templates.detections;
			await io.insert(TEMPLATES_TABLE, templates.rows);
			templatesRead = true;
		} catch (err) {
			if (isOverload(err)) throw err;
			partial = true;
		}
	}

	// 2. Judge, from the compact series only.
	const hours = Array.from(new Set(Array.from({ length: DRIFT_BUCKETS }, (_, i) => new Date(latest - i * BUCKET_MS).getUTCHours())));
	const historyRows = await read(
		historyQuery({
			since: latest - SEASONAL_DAYS * 24 * 60 * 60_000,
			until: window.to,
			recentFrom: latest - 24 * 60 * 60_000,
			hours,
			signals: BEHAVIOR_SIGNALS.filter((s) => SIGNAL_SPECS[s].category === "observability" || securityRead),
		})
	);
	const { series, ticks } = historyFrom(historyRows);
	mergeCollected(series, rows);
	const allTicks: Ticks = {};
	for (const key of ["", ...BEHAVIOR_SOURCES] as const) allTicks[key] = Array.from(new Set([...(ticks[key] ?? []), ...(written[key] ?? [])]));
	const z = SENSITIVITY_Z[settings.sensitivity];
	const { detections, judged } = judge({ history: series, ticks: allTicks, target: latest, z, horizonMinutes: settings.predictionHorizonMinutes, security: securityRead });
	if (templatesRead) judged.add(ALL_OF("log_pattern"));
	detections.push(...templateDetections);

	// 3. Explain: only when there is something to explain.
	if (detections.length) {
		const since = new Date(latest - CORRELATION_WINDOW_MS);
		const [changes, releases] = await Promise.all([
			deps.changes(tenant, since, new Date(now)).catch(() => [] as ChangeEvent[]),
			read(releasesQuery(now)).catch(() => [] as Row[]),
		]);
		const deploys = deploysFrom(releases.map((r) => ({ entity: str(r.entity), release: str(r.release), firstAt: num(r.first) * 1000 })), since.getTime());
		const all = [...changes, ...deploys];
		for (const d of detections) d.evidence.correlatedChange = correlateChange(d.at, d.entity, all);
	}

	// 4. Record and alert.
	const place = { organisationId: tenant.organisationId, projectId: tenant.projectId, databaseConfigId: tenantId };
	const stored = await deps.stored(tenantId);
	const plan = planFindings(stored, detections, judged, settings, now);
	const ids = await deps.apply(place, plan, new Date(now));
	let alerts = 0;
	for (const alert of plan.alert) {
		const id = ids.get(alert.key);
		if (!id) continue;
		const d = alert.detection;
		const view = { kind: d.kind, signal: d.signal as BehaviorSignal, entity: d.entity, dimension: d.dimension, value: d.value, evidence: d.evidence };
		await deps.emit({
			...place,
			kind: "behavior.finding",
			severity: alert.severity,
			title: findingTitle(view),
			body: findingSummary(view),
			link: `/telemetry/behavior?finding=${encodeURIComponent(id)}`,
			dedupeKey: `behavior:${dedupePart(tenantId)}:${alert.key}`.slice(0, 256),
			dedupeWindowMinutes: settings.cooldownMinutes,
			occurredAt: new Date(d.at),
			attributes: {
				app: d.entity,
				signal: d.signal,
				findingKind: d.kind,
				value: d.value,
				...(d.evidence.expected !== undefined ? { expected: d.evidence.expected } : {}),
				...(d.evidence.etaMinutes !== undefined ? { etaMinutes: d.evidence.etaMinutes } : {}),
				...(d.evidence.correlatedChange ? { changeKind: d.evidence.correlatedChange.kind, change: d.evidence.correlatedChange.label } : {}),
			},
		});
		await deps.markAlerted(tenantId, id, alert.severity, new Date(now));
		alerts++;
	}
	return {
		tenantId,
		status: "ok",
		buckets: window.buckets,
		series: series.size,
		detections: detections.length,
		created: plan.create.length + plan.reopen.length,
		resolved: plan.resolve.length,
		alerts,
		partial,
	};
}

// --------------------------------------------------------------- the run

let running = false;
/** The last tenant the previous run reached (this process). */
let resumeAfter: string | null = null;

/** Where in the sorted tenant list this run starts. */
export function startOffset(tenants: { id: string }[], now: number): number {
	if (!tenants.length) return 0;
	if (resumeAfter !== null) {
		const next = tenants.findIndex((t) => t.id > resumeAfter!);
		return next < 0 ? 0 : next;
	}
	return (Math.floor(now / BUCKET_MS) * RUN_LIMITS.tenantsPerRun) % tenants.length;
}

export type RunSummary = {
	skipped?: "running";
	tenants: number;
	processed: number;
	idle: number;
	skippedTenants: number;
	disabledOrganisations: number;
	/** Tenants left out because their organisation does not hold Observability. */
	skippedOrganisationModules: number;
	detections: number;
	alerts: number;
	outOfTime: boolean;
};

function withTimeout<T>(work: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			controller.abort(new Error("timeout"));
			reject(new Error("timeout"));
		}, ms);
	});
	return Promise.race([work(controller.signal), timeout]).finally(() => {
		clearTimeout(timer);
		controller.abort();
	});
}

export async function runBehaviorForAll(deps: BehaviorDeps): Promise<RunSummary> {
	const summary: RunSummary = { tenants: 0, processed: 0, idle: 0, skippedTenants: 0, disabledOrganisations: 0, skippedOrganisationModules: 0, detections: 0, alerts: 0, outOfTime: false };
	if (running) return { ...summary, skipped: "running" };
	running = true;
	try {
		const started = deps.clock();
		const tenants = (await deps.tenants()).filter((t) => isValidTenantId(t.id) && t.organisationId && t.projectId).sort((a, b) => a.id.localeCompare(b.id));
		summary.tenants = tenants.length;
		if (!tenants.length) return summary;
		const settings = await deps.settings(Array.from(new Set(tenants.map((t) => t.organisationId))));
		summary.disabledOrganisations = Array.from(settings.values()).filter((s) => !s.enabled).length;
		// Each run starts after the last tenant the previous run reached, so a
		// run cut short by its cap or its time budget is followed by the next
		// batch, not the same one. A fresh process starts at a batch offset
		// of the clock, so a restart does not always begin at the first tenant.
		const offset = startOffset(tenants, started);
		const ordered = [...tenants.slice(offset), ...tenants.slice(0, offset)].slice(0, RUN_LIMITS.tenantsPerRun);
		const modules = new Map<string, Promise<boolean>>();
		const holds = (organisationId: string, module: "observability" | "security") => {
			const key = `${organisationId}\u0000${module}`;
			if (!modules.has(key)) modules.set(key, deps.allowsModule(organisationId, module).catch(() => module === "observability"));
			return modules.get(key)!;
		};
		for (const tenant of ordered) {
			if (deps.clock() - started >= RUN_LIMITS.timeBudgetMs) {
				summary.outOfTime = true;
				break;
			}
			resumeAfter = tenant.id;
			const orgSettings = settings.get(tenant.organisationId);
			if (!orgSettings?.enabled) continue;
			// SHIELD: product modules — the engine is Observability's; its security signals are Security's.
			if (!(await holds(tenant.organisationId, "observability"))) {
				summary.skippedOrganisationModules++;
				continue;
			}
			const missingSince = missingTables.get(tenant.id);
			if (missingSince && deps.clock() - missingSince < RUN_LIMITS.missingTablesBackoffMs) continue;
			const allowsSecurity = await holds(tenant.organisationId, "security");
			try {
				const outcome = await withTimeout((signal) => runTenant(tenant, orgSettings, allowsSecurity, deps, signal), RUN_LIMITS.tenantTimeoutMs);
				if (outcome.status === "ok") {
					summary.processed++;
					summary.detections += outcome.detections;
					summary.alerts += outcome.alerts;
				} else if (outcome.status === "idle") summary.idle++;
				else summary.skippedTenants++;
			} catch (err) {
				summary.skippedTenants++;
				const reason = isOverload(err) ? "overload" : err instanceof Error && err.message === "timeout" ? "timeout" : "error";
				// The kind only: a driver message can carry a host or a query.
				consoleLog(`Behavior engine: skipped ${tenant.id} this run (${reason})`);
			}
		}
		return summary;
	} finally {
		running = false;
	}
}
