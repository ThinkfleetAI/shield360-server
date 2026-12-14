// SHIELD: shared filter bar — the key picker's fields and a field's values,
// each with a count. Asked for only when the picker opens, and kept cheap:
// the newest few hours of the chosen range at most, a LIMIT on every list,
// and a read budget (rows and seconds) after which ClickHouse stops and
// answers with what it has counted. Counts are labelled as such in the UI.

import type { ClickHouseSettings } from "@clickhouse/client";
import { connectorReadDataCollector, OTEL_LOGS_TABLE_NAME, type MetricParams } from "@/lib/platform/common";
import { getFilterWhereCondition } from "@/helpers/server/platform";
import { METRIC_TABLE_NAMES, signalFilterWhere } from "@/lib/platform/observability";
import { queryScopedTracesSql, scopedWhere, traceReadScope } from "@/lib/platform/traces/clickhouse-read";
import { ALL_STATUS_CODES } from "@/lib/platform/traces/explore-filters";
import { facadeErrorMessage, resolveSignalReadContext } from "@/lib/platform/connectors/datasource/facade";
import { FILTER_FIELDS, type FilterClause, type FilterField, type FilterScope, type FilterSignal } from "./model";
import { fieldColumn } from "./sql";

/** The newest part of the range the counts read. */
export const FIELD_COUNT_WINDOW_MS = 6 * 60 * 60 * 1000;
/** Keys and values listed at most. */
export const FIELD_COUNT_LIMIT = 50;
/** Values longer than this are not offered (bodies, stack traces). */
const MAX_LISTED_VALUE = 200;
/** The read budget; past it ClickHouse returns the partial counts. */
export const FIELD_COUNT_SETTINGS: ClickHouseSettings = {
	max_execution_time: 5,
	timeout_overflow_mode: "break",
	max_rows_to_read: "5000000",
	read_overflow_mode: "break",
};

export type FieldKeyCount = { scope: FilterScope; key: string; count: number | null };
export type FieldValueCount = { value: string; count: number };
export type CountWindow = { start: string; end: string; clamped: boolean };

const ATTRIBUTE_MAP: Record<FilterSignal, string> = { logs: "LogAttributes", traces: "SpanAttributes", metrics: "Attributes" };

/** The range, cut to its newest FIELD_COUNT_WINDOW_MS. */
export function countWindow(timeLimit: MetricParams["timeLimit"]): CountWindow {
	const end = new Date((timeLimit?.end as string | Date | undefined) ?? Date.now());
	const endMs = Number.isNaN(end.getTime()) ? Date.now() : end.getTime();
	const startRaw = new Date((timeLimit?.start as string | Date | undefined) ?? endMs - FIELD_COUNT_WINDOW_MS);
	const startMs = Number.isNaN(startRaw.getTime()) ? endMs - FIELD_COUNT_WINDOW_MS : startRaw.getTime();
	const clamped = endMs - startMs > FIELD_COUNT_WINDOW_MS;
	return { start: new Date(clamped ? endMs - FIELD_COUNT_WINDOW_MS : startMs).toISOString(), end: new Date(endMs).toISOString(), clamped };
}

/** The list's filters over the count window, less any clause on the field being counted. */
function countParams(params: MetricParams, window: CountWindow, field?: { scope: FilterScope; key: string }): MetricParams {
	const selected = (params.selectedConfig || {}) as Record<string, unknown>;
	const clauses = Array.isArray(selected.filterClauses) ? (selected.filterClauses as FilterClause[]) : [];
	return {
		...params,
		timeLimit: { type: "CUSTOM", start: window.start, end: window.end },
		selectedConfig: {
			...selected,
			filterClauses: field ? clauses.filter((c) => !(c.scope === field.scope && c.key === field.key)) : clauses,
		},
	} as MetricParams;
}

export type Read = { from: string; where: string; run: (query: string) => Promise<{ err?: unknown; data?: unknown }> };

/** SHIELD: log triage — also used for the triage and groups reads (lib/platform/triage/read.ts), with their own budget. */
export async function reader(signal: FilterSignal, params: MetricParams, bound: Record<string, unknown>, dbConfigId?: string, settings: ClickHouseSettings = FIELD_COUNT_SETTINGS): Promise<Read> {
	// Read when the query runs: the where builders fill `bound` first.
	const options = () => ({
		clickhouse_settings: settings,
		...(Object.keys(bound).length ? { query_params: bound } : {}),
		...(params.signal ? { abort_signal: params.signal } : {}),
	});
	if (signal === "traces") {
		const scope = await traceReadScope(dbConfigId);
		const statuses = (params.selectedConfig as { statuses?: unknown[] } | undefined)?.statuses;
		const filter = Array.isArray(statuses) && statuses.length ? params : { ...params, statusCode: ALL_STATUS_CODES };
		const where = scopedWhere(scope, getFilterWhereCondition(filter, true, bound));
		return { from: scope.table, where, run: (query) => queryScopedTracesSql(query, scope, dbConfigId, options()) };
	}
	const where = signalFilterWhere(params, signal, bound);
	const run = (query: string) => connectorReadDataCollector({ query, ...options() }, "query", dbConfigId);
	if (signal === "logs") return { from: OTEL_LOGS_TABLE_NAME, where, run };
	// Metrics: the tables' common columns, every table under the same filter.
	const from = `(${METRIC_TABLE_NAMES.map((t) => `SELECT ServiceName, MetricName, MetricUnit, ScopeName, Attributes, ResourceAttributes, TimeUnix FROM ${t} WHERE ${where}`).join(" UNION ALL ")})`;
	return { from, where: "1 = 1", run };
}

