import { conditionMatches } from "@/lib/platform/rule-engine/operators";
import { absenceQuery, bucketQuery, eventsQuery, firstSeenQuery, followersQuery, usedModelsQuery, type PriceRow, type QueryContext, type SequenceAnchor } from "./query";
import { passesMasking } from "@/lib/platform/masking/contract";
import { signalByKey, type SignalDefinition } from "./signals";
import {
	LIMITS,
	isMeasured,
	signalsOf,
	type AbsenceDefinition,
	type BaselineDefinition,
	type Comparator,
	type DetectionDefinition,
	type DetectionMatch,
	type Dimension,
	type Filter,
	type FirstSeenDefinition,
	type SequenceDefinition,
	type ThresholdDefinition,
} from "./types";

// SHIELD: how each kind of detection decides what matched.
//
// The decisions are pure functions over rows — the rows a ClickHouse query
// returned, or the same shape worked out in memory from PostgreSQL rows — so
// each kind is tested on fixtures without a database. `evaluateDefinition`
// ties them to a reader, which the scheduler and the preview give the live
// one and the tests a fake.

type Num = number | string | null | undefined;
const num = (v: Num) => {
	const n = Number(v);
	return Number.isFinite(n) ? n : 0;
};
const iso = (msValue: Num) => {
	const n = Number(msValue);
	return Number.isFinite(n) && n > 0 ? new Date(n).toISOString() : null;
};
const SEP = "\u0001";

/** One row of a bucketed query: the aggregate of group `g` in bucket `b` (0 = newest). */
export type BucketRow = { g: string; b: Num; v: Num; n: Num; first_ms: Num; last_ms: Num };
export type FirstSeenRow = { g: string; val: string; first_ms: Num; last_ms: Num; n: Num };
export type AbsenceRow = { g: string; first_ms: Num; last_ms: Num; n: Num };
export type StepRow = { s: string; at_ms: Num };

/** An event from a PostgreSQL signal, in the shape the in-memory evaluation reads. */
export type EventRow = {
	at: number;
	fields: Record<string, string | number | boolean>;
	dims: Partial<Record<Dimension, string>>;
	measures?: Record<string, number>;
};

export function compare(value: number, comparator: Comparator, against: number): boolean {
	switch (comparator) {
		case "gt":
			return value > against;
		case "gte":
			return value >= against;
		case "lt":
			return value < against;
		case "lte":
			return value <= against;
	}
}

type Bucketing = { end: Date; windowMinutes: number; evalBuckets: number };

function bucketWindow(end: Date, windowMinutes: number, b: number) {
	const windowMs = windowMinutes * 60_000;
	const windowEnd = end.getTime() - b * windowMs;
	return { windowStart: new Date(windowEnd - windowMs).toISOString(), windowEnd: new Date(windowEnd).toISOString() };
}

const partsOf = (dimension: Dimension | null, value: string) => (dimension ? [{ dimension, value }] : []);

/** Worst first: the highest values, or for "below" the lowest. */
function rank(matches: DetectionMatch[], ascending = false) {
	return matches.sort((a, b) => (ascending ? a.value - b.value : b.value - a.value) || (b.windowEnd > a.windowEnd ? 1 : -1));
}

export function thresholdMatches(def: ThresholdDefinition, rows: BucketRow[], plan: Bucketing): DetectionMatch[] {
	const out: DetectionMatch[] = [];
	for (const row of rows) {
		const b = num(row.b);
		if (b < 0 || b >= plan.evalBuckets) continue;
		const value = num(row.v);
		if (!compare(value, def.comparator, def.value)) continue;
		out.push({
			groupKey: `${row.g ?? ""}`,
			parts: partsOf(def.groupBy, row.g),
			value,
			threshold: def.value,
			count: num(row.n),
			firstAt: iso(row.first_ms),
			lastAt: iso(row.last_ms),
			...bucketWindow(plan.end, plan.windowMinutes, b),
		});
	}
	return rank(out, def.comparator === "lt" || def.comparator === "lte");
}

