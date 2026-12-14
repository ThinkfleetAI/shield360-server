// SHIELD: log triage — the bounded reads behind the Groups and Triage views.
//
// Production ClickHouse does not take wide scans well, so every read here is
// held to the same limits:
//   - the window is the newest MODE_WINDOW_MS of the chosen range at most;
//   - records are sampled: an inner SELECT … LIMIT n reads the first n
//     matching records and stops, so a read never touches more than n rows
//     of each set however long the range;
//   - each query has a time and row budget (MODE_SETTINGS) after which
//     ClickHouse stops and answers with what it has;
//   - Triage runs at most TRIAGE_QUERY_BUDGET queries within
//     TRIAGE_DEADLINE_MS, compares at most TRIAGE_FIELD_CAP fields and the
//     top TRIAGE_TOP_PER_FIELD values of each;
//   - every key and value is a bound parameter; columns come from the fixed
//     maps in lib/platform/filter-query/sql.ts only.
// A result that was sampled, clamped or cut short says so (`partial`), and
// the views label it.

import type { ClickHouseSettings } from "@clickhouse/client";
import type { MetricParams } from "@/lib/platform/common";
import { facadeErrorMessage } from "@/lib/platform/connectors/datasource/facade";
import { builtInDbConfig, reader, type Read } from "@/lib/platform/filter-query/counts";
import { compileFilterClauses, fieldColumn } from "@/lib/platform/filter-query/sql";
import type { FilterClause, FilterField, FilterScope } from "@/lib/platform/filter-query/model";
import { LOG_LEVEL_SQL } from "@/lib/platform/logs/severity";
import { baselineClauses, GROUP_FIELDS, targetField, type GroupField, type ModeWindow, type PartialReason, type TriageSignal, type TriageTarget } from "./model";

export type { ModeWindow, PartialReason };
import { scoreTriage, type TriageCount, type TriageRow } from "./score";

/** The newest part of the chosen range the views read. */
export const MODE_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Records sampled for each Triage set (target and baseline). */
export const TRIAGE_SAMPLE_ROWS = 50_000;
/** Records sampled for Groups. */
export const GROUP_SAMPLE_ROWS = 200_000;
/** Groups listed at most. */
export const GROUP_LIMIT = 50;
/** Fields Triage compares at most (fixed fields first, then the commonest keys in the target). */
export const TRIAGE_FIELD_CAP = 20;
/** Values of each field Triage compares. */
export const TRIAGE_TOP_PER_FIELD = 5;
/** Queries one Triage may run. */
export const TRIAGE_QUERY_BUDGET = 4;
/** After this, Triage stops and answers with what it has. */
export const TRIAGE_DEADLINE_MS = 20_000;
/** Values longer than this are not compared or grouped (bodies, stack traces). */
const MAX_VALUE_LENGTH = 200;
/** The per-query budget; past it ClickHouse returns what it has counted. */
export const MODE_SETTINGS: ClickHouseSettings = {
	max_execution_time: 6,
	timeout_overflow_mode: "break",
	max_rows_to_read: "10000000",
	read_overflow_mode: "break",
};
/** A query that ran this close to its time budget may have been cut short. */
const NEAR_BUDGET_MS = (Number(MODE_SETTINGS.max_execution_time) - 0.5) * 1000;


const ATTRIBUTE_MAP: Record<TriageSignal, string> = { logs: "LogAttributes", traces: "SpanAttributes" };
/** The columns a sample keeps: what the value expressions and conditions read. */
const SAMPLE_COLUMNS: Record<TriageSignal, string> = {
	logs: "ServiceName, SeverityText, SeverityNumber, ScopeName, LogAttributes, ResourceAttributes",
	traces: "ServiceName, SpanName, SpanKind, StatusCode, ScopeName, SpanAttributes, ResourceAttributes",
};
/** "Errors", per signal. Fixed SQL only. */
const ERROR_SQL: Record<TriageSignal, string> = {
	logs: `${LOG_LEVEL_SQL} IN ('error', 'fatal')`,
	traces: "StatusCode IN ('Error', 'STATUS_CODE_ERROR')",
};