export async function builtInDbConfig(signal: FilterSignal, params: MetricParams): Promise<{ dbConfigId?: string } | null> {
	const ctx = await resolveSignalReadContext(signal, params);
	if (!ctx.isBuiltIn) return null;
	return { dbConfigId: ctx.descriptor.dbConfigId || params.databaseConfigId };
}

/** The fields the key picker offers: the fixed ones, then attributes and resources by how many records carry them. */
export async function getFilterFieldKeys(signal: FilterSignal, params: MetricParams) {
	const window = countWindow(params.timeLimit);
	const fixed: FieldKeyCount[] = (Object.keys(FILTER_FIELDS) as FilterField[])
		.filter((key) => (FILTER_FIELDS[key] as readonly FilterSignal[]).includes(signal))
		.map((key) => ({ scope: "field", key, count: null }));
	try {
		const source = await builtInDbConfig(signal, params);
		if (!source) return { err: null, unsupported: true, window, keys: fixed };
		const bound: Record<string, unknown> = {};
		const read = await reader(signal, countParams(params, window), bound, source.dbConfigId);
		const keysOf = (scope: "attribute" | "resource", map: string) =>
			`SELECT '${scope}' AS scope, k AS key, CAST(count() AS UInt64) AS count FROM ${read.from} ARRAY JOIN mapKeys(${map}) AS k WHERE ${read.where} GROUP BY k ORDER BY count DESC LIMIT ${FIELD_COUNT_LIMIT}`;
		const query = `(${keysOf("attribute", ATTRIBUTE_MAP[signal])}) UNION ALL (${keysOf("resource", "ResourceAttributes")})`;
		const { data, err } = await read.run(query);
		if (err) return { err: facadeErrorMessage(err), window, keys: fixed };
		const counted = ((data as { scope: FilterScope; key: string; count: unknown }[]) || []).map((row) => ({
			scope: row.scope,
			key: String(row.key),
			count: Number(row.count) || 0,
		}));
		return { err: null, window, keys: [...fixed, ...counted] };
	} catch (error) {
		return { err: facadeErrorMessage(error), window, keys: fixed };
	}
}

/** A field's commonest values in the window, with counts, under the other filters. */
export async function getFilterFieldValues(signal: FilterSignal, params: MetricParams, field: { scope: FilterScope; key: string }) {
	const window = countWindow(params.timeLimit);
	try {
		const source = await builtInDbConfig(signal, params);
		if (!source) return { err: null, unsupported: true, window, values: [] as FieldValueCount[] };
		const bound: Record<string, unknown> = {};
		const read = await reader(signal, countParams(params, window, field), bound, source.dbConfigId);
		let expr: string | null;
		if (field.scope === "field") {
			// The body is searched with "contains", not picked from a list.
			expr = field.key === "body" ? null : fieldColumn(field.key as FilterField, signal);
		} else {
			bound.fc_key = field.key;
			expr = `${field.scope === "resource" ? "ResourceAttributes" : ATTRIBUTE_MAP[signal]}[{fc_key:String}]`;
		}
		if (!expr) return { err: null, window, values: [] as FieldValueCount[] };
		const query = `SELECT toString(${expr}) AS value, CAST(count() AS UInt64) AS count FROM ${read.from}
			WHERE ${read.where} AND notEmpty(toString(${expr})) AND lengthUTF8(toString(${expr})) <= ${MAX_LISTED_VALUE}
			GROUP BY value ORDER BY count DESC LIMIT ${FIELD_COUNT_LIMIT}`;
		const { data, err } = await read.run(query);
		if (err) return { err: facadeErrorMessage(err), window, values: [] as FieldValueCount[] };
		return {
			err: null,
			window,
			values: ((data as { value: unknown; count: unknown }[]) || []).map((row) => ({ value: String(row.value), count: Number(row.count) || 0 })),
		};
	} catch (error) {
		return { err: facadeErrorMessage(error), window, values: [] as FieldValueCount[] };
	}
}