/** The floor under a baseline's spread, so a flat history does not make every rise infinite. */
export function spreadFloor(mean: number) {
	return Math.max(Math.abs(mean) * 0.1, 1e-6);
}

export type BaselineStats = { mean: number; stddev: number; samples: number; nonZero: number };

export function baselineStats(history: number[]): BaselineStats {
	const samples = history.length;
	if (!samples) return { mean: 0, stddev: 0, samples: 0, nonZero: 0 };
	const mean = history.reduce((a, v) => a + v, 0) / samples;
	const variance = history.reduce((a, v) => a + (v - mean) ** 2, 0) / samples;
	return { mean, stddev: Math.sqrt(variance), samples, nonZero: history.filter((v) => v > 0).length };
}

/** How far the current value is from its history, by the rule's method. */
export function baselineScore(method: BaselineDefinition["method"], current: number, stats: BaselineStats): number {
	if (method === "ratio") return current / Math.max(stats.mean, 1e-9);
	return (current - stats.mean) / Math.max(stats.stddev, spreadFloor(stats.mean));
}

export type BaselinePlan = Bucketing & { historyBuckets: number; stride: number };

/**
 * Baseline: each evaluated bucket against the same group's earlier buckets
 * (every `stride`th one with seasonality). A bucket with no row is zero. It
 * fires when the value is at least the volume floor, above the mean, and the
 * score reaches the threshold — and only with enough history to call it a
 * norm: at least three earlier buckets with something in them, or every one
 * when there are fewer.
 */
