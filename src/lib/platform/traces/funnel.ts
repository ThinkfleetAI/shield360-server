// SHIELD: trace funnels — ordered span filters over a time window: how many
// traces reach each step, how many drop off after it, the time from one step
// to the next (p50/p95) and a few example traces per drop-off.
//
// One ClickHouse query per funnel, not one per step: an inner GROUP BY
// TraceId collects, per trace, the start times of the spans that match each
// step (at most FUNNEL_LIMITS.spansPerStep each); the middle SELECT finds the
// step times in order (step k is the first matching span at or after step
// k-1's); the outer SELECT counts and takes quantiles. Bounded:
//
// - the window is at most FUNNEL_LIMITS.maxWindowMs (7 days);
// - windows over 6 hours read a deterministic sample of traces
//   (cityHash64(TraceId) % N = 0), and the result says which, so a large
//   window costs about what a small one does;
// - at most FUNNEL_LIMITS.maxTraces traces enter the funnel (LIMIT on the
//   GROUP BY, which ClickHouse stops at);
// - max_execution_time and the row/memory limits are passed as settings;
// - every value from the request is a bound parameter, never SQL text.
//
// Step math (conversion, drop-off) is pure and shared with the tests.

export const FUNNEL_LIMITS = Object.freeze({
	minSteps: 2,
	maxSteps: 8,
	maxConditions: 5,
	maxValue: 200,
	maxName: 80,
	maxWindowMs: 7 * 86_400_000,
	maxTraces: 100_000,
	spansPerStep: 50,
	examples: 5,
	maxExecutionSeconds: 20,
	maxSaved: 50,
});

export const FUNNEL_ATTR_OPS = ["equals", "not_equals", "contains", "exists"] as const;
export type FunnelAttrOp = (typeof FUNNEL_ATTR_OPS)[number];
export const FUNNEL_STATUSES = ["any", "ok", "error"] as const;
export type FunnelStatus = (typeof FUNNEL_STATUSES)[number];

export type FunnelStep = {
	name: string;
	/** service.name; empty is any. */
	service: string;
	/** Span name; empty is any. */
	operation: string;
	attributes: { key: string; op: FunnelAttrOp; value: string }[];
	status: FunnelStatus;
};

export type FunnelDefinition = { steps: FunnelStep[] };

export class FunnelInputError extends Error {
	constructor(readonly code: string, readonly step?: number) {
		super(code);
		this.name = "FunnelInputError";
	}
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const CONTROL = /[\u0000-\u001f\u007f]/;
const ATTR_KEY = /^[A-Za-z0-9_.\-/:]{1,120}$/;

function text(v: unknown, max: number, code: string, step?: number): string {
	if (v === undefined || v === null) return "";
	if (typeof v !== "string" || v.length > max || CONTROL.test(v)) throw new FunnelInputError(code, step);
	return v.trim();
}

/** A funnel's steps from a request body; throws FunnelInputError. */
export function parseFunnelDefinition(input: unknown): FunnelDefinition {
	if (!isObject(input) || !Array.isArray(input.steps)) throw new FunnelInputError("steps");
	const raw = input.steps as unknown[];
	if (raw.length < FUNNEL_LIMITS.minSteps || raw.length > FUNNEL_LIMITS.maxSteps) throw new FunnelInputError("steps");
	const steps = raw.map((s, i): FunnelStep => {
		if (!isObject(s)) throw new FunnelInputError("step", i);
		const name = text(s.name, FUNNEL_LIMITS.maxName, "name", i) || `Step ${i + 1}`;
		const service = text(s.service, FUNNEL_LIMITS.maxValue, "service", i);
		const operation = text(s.operation, FUNNEL_LIMITS.maxValue, "operation", i);
		const status = s.status === undefined ? "any" : (FUNNEL_STATUSES as readonly unknown[]).includes(s.status) ? (s.status as FunnelStatus) : null;
		if (!status) throw new FunnelInputError("status", i);
		const attrsRaw = s.attributes ?? [];
		if (!Array.isArray(attrsRaw) || attrsRaw.length > FUNNEL_LIMITS.maxConditions) throw new FunnelInputError("attributes", i);
		const attributes = attrsRaw.map((a) => {
			if (!isObject(a) || typeof a.key !== "string" || !ATTR_KEY.test(a.key)) throw new FunnelInputError("attribute_key", i);
			const op = a.op === undefined ? "equals" : (FUNNEL_ATTR_OPS as readonly unknown[]).includes(a.op) ? (a.op as FunnelAttrOp) : null;
			if (!op) throw new FunnelInputError("attribute_op", i);
			const value = text(a.value, FUNNEL_LIMITS.maxValue, "attribute_value", i);
			if (op !== "exists" && !value) throw new FunnelInputError("attribute_value", i);
			return { key: a.key, op, value: op === "exists" ? "" : value };
		});
		if (!service && !operation && !attributes.length && status === "any") throw new FunnelInputError("step_empty", i);
		return { name, service, operation, attributes, status };
	});
	return { steps };
}

/** A time window from a request: { start, end } (ISO or epoch ms) or { range: "1h" | "6h" | "24h" | "7d" }. */
export const FUNNEL_RANGES = { "1h": 3_600_000, "6h": 6 * 3_600_000, "24h": 86_400_000, "7d": 7 * 86_400_000 } as const;
export type FunnelRange = keyof typeof FUNNEL_RANGES;

export function parseFunnelWindow(input: unknown, now = Date.now()): { startMs: number; endMs: number } {
	const o = isObject(input) ? input : {};
	if (typeof o.range === "string") {
		const span = FUNNEL_RANGES[o.range as FunnelRange];
		if (!span) throw new FunnelInputError("window");
		return { startMs: now - span, endMs: now };
	}
	const at = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" ? Date.parse(v) : NaN);
	const startMs = at(o.start);
	const endMs = o.end === undefined ? now : at(o.end);
	if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) throw new FunnelInputError("window");
	if (endMs - startMs > FUNNEL_LIMITS.maxWindowMs) throw new FunnelInputError("window_too_long");
	if (endMs > now + 60_000) throw new FunnelInputError("window");
	return { startMs: Math.floor(startMs), endMs: Math.floor(endMs) };
}