/** The range, cut to its newest MODE_WINDOW_MS. */
export function modeWindow(timeLimit: MetricParams["timeLimit"], now = Date.now()): ModeWindow {
	const end = new Date((timeLimit?.end as string | Date | undefined) ?? now);
	const endMs = Number.isNaN(end.getTime()) ? now : end.getTime();
	const startRaw = new Date((timeLimit?.start as string | Date | undefined) ?? endMs - MODE_WINDOW_MS);
	const startMs = Number.isNaN(startRaw.getTime()) ? endMs - MODE_WINDOW_MS : startRaw.getTime();
	const clamped = endMs - startMs > MODE_WINDOW_MS;
	return { start: new Date(clamped ? endMs - MODE_WINDOW_MS : startMs).toISOString(), end: new Date(endMs).toISOString(), clamped };
}

/** The list's filters over the window, with these clauses. */
function windowParams(params: MetricParams, window: ModeWindow, clauses?: FilterClause[]): MetricParams {
	const selected = (params.selectedConfig || {}) as Record<string, unknown>;
	return {
		...params,
		timeLimit: { type: "CUSTOM", start: window.start, end: window.end },
		selectedConfig: clauses ? { ...selected, filterClauses: clauses } : selected,
	} as MetricParams;
}

/** A field's value as text. Keys are bound; fixed fields come from the column map. */
export function valueSql(signal: TriageSignal, field: GroupField, bound: Record<string, unknown>, name: string): string | null {
	if (field.scope === "field") {
		const column = fieldColumn(field.key as FilterField, signal);
		return column ? `toString(${column})` : null;
	}
	bound[name] = field.key;
	return `toString(${field.scope === "resource" ? "ResourceAttributes" : ATTRIBUTE_MAP[signal]}[{${name}:String}])`;
}

const sample = (signal: TriageSignal, read: Read, extra: string | null, limit: number) =>
	`(SELECT ${SAMPLE_COLUMNS[signal]} FROM ${read.from} WHERE ${read.where}${extra ? ` AND (${extra})` : ""} LIMIT ${limit})`;

async function timed(read: Read, query: string): Promise<{ err?: unknown; data?: unknown; slow: boolean }> {
	const started = Date.now();
	const res = await read.run(query);
	return { ...res, slow: Date.now() - started >= NEAR_BUDGET_MS };
}

const rowsOf = (data: unknown) => (Array.isArray(data) ? (data as Record<string, unknown>[]) : []);

// ------------------------------------------------------------------ Groups

export type GroupRow = { value: string; count: number };
export type GroupsResult = {
	err: string | null;
	unsupported?: boolean;
	window: ModeWindow;
	field: GroupField;
	/** Records sampled, and how many of them have the field. */
	total: number;
	withValue: number;
	sampleLimit: number;
	groups: GroupRow[];
	partial: PartialReason[];
};

/** The commonest values of a field under the list's filters, with counts. */
export async function readLogGroups(signal: TriageSignal, params: MetricParams, field: GroupField): Promise<GroupsResult> {
	const window = modeWindow(params.timeLimit);
	const base = { window, field, total: 0, withValue: 0, sampleLimit: GROUP_SAMPLE_ROWS, groups: [] as GroupRow[], partial: [] as PartialReason[] };
	try {
		const source = await builtInDbConfig(signal, params);
		if (!source) return { ...base, err: null, unsupported: true };
		const bound: Record<string, unknown> = {};
		const read = await reader(signal, windowParams(params, window), bound, source.dbConfigId, MODE_SETTINGS);
		const expr = valueSql(signal, field, bound, "gr_key");
		if (!expr) return { ...base, err: null };
		const inner = `(SELECT ${expr} AS v FROM ${read.from} WHERE ${read.where} LIMIT ${GROUP_SAMPLE_ROWS})`;
		const totals = await timed(read, `SELECT count() AS total, countIf(notEmpty(v)) AS withValue FROM ${inner}`);
		if (totals.err) return { ...base, err: facadeErrorMessage(totals.err) };
		const counted = await timed(
			read,
			`SELECT v AS value, CAST(count() AS UInt64) AS count FROM ${inner} WHERE notEmpty(v) AND lengthUTF8(v) <= ${MAX_VALUE_LENGTH} GROUP BY v ORDER BY count DESC, value ASC LIMIT ${GROUP_LIMIT}`
		);
		if (counted.err) return { ...base, err: facadeErrorMessage(counted.err) };
		const first = rowsOf(totals.data)[0] || {};
		const total = Number(first.total) || 0;
		const partial: PartialReason[] = [];
		if (total >= GROUP_SAMPLE_ROWS) partial.push("sampled");
		if (window.clamped) partial.push("window");
		if (totals.slow || counted.slow) partial.push("budget");
		return {
			...base,
			err: null,
			total,
			withValue: Number(first.withValue) || 0,
			groups: rowsOf(counted.data).map((r) => ({ value: String(r.value), count: Number(r.count) || 0 })),
			partial,
		};
	} catch (error) {
		return { ...base, err: facadeErrorMessage(error) };
	}
}