export function baselineMatches(def: BaselineDefinition, rows: BucketRow[], plan: BaselinePlan): DetectionMatch[] {
	const byGroup = new Map<string, Map<number, BucketRow>>();
	for (const row of rows) {
		const key = `${row.g ?? ""}`;
		const buckets = byGroup.get(key) ?? new Map<number, BucketRow>();
		buckets.set(num(row.b), row);
		byGroup.set(key, buckets);
	}
	const stride = Math.max(1, Math.floor(plan.stride));
	const steps = Math.floor(plan.historyBuckets / stride);
	const out: DetectionMatch[] = [];
	for (const [g, buckets] of Array.from(byGroup.entries())) {
		for (let e = 0; e < plan.evalBuckets; e++) {
			const row = buckets.get(e);
			if (!row) continue;
			const current = num(row.v);
			if (current < def.minVolume) continue;
			const history: number[] = [];
			for (let k = 1; k <= steps; k++) history.push(num(buckets.get(e + k * stride)?.v));
			const stats = baselineStats(history);
			if (!stats.samples || stats.nonZero < Math.min(3, stats.samples)) continue;
			if (current <= stats.mean) continue;
			const score = baselineScore(def.method, current, stats);
			if (score < def.threshold) continue;
			out.push({
				groupKey: g,
				parts: partsOf(def.groupBy, g),
				value: current,
				threshold: def.threshold,
				baseline: { mean: round(stats.mean), stddev: round(stats.stddev), score: round(score) },
				count: num(row.n),
				firstAt: iso(row.first_ms),
				lastAt: iso(row.last_ms),
				...bucketWindow(plan.end, plan.windowMinutes, e),
			});
		}
	}
	return out.sort((a, b) => (b.baseline?.score ?? 0) - (a.baseline?.score ?? 0));
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Sequence: per subject, each A paired with the first B at or after it and
 * within the time. A subject matches when a pair completes (B) inside the
 * window; one match per subject, counting its pairs.
 */
export function sequenceMatches(def: SequenceDefinition, first: StepRow[], then: StepRow[], windowStart: Date, end: Date): DetectionMatch[] {
	const within = def.withinMinutes * 60_000;
	const bySubject = (rows: StepRow[]) => {
		const map = new Map<string, number[]>();
		for (const r of rows) {
			if (!r.s) continue;
			const list = map.get(r.s) ?? [];
			list.push(num(r.at_ms));
			map.set(r.s, list);
		}
		map.forEach((list) => list.sort((a, b) => a - b));
		return map;
	};
	const as = bySubject(first);
	const bs = bySubject(then);
	const from = windowStart.getTime();
	const to = end.getTime();
	const out: DetectionMatch[] = [];
	for (const [subject, aTimes] of Array.from(as.entries())) {
		const bTimes = bs.get(subject);
		if (!bTimes?.length) continue;
		let pairs = 0;
		let firstA: number | null = null;
		let lastB: number | null = null;
		let j = 0;
		// SHIELD: detections from logs — with thenCount, an A pairs only when at
		// least that many B (inside the window) follow it within the time.
		const need = Math.max(1, Math.floor(def.thenCount ?? 1));
		for (const a of aTimes) {
			while (j < bTimes.length && bTimes[j] < a) j++;
			if (j >= bTimes.length) break;
			if (need > 1) {
				let k = j;
				let followed = 0;
				let last: number | null = null;
				while (k < bTimes.length && bTimes[k] - a <= within) {
					if (bTimes[k] >= from && bTimes[k] < to) {
						followed += 1;
						last = bTimes[k];
					}
					k++;
				}
				if (followed < need || last === null) continue;
				pairs += 1;
				firstA = firstA === null ? a : Math.min(firstA, a);
				lastB = lastB === null ? last : Math.max(lastB, last);
				continue;
			}
			const b = bTimes[j];
			if (b - a > within || b < from || b >= to) continue;
			pairs += 1;
			firstA = firstA === null ? a : Math.min(firstA, a);
			lastB = lastB === null ? b : Math.max(lastB, b);
		}
		if (!pairs) continue;
		out.push({
			groupKey: subject,
			parts: [{ dimension: def.subject, value: subject }],
			value: pairs,
			count: pairs,
			firstAt: iso(firstA),
			lastAt: iso(lastB),
			windowStart: windowStart.toISOString(),
			windowEnd: end.toISOString(),
		});
	}
	return out.sort((a, b) => b.value - a.value);
}

export function firstSeenMatches(def: FirstSeenDefinition, rows: FirstSeenRow[], windowStart: Date, end: Date): DetectionMatch[] {
	const from = windowStart.getTime();
	return rows
		.filter((r) => r.val && num(r.first_ms) >= from && (!def.groupBy || r.g))
		.map((r) => ({
			groupKey: def.groupBy ? `${r.g}${SEP}${r.val}` : r.val,
			parts: [...partsOf(def.groupBy, r.g), { dimension: def.field, value: r.val }],
			value: 1,
			count: num(r.n),
			firstAt: iso(r.first_ms),
			lastAt: iso(r.last_ms),
			windowStart: windowStart.toISOString(),
			windowEnd: end.toISOString(),
		}))
		.sort((a, b) => (a.firstAt || "").localeCompare(b.firstAt || ""));
}

export function absenceMatches(def: AbsenceDefinition, rows: AbsenceRow[], end: Date): DetectionMatch[] {
	const silentStart = end.getTime() - def.silentMinutes * 60_000;
	return rows
		.filter((r) => num(r.last_ms) < silentStart && (!def.groupBy || r.g))
		.map((r) => ({
			groupKey: `${r.g ?? ""}`,
			parts: partsOf(def.groupBy, r.g),
			value: 1,
			count: num(r.n),
			firstAt: iso(r.first_ms),
			lastAt: iso(r.last_ms),
			windowStart: new Date(silentStart).toISOString(),
			windowEnd: end.toISOString(),
		}))
		.sort((a, b) => (a.lastAt || "").localeCompare(b.lastAt || ""));
}

// ------------------------------------------------- in memory, for PostgreSQL

export function filterEvents(rows: EventRow[], signal: SignalDefinition, filters: Filter[]): EventRow[] {
	return rows.filter((row) =>
		filters.every((f) => {
			const field = signal.fields[f.field];
			return !!field && conditionMatches(row.fields[f.field], field.type, f.operator, f.value);
		})
	);
}

const inRange = (row: EventRow, start: number, end: number) => row.at >= start && row.at < end;

/** SHIELD: the q-th percentile of `values` by linear interpolation, as ClickHouse's quantile estimates it; 0 for none. */
export function percentile(values: number[], q: number): number {
	if (!values.length) return 0;
	const sorted = [...values].sort((a, b) => a - b);
	const at = (sorted.length - 1) * q;
	const lo = Math.floor(at);
	const hi = Math.ceil(at);
	return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

/** What bucketQuery returns, worked out from events. */
export function bucketRowsFromEvents(def: ThresholdDefinition | BaselineDefinition, rows: EventRow[], end: Date, windowMinutes: number, totalBuckets: number): BucketRow[] {
	const windowMs = windowMinutes * 60_000;
	const to = end.getTime();
	const from = to - totalBuckets * windowMs;
	const cells = new Map<string, { g: string; b: number; n: number; sum: number; samples: number[]; values: Set<string>; first: number; last: number }>();
	for (const row of rows) {
		if (!inRange(row, from, to)) continue;
		const g = def.groupBy ? row.dims[def.groupBy] || "" : "";
		if (def.groupBy && !g) continue;
		const b = Math.floor((to - row.at - 1) / windowMs);
		const key = `${g}${SEP}${b}`;
		const cell = cells.get(key) ?? { g, b, n: 0, sum: 0, samples: [] as number[], values: new Set<string>(), first: row.at, last: row.at };
		cell.n += 1;
		if (def.aggregate.fn === "sum" || def.aggregate.fn === "avg") cell.sum += row.measures?.[def.aggregate.measure || ""] ?? 0;
		if (def.aggregate.fn === "p95") cell.samples.push(row.measures?.[def.aggregate.measure || ""] ?? 0);
		if (def.aggregate.fn === "distinct") {
			const v = row.dims[def.aggregate.dimension as Dimension];
			if (v) cell.values.add(v);
		}
		cell.first = Math.min(cell.first, row.at);
		cell.last = Math.max(cell.last, row.at);
		cells.set(key, cell);
	}
	return Array.from(cells.values()).map((c) => ({
		g: c.g,
		b: c.b,
		v:
			def.aggregate.fn === "sum"
				? c.sum
				: def.aggregate.fn === "avg"
					? c.sum / Math.max(1, c.n)
					: def.aggregate.fn === "p95"
						? percentile(c.samples, 0.95)
						: def.aggregate.fn === "distinct"
							? c.values.size
							: def.aggregate.fn === "rate"
								? c.n / Math.max(1, windowMinutes)
								: c.n,
		n: c.n,
		first_ms: c.first,
		last_ms: c.last,
	}));
}

export function firstSeenRowsFromEvents(def: FirstSeenDefinition, rows: EventRow[], windowStart: Date, end: Date): FirstSeenRow[] {
	const from = windowStart.getTime() - def.lookbackDays * 86_400_000;
	const to = end.getTime();
	const seen = new Map<string, FirstSeenRow & { first: number; last: number }>();
	for (const row of rows) {
		if (!inRange(row, from, to)) continue;
		const g = def.groupBy ? row.dims[def.groupBy] || "" : "";
		const val = row.dims[def.field] || "";
		if (!val || (def.groupBy && !g)) continue;
		const key = `${g}${SEP}${val}`;
		const cell = seen.get(key) ?? { g, val, first_ms: 0, last_ms: 0, n: 0, first: row.at, last: row.at };
		cell.n = num(cell.n) + 1;
		cell.first = Math.min(cell.first, row.at);
		cell.last = Math.max(cell.last, row.at);
		seen.set(key, cell);
	}
	return Array.from(seen.values()).map((c) => ({ g: c.g, val: c.val, first_ms: c.first, last_ms: c.last, n: c.n }));
}

export function absenceRowsFromEvents(def: AbsenceDefinition, rows: EventRow[], activeStart: Date, end: Date): AbsenceRow[] {
	const from = activeStart.getTime();
	const to = end.getTime();
	const groups = new Map<string, { first: number; last: number; n: number }>();
	for (const row of rows) {
		if (!inRange(row, from, to)) continue;
		const g = def.groupBy ? row.dims[def.groupBy] || "" : "";
		if (def.groupBy && !g) continue;
		const cell = groups.get(g) ?? { first: row.at, last: row.at, n: 0 };
		cell.n += 1;
		cell.first = Math.min(cell.first, row.at);
		cell.last = Math.max(cell.last, row.at);
		groups.set(g, cell);
	}
	return Array.from(groups.entries()).map(([g, c]) => ({ g, first_ms: c.first, last_ms: c.last, n: c.n }));
}

export function stepRowsFromEvents(rows: EventRow[], subject: Dimension, start: Date, end: Date): StepRow[] {
	return rows
		.filter((r) => inRange(r, start.getTime(), end.getTime()) && r.dims[subject])
		.sort((a, b) => a.at - b.at)
		.slice(0, LIMITS.maxEventRows)
		.map((r) => ({ s: r.dims[subject] as string, at_ms: r.at }));
}

// ------------------------------------------------------------- orchestration

/** Where an evaluation reads from. The scheduler and preview pass the live one. */
export type DetectionReader = {
	/** Runs a query the builders made, for one tenant; refuses a shared table read without its predicate. */
	query(sql: string, signal: SignalDefinition, tenantId: string): Promise<Record<string, unknown>[]>;
	/** A PostgreSQL signal's events in [start, end), at most LIMITS.maxEventRows. */
	events(signal: SignalDefinition, tenantId: string, start: Date, end: Date): Promise<EventRow[]>;
	/** Prices for the models named, from the tenant's price table. */
	prices(tenantId: string, models: string[]): Promise<PriceRow[]>;
};

export type EvaluateOptions = {
	end: Date;
	/** Preview: evaluate every window in this many minutes back, not only the latest. */
	rangeMinutes?: number;
};

export type Evaluation = { matches: DetectionMatch[]; truncated: boolean; unavailable: string[] };

export class DetectionRangeError extends Error {}

const MISSING_TABLE = /UNKNOWN_TABLE|doesn't exist|does not exist|Unknown table/i;
export const isMissingTable = (err: unknown) => MISSING_TABLE.test(err instanceof Error ? err.message : String(err));

function needSignal(key: string): SignalDefinition {
	const signal = signalByKey(key);
	if (!signal) throw new Error("A detection named a signal that is not in the catalog.");
	return signal;
}

const usesCost = (def: DetectionDefinition) =>
	(def.kind === "threshold" || def.kind === "baseline") && def.signal === "usage" && isMeasured(def.aggregate.fn) && def.aggregate.measure === "cost_usd";

async function context(def: DetectionDefinition, signal: SignalDefinition, tenantId: string, start: Date, end: Date, reader: DetectionReader): Promise<QueryContext> {
	if (!usesCost(def)) return { tenantId };
	const rows = await reader.query(usedModelsQuery(signal, { tenantId }, start, end), signal, tenantId);
	const models = rows.map((r) => String(r.model ?? "")).filter(Boolean);
	return { tenantId, prices: models.length ? await reader.prices(tenantId, models) : [] };
}

/** Plans the buckets a threshold or baseline reads: how many are evaluated, and how much history is behind them. */
export function planBuckets(def: ThresholdDefinition | BaselineDefinition, end: Date, rangeMinutes?: number) {
	const evalBuckets = Math.max(1, Math.ceil((rangeMinutes ?? def.windowMinutes) / def.windowMinutes));
	const historyBuckets = def.kind === "baseline" ? Math.floor((def.historyDays * 1440) / def.windowMinutes) : 0;
	const stride = def.kind === "baseline" && def.seasonality === "hour_of_week" ? (7 * 1440) / def.windowMinutes : 1;
	const totalBuckets = evalBuckets + historyBuckets;
	if (rangeMinutes !== undefined && totalBuckets > LIMITS.maxPreviewBuckets) throw new DetectionRangeError("range_too_long");
	return { end, windowMinutes: def.windowMinutes, evalBuckets, historyBuckets, stride, totalBuckets };
}

/**
 * SHIELD: detections from logs — over a signal whose dimensions may be
 * unmasked telemetry, a match naming a value the masking contract would mask
 * (a credential, an opaque token, a mask) is dropped: such a value is never
 * shown, previewed or stored on an alert.
 */
export function contractSafe(matches: DetectionMatch[], def: DetectionDefinition): DetectionMatch[] {
	if (!signalsOf(def).some((key) => signalByKey(key)?.maskDimensions)) return matches;
	return matches.filter((m) => m.parts.every((part) => passesMasking(part.value)));
}

function cap(matches: DetectionMatch[], def: DetectionDefinition): Evaluation {
	const safe = contractSafe(matches, def);
	return { matches: safe.slice(0, LIMITS.maxGroups), truncated: safe.length > LIMITS.maxGroups, unavailable: [] };
}

export type FollowerRow = { s: string; a_ms: Num; n: Num; last_ms: Num };

/**
 * SHIELD: detections from logs — the anchors a counted sequence reads: each
 * subject's A in reach of the window, newest first, at most
 * LIMITS.maxSequenceAnchors; `truncated` when there were more (or the A
 * step itself hit its row limit).
 */
export function sequenceAnchors(rows: StepRow[], from: number, to: number): { anchors: SequenceAnchor[]; truncated: boolean } {
	const seen = new Set<string>();
	const all: SequenceAnchor[] = [];
	for (const r of rows) {
		const at = num(r.at_ms);
		if (!r.s || at < from || at >= to) continue;
		const key = `${r.s}${SEP}${at}`;
		if (seen.has(key)) continue;
		seen.add(key);
		all.push({ s: String(r.s), at_ms: at });
	}
	all.sort((a, b) => b.at_ms - a.at_ms);
	return { anchors: all.slice(0, LIMITS.maxSequenceAnchors), truncated: all.length > LIMITS.maxSequenceAnchors || rows.length >= LIMITS.maxEventRows };
}

/** SHIELD: detections from logs — a subject matches when at least thenCount B followed one of its A. */
export function countedSequenceMatches(def: SequenceDefinition, rows: FollowerRow[], windowStart: Date, end: Date): DetectionMatch[] {
	const need = Math.max(1, Math.floor(def.thenCount ?? 1));
	const bySubject = new Map<string, { pairs: number; firstA: number; lastB: number }>();
	for (const r of rows) {
		if (!r.s || num(r.n) < need) continue;
		const cell = bySubject.get(r.s) ?? { pairs: 0, firstA: Infinity, lastB: 0 };
		cell.pairs += 1;
		cell.firstA = Math.min(cell.firstA, num(r.a_ms));
		cell.lastB = Math.max(cell.lastB, num(r.last_ms));
		bySubject.set(r.s, cell);
	}
	return Array.from(bySubject.entries())
		.map(([subject, c]) => ({
			groupKey: subject,
			parts: [{ dimension: def.subject, value: subject }],
			value: c.pairs,
			count: c.pairs,
			firstAt: iso(c.firstA),
			lastAt: iso(c.lastB),
			windowStart: windowStart.toISOString(),
			windowEnd: end.toISOString(),
		}))
		.sort((a, b) => b.value - a.value);
}

/**
 * Evaluates one definition for one tenant as of `end`. With `rangeMinutes`
 * (a preview), every window in the range is evaluated and nothing else
 * changes: the same queries, the same decisions, more buckets.
 */
export async function evaluateDefinition(def: DetectionDefinition, tenantId: string, options: EvaluateOptions, reader: DetectionReader): Promise<Evaluation> {
	const { end, rangeMinutes } = options;
	try {
		return await evaluate(def, tenantId, end, rangeMinutes, reader);
	} catch (err) {
		if (err instanceof DetectionRangeError || !isMissingTable(err)) throw err;
		const signals = def.kind === "sequence" ? [def.first.signal, def.then.signal] : [def.signal];
		return { matches: [], truncated: false, unavailable: Array.from(new Set(signals)) };
	}
}

async function evaluate(def: DetectionDefinition, tenantId: string, end: Date, rangeMinutes: number | undefined, reader: DetectionReader): Promise<Evaluation> {
	if (def.kind === "sequence") {
		const windowStart = new Date(end.getTime() - (rangeMinutes ?? def.windowMinutes) * 60_000);
		const aStart = new Date(windowStart.getTime() - def.withinMinutes * 60_000);
		const read = async (step: SequenceDefinition["first"], start: Date): Promise<StepRow[]> => {
			const signal = needSignal(step.signal);
			if (signal.backend === "postgres") {
				return stepRowsFromEvents(filterEvents(await reader.events(signal, tenantId, start, end), signal, step.filters), def.subject, start, end);
			}
			return (await reader.query(eventsQuery(signal, def.subject, step.filters, { tenantId }, start, end), signal, tenantId)) as StepRow[];
		};
		// SHIELD: detections from logs — several B after each A, over a ClickHouse
		// B: counted per anchor in the query, never from a capped list of events.
		const thenSignal = needSignal(def.then.signal);
		if ((def.thenCount ?? 1) > 1 && thenSignal.backend === "clickhouse") {
			const { anchors, truncated } = sequenceAnchors(await read(def.first, aStart), aStart.getTime(), end.getTime());
			if (!anchors.length) return cap([], def);
			const rows = (await reader.query(followersQuery(thenSignal, def.subject, def.then.filters, { tenantId }, anchors, def.withinMinutes, windowStart, end), thenSignal, tenantId)) as FollowerRow[];
			const result = cap(countedSequenceMatches(def, rows, windowStart, end), def);
			return truncated ? { ...result, truncated: true } : result;
		}
		const [first, then] = await Promise.all([read(def.first, aStart), read(def.then, windowStart)]);
		return cap(sequenceMatches(def, first, then, windowStart, end), def);
	}

	const signal = needSignal(def.signal);

	if (def.kind === "first_seen") {
		const windowStart = new Date(end.getTime() - (rangeMinutes ?? def.windowMinutes) * 60_000);
		if (signal.backend === "postgres") {
			const lookbackStart = new Date(windowStart.getTime() - def.lookbackDays * 86_400_000);
			const events = filterEvents(await reader.events(signal, tenantId, lookbackStart, end), signal, def.filters);
			return cap(firstSeenMatches(def, firstSeenRowsFromEvents(def, events, windowStart, end), windowStart, end), def);
		}
		const rows = (await reader.query(firstSeenQuery(def, signal, { tenantId }, windowStart, end), signal, tenantId)) as FirstSeenRow[];
		return cap(firstSeenMatches(def, rows, windowStart, end), def);
	}

	if (def.kind === "absence") {
		const activeStart = new Date(end.getTime() - def.silentMinutes * 60_000 - def.expectedDays * 86_400_000 - (rangeMinutes ?? 0) * 60_000);
		if (signal.backend === "postgres") {
			const events = filterEvents(await reader.events(signal, tenantId, activeStart, end), signal, def.filters);
			return cap(absenceMatches(def, absenceRowsFromEvents(def, events, activeStart, end), end), def);
		}
		const rows = (await reader.query(absenceQuery(def, signal, { tenantId }, activeStart, end), signal, tenantId)) as AbsenceRow[];
		return cap(absenceMatches(def, rows, end), def);
	}

	const plan = planBuckets(def, end, rangeMinutes);
	const start = new Date(end.getTime() - plan.totalBuckets * def.windowMinutes * 60_000);
	let rows: BucketRow[];
	if (signal.backend === "postgres") {
		const events = filterEvents(await reader.events(signal, tenantId, start, end), signal, def.filters);
		rows = bucketRowsFromEvents(def, events, end, def.windowMinutes, plan.totalBuckets);
	} else {
		const ctx = await context(def, signal, tenantId, start, end, reader);
		rows = (await reader.query(bucketQuery(def, signal, ctx, plan), signal, tenantId)) as BucketRow[];
	}
	return cap(def.kind === "threshold" ? thresholdMatches(def, rows, plan) : baselineMatches(def, rows, plan), def);
}