/** 1 in N traces: 1 up to 6 hours, then 4 (a day), 16 (up to a week). */
export function sampleModulus(windowMs: number): number {
	if (windowMs <= 6 * 3_600_000) return 1;
	if (windowMs <= 86_400_000) return 4;
	return 16;
}

const ERROR_CODES = "('STATUS_CODE_ERROR', 'Error', 'ERROR')";

/** One step's condition, with its values bound under `s<i>_…` names. */
function stepCondition(step: FunnelStep, i: number, params: Record<string, unknown>): string {
	const parts: string[] = [];
	if (step.service) {
		params[`s${i}_service`] = step.service;
		parts.push(`ServiceName = {s${i}_service:String}`);
	}
	if (step.operation) {
		params[`s${i}_op`] = step.operation;
		parts.push(`SpanName = {s${i}_op:String}`);
	}
	if (step.status === "error") parts.push(`StatusCode IN ${ERROR_CODES}`);
	if (step.status === "ok") parts.push(`StatusCode NOT IN ${ERROR_CODES}`);
	step.attributes.forEach((a, k) => {
		const key = `s${i}_a${k}_k`;
		const val = `s${i}_a${k}_v`;
		params[key] = a.key;
		const attr = `SpanAttributes[{${key}:String}]`;
		if (a.op === "exists") parts.push(`mapContains(SpanAttributes, {${key}:String})`);
		else {
			params[val] = a.value;
			if (a.op === "equals") parts.push(`${attr} = {${val}:String}`);
			else if (a.op === "not_equals") parts.push(`${attr} != {${val}:String}`);
			else parts.push(`positionCaseInsensitive(${attr}, {${val}:String}) > 0`);
		}
	});
	return parts.length ? parts.map((p) => `(${p})`).join(" AND ") : "1";
}

export type FunnelQuery = { sql: string; params: Record<string, unknown>; sample: number; settings: Record<string, number | string> };