// ------------------------------------------------------------------ Triage

export type TriageResult = {
	err: string | null;
	unsupported?: boolean;
	window: ModeWindow;
	target: TriageTarget;
	totals: { target: number; baseline: number };
	sampleLimit: number;
	/** The fields compared. */
	fields: GroupField[];
	rows: TriageRow[];
	partial: PartialReason[];
};

/** A query budget: a count and a deadline. Past either, nothing more is asked. */
export class QueryBudget {
	private used = 0;
	private readonly deadline: number;
	constructor(
		readonly max = TRIAGE_QUERY_BUDGET,
		deadlineMs = TRIAGE_DEADLINE_MS,
		private readonly now: () => number = Date.now
	) {
		this.deadline = now() + deadlineMs;
	}
	take(): boolean {
		if (this.used >= this.max || this.now() > this.deadline) return false;
		this.used += 1;
		return true;
	}
	get spent() {
		return this.used;
	}
}

const tripleKey = (scope: string, key: string, value: string) => `${scope}|${key}|${value}`;

/**
 * Which values set the target apart from the baseline. The baseline is the
 * same filter without the target's condition, over the same window.
 */
export async function readTriage(signal: TriageSignal, params: MetricParams, target: TriageTarget, budget = new QueryBudget()): Promise<TriageResult> {
	const window = modeWindow(params.timeLimit);
	const base = { window, target, totals: { target: 0, baseline: 0 }, sampleLimit: TRIAGE_SAMPLE_ROWS, fields: [] as GroupField[], rows: [] as TriageRow[], partial: [] as PartialReason[] };
	const partial = new Set<PartialReason>();
	if (window.clamped) partial.add("window");
	const done = (extra: Partial<TriageResult>): TriageResult => ({ ...base, err: null, ...extra, partial: Array.from(partial) });
	try {
		const source = await builtInDbConfig(signal, params);
		if (!source) return { ...base, err: null, unsupported: true };
		const selected = (params.selectedConfig || {}) as { filterClauses?: FilterClause[] };
		const clauses = Array.isArray(selected.filterClauses) ? selected.filterClauses : [];
		// One set of bound values: both where builders, then the target condition, then the field keys.
		const bound: Record<string, unknown> = {};
		const baseRead = await reader(signal, windowParams(params, window, baselineClauses(clauses, target)), bound, source.dbConfigId, MODE_SETTINGS);
		const condition = target.kind === "errors" ? ERROR_SQL[signal] : compileFilterClauses([target.clause], signal, bound, "tt").join(" AND ") || "0 = 1";
		const targetSample = sample(signal, baseRead, condition, TRIAGE_SAMPLE_ROWS);
		const baselineSample = sample(signal, baseRead, null, TRIAGE_SAMPLE_ROWS);

		// 1. How many records each set holds (up to the sample size).
		if (!budget.take()) return done({});
		const totalsRes = await timed(baseRead, `SELECT (SELECT count() FROM ${targetSample}) AS target, (SELECT count() FROM ${baselineSample}) AS baseline`);
		if (totalsRes.err) return { ...base, err: facadeErrorMessage(totalsRes.err) };
		if (totalsRes.slow) partial.add("budget");
		const first = rowsOf(totalsRes.data)[0] || {};
		const totals = { target: Number(first.target) || 0, baseline: Number(first.baseline) || 0 };
		if (totals.target >= TRIAGE_SAMPLE_ROWS || totals.baseline >= TRIAGE_SAMPLE_ROWS) partial.add("sampled");
		if (!totals.target || !totals.baseline) return done({ totals });

		// 2. The candidate fields: the fixed ones, then the keys the target records carry most.
		const skip = targetField(target, signal);
		const isSkipped = (f: GroupField) => f.scope === skip.scope && f.key === skip.key;
		const fields: GroupField[] = GROUP_FIELDS[signal].map((key) => ({ scope: "field" as FilterScope, key })).filter((f) => !isSkipped(f));
		if (!budget.take()) {
			partial.add("budget");
			return done({ totals, fields });
		}
		const keysRes = await timed(
			baseRead,
			`SELECT sk.1 AS scope, sk.2 AS key, count() AS c FROM ${targetSample}
			ARRAY JOIN arrayConcat(arrayMap(k -> ('attribute', k), mapKeys(${ATTRIBUTE_MAP[signal]})), arrayMap(k -> ('resource', k), mapKeys(ResourceAttributes))) AS sk
			GROUP BY scope, key ORDER BY c DESC, key ASC LIMIT ${TRIAGE_FIELD_CAP}`
		);
		if (keysRes.err) return { ...base, err: facadeErrorMessage(keysRes.err) };
		if (keysRes.slow) partial.add("budget");
		for (const row of rowsOf(keysRes.data)) {
			if (fields.length >= TRIAGE_FIELD_CAP) break;
			const scope = row.scope === "resource" ? "resource" : "attribute";
			const field = { scope, key: String(row.key) } as GroupField;
			// Keys a filter clause could not name are skipped (parseGroupField's rules).
			if (!/^[A-Za-z0-9_@][A-Za-z0-9_.\-/@]*$/.test(field.key) || field.key.length > 128 || isSkipped(field)) continue;
			if (!fields.some((f) => f.scope === field.scope && f.key === field.key)) fields.push(field);
		}

		// 3. The target's commonest values of each field.
		const exprs = fields.map((f, i) => valueSql(signal, f, bound, `tf${i}`) || "''");
		bound.tf_scope = fields.map((f) => f.scope);
		bound.tf_key = fields.map((f) => f.key);
		const zipped = `arrayZip({tf_scope:Array(String)}, {tf_key:Array(String)}, [${exprs.join(", ")}])`;
		const valuesOf = (from: string, tail: string) =>
			`SELECT f.1 AS scope, f.2 AS key, f.3 AS value, CAST(count() AS UInt64) AS c FROM ${from}
			ARRAY JOIN ${zipped} AS f
			WHERE notEmpty(value) AND lengthUTF8(value) <= ${MAX_VALUE_LENGTH}${tail}`;
		if (!budget.take()) {
			partial.add("budget");
			return done({ totals, fields });
		}
		const targetRes = await timed(baseRead, `${valuesOf(targetSample, "")} GROUP BY scope, key, value ORDER BY c DESC, value ASC LIMIT ${TRIAGE_TOP_PER_FIELD} BY scope, key`);
		if (targetRes.err) return { ...base, err: facadeErrorMessage(targetRes.err) };
		if (targetRes.slow) partial.add("budget");
		const targetRows = rowsOf(targetRes.data).map((r) => ({ scope: String(r.scope) as FilterScope, key: String(r.key), value: String(r.value), count: Number(r.c) || 0 }));
		if (!targetRows.length) return done({ totals, fields });

		// 4. The same values in the baseline.
		if (!budget.take()) {
			partial.add("budget");
			return done({ totals, fields });
		}
		bound.tf_values = targetRows.map((r) => tripleKey(r.scope, r.key, r.value));
		const baselineRes = await timed(
			baseRead,
			`${valuesOf(baselineSample, " AND has({tf_values:Array(String)}, concat(scope, '|', key, '|', value))")} GROUP BY scope, key, value LIMIT ${TRIAGE_FIELD_CAP * TRIAGE_TOP_PER_FIELD}`
		);
		if (baselineRes.err) return { ...base, err: facadeErrorMessage(baselineRes.err) };
		if (baselineRes.slow) partial.add("budget");
		const baselineCounts = new Map(rowsOf(baselineRes.data).map((r) => [tripleKey(String(r.scope), String(r.key), String(r.value)), Number(r.c) || 0]));

		const counts: TriageCount[] = targetRows.map((r) => ({
			scope: r.scope,
			key: r.key,
			value: r.value,
			target: r.count,
			baseline: baselineCounts.get(tripleKey(r.scope, r.key, r.value)) ?? 0,
		}));
		return done({ totals, fields, rows: scoreTriage(counts, totals) });
	} catch (error) {
		return { ...base, err: facadeErrorMessage(error), partial: Array.from(partial) };
	}
}