/** The one query a funnel runs. `table` is the scoped, qualified traces table (never from the request). */
export function buildFunnelQuery(def: FunnelDefinition, window: { startMs: number; endMs: number }, table: string): FunnelQuery {
	const params: Record<string, unknown> = { startMs: window.startMs, endMs: window.endMs };
	const n = def.steps.length;
	const conds = def.steps.map((s, i) => stepCondition(s, i, params));
	const sample = sampleModulus(window.endMs - window.startMs);
	const where = [
		"Timestamp >= fromUnixTimestamp64Milli({startMs:Int64})",
		"Timestamp < fromUnixTimestamp64Milli({endMs:Int64})",
		`(${conds.map((c) => `(${c})`).join(" OR ")})`,
		...(sample > 1 ? [`cityHash64(TraceId) % ${sample} = 0`] : []),
	];
	const inner = [
		"TraceId",
		...conds.map((c, i) => `arraySort(groupArrayIf(${FUNNEL_LIMITS.spansPerStep})(toUnixTimestamp64Nano(Timestamp), ${c})) AS a${i}`),
	];
	// Step times in order: t0 is the first step's first span; t(k) the first span of step k at or after t(k-1).
	const times = ["a0[1] AS t0"];
	for (let k = 1; k < n; k++) times.push(`if(t${k - 1} = 0, toInt64(0), arrayFirst(x -> x >= t${k - 1}, a${k})) AS t${k}`);
	const outer: string[] = ["count() AS entered"];
	for (let k = 0; k < n; k++) outer.push(`countIf(t${k} > 0) AS reached${k}`);
	for (let k = 0; k + 1 < n; k++) {
		outer.push(`quantilesIf(0.5, 0.95)((t${k + 1} - t${k}) / 1000000, t${k + 1} > 0) AS gap${k}`);
		outer.push(`groupArrayIf(${FUNNEL_LIMITS.examples})(TraceId, t${k} > 0 AND t${k + 1} = 0) AS drop${k}`);
	}
	outer.push(`groupArrayIf(${FUNNEL_LIMITS.examples})(TraceId, t${n - 1} > 0) AS done`);
	const sql = [
		`SELECT ${outer.join(", ")}`,
		`FROM (`,
		`  SELECT TraceId, ${times.join(", ")}`,
		`  FROM (`,
		`    SELECT ${inner.join(", ")}`,
		`    FROM ${table}`,
		`    WHERE ${where.join(" AND ")}`,
		`    GROUP BY TraceId`,
		`    HAVING length(a0) > 0`,
		`    LIMIT ${FUNNEL_LIMITS.maxTraces}`,
		`  )`,
		`)`,
	].join("\n");
	return {
		sql,
		params,
		sample,
		settings: {
			max_execution_time: FUNNEL_LIMITS.maxExecutionSeconds,
			timeout_overflow_mode: "throw",
			max_rows_to_group_by: FUNNEL_LIMITS.maxTraces * 2,
			group_by_overflow_mode: "any",
			max_memory_usage: 2_000_000_000,
		},
	};
}

export type FunnelStepResult = {
	name: string;
	/** Traces that reached this step. */
	reached: number;
	/** Share of the traces that entered (step 1) that reached it, 0..1. */
	conversion: number | null;
	/** Share of the previous step's traces that reached it, 0..1. */
	fromPrevious: number | null;
	/** Reached this step but not the next. */
	dropped: number;
	/** Milliseconds from the previous step to this one. */
	gapMs: { p50: number | null; p95: number | null } | null;
	/** Traces that dropped off after this step (or, for the last, that completed). */
	examples: string[];
};

export type FunnelResult = {
	steps: FunnelStepResult[];
	entered: number;
	completed: number;
	/** 1 in N traces were read (N = 1 is all of them). */
	sample: number;
	/** The trace cap was reached: counts are of the first traces only. */
	capped: boolean;
	window: { start: string; end: string };
};

const num = (v: unknown): number | null => {
	const n = Number(v);
	return Number.isFinite(n) ? n : null;
};
const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, FUNNEL_LIMITS.examples) : []);

/** The answer row as per-step results. */
export function funnelResultOf(def: FunnelDefinition, row: Record<string, unknown> | undefined, window: { startMs: number; endMs: number }, sample: number): FunnelResult {
	const r = row || {};
	const n = def.steps.length;
	const reached = def.steps.map((_, k) => Math.max(0, num(r[`reached${k}`]) ?? 0));
	const entered = reached[0] ?? 0;
	const steps = def.steps.map((s, k): FunnelStepResult => {
		const gap = k > 0 && Array.isArray(r[`gap${k - 1}`]) ? (r[`gap${k - 1}`] as unknown[]) : null;
		const next = k + 1 < n ? reached[k + 1] : null;
		return {
			name: s.name,
			reached: reached[k],
			conversion: entered ? reached[k] / entered : null,
			fromPrevious: k === 0 ? (entered ? 1 : null) : reached[k - 1] ? reached[k] / reached[k - 1] : null,
			dropped: next === null ? 0 : Math.max(0, reached[k] - next),
			gapMs: k === 0 ? null : { p50: reached[k] ? num(gap?.[0]) : null, p95: reached[k] ? num(gap?.[1]) : null },
			examples: k + 1 < n ? ids(r[`drop${k}`]) : ids(r.done),
		};
	});
	return {
		steps,
		entered,
		completed: reached[n - 1] ?? 0,
		sample,
		capped: (num(r.entered) ?? 0) >= FUNNEL_LIMITS.maxTraces,
		window: { start: new Date(window.startMs).toISOString(), end: new Date(window.endMs).toISOString() },
	};
}
