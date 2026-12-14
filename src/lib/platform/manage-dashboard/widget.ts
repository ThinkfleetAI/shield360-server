import { DatabaseWidget, Widget } from "@/types/manage-dashboard";
import { dataCollector, MetricParams } from "../common";
import { SHIELD360_BOARD_WIDGET_TABLE_NAME, SHIELD360_WIDGET_TABLE_NAME } from "./table-details";
import Sanitizer from "@/utils/sanitizer";
import getMessage from "@/constants/messages";
import {
	normalizeWidgetToClient,
	sanitizeWidget,
	escapeSingleQuotes,
} from "@/helpers/server/widget";
import { jsonStringify } from "@/utils/json";
// NOTE: `@/lib/telemetry-source` is imported lazily inside `runWidgetQuery`
// (see below). `widget.ts` sits in a pre-existing common <-> board <-> widget
// import cycle; importing telemetry-source eagerly here would pull the
// datasource adapter graph (-> clickhouse/adapter -> @/lib/platform/common and
// -> observability) into that cycle's scope-hoisting group and reintroduce a
// "Cannot access X before initialization" TDZ in production builds.
import type {
	DataFrameMeta,
	DataSourceAdapter,
	Shield360Query,
	Signal,
} from "@/lib/platform/connectors/datasource/types";
import { UnsupportedCapabilityError } from "@/lib/platform/connectors/datasource/types";
import { logQueryObservability } from "@/lib/platform/connectors/datasource/query-observability";
import {
	clampQueryBudget,
	DEFAULT_QUERY_BUDGET,
} from "@/lib/platform/connectors/datasource/http/limits";
import { metricParamsToShield360Query } from "@/lib/platform/connectors/datasource/clickhouse/query-map";
import {
	executeInferredWidgetQuery,
	inferStructuredFromClickHouseSql,
	isLegacyOtelTracesSql,
	stripSyntheticDefaultEnvironment,
} from "@/lib/platform/manage-dashboard/widget-sql-bridge";
import {
	planAndAggregateSpans,
	planAndSpanTimeSeries,
} from "@/lib/platform/connectors/datasource/query-planner";
import { shouldPreferRollup } from "@/lib/platform/connectors/datasource/rollup-policy";
// SHIELD: filter binding, statement checks and read limits for widget SQL.
import {
	bindFilterPlaceholders,
	getFilterPathValue,
	normalizeWidgetSql,
	validateWidgetSql,
	widgetQuerySettings,
	type BoundWidgetSql,
} from "@/lib/platform/manage-dashboard/widget-sql-safety";
// SHIELD: dashboard variables — $name in widget SQL.
import { substituteVariables } from "@/lib/platform/manage-dashboard/variables";

/** Truthiness for Mustache-style `{{#filter.*}}` / `{{^filter.*}}` sections. */
function isFilterSectionTruthy(value: unknown): boolean {
	if (value == null) return false;
	if (typeof value === "boolean") return value;
	if (typeof value === "number") return value !== 0 && !Number.isNaN(value);
	if (typeof value === "string") return value.length > 0;
	if (Array.isArray(value)) return value.length > 0;
	if (typeof value === "object") {
		return Object.keys(value as Record<string, unknown>).length > 0;
	}
	return Boolean(value);
}

/**
 * Expand only `{{#filter.path}}…{{/filter.path}}` and
 * `{{^filter.path}}…{{/filter.path}}` sections.
 *
 * Coding Agents (and other) seeded widgets rely on these to optionally inject
 * vendor/user predicates. We deliberately do **not** hand the query to a
 * template engine — only allow-listed `filter.<path>` section tags are
 * recognized, so arbitrary Mustache (`{{#evil}}`, lambdas, partials) stays
 * inert (CodeQL js/code-injection).
 *
 * Implemented as a left-to-right scan (no `[\s\S]*?` + backref replace) to
 * avoid polynomial ReDoS on hostile templates (CodeQL js/polynomial-redos).
 */
function renderFilterSections(template: string, filter: MetricParams): string {
	const openTag = /\{\{([#^])\s*filter\.([a-zA-Z0-9_.]+)\s*\}\}/g;
	let out = "";
	let cursor = 0;

	while (cursor < template.length) {
		openTag.lastIndex = cursor;
		const open = openTag.exec(template);
		if (!open) {
			out += template.slice(cursor);
			break;
		}

		const openStart = open.index;
		const openEnd = openTag.lastIndex;
		const kind = open[1] as "#" | "^";
		const path = open[2];
		out += template.slice(cursor, openStart);

		const closeNeedle = `{{/filter.${path}}}`;
		const closeIndex = template.indexOf(closeNeedle, openEnd);
		if (closeIndex === -1) {
			// Unclosed section: keep the open tag literal and continue.
			out += open[0];
			cursor = openEnd;
			continue;
		}

		const body = template.slice(openEnd, closeIndex);
		const truthy = isFilterSectionTruthy(getFilterPathValue(filter, path));
		if (kind === "#") {
			out += truthy ? body : "";
		} else {
			out += truthy ? "" : body;
		}
		cursor = closeIndex + closeNeedle.length;
	}

	return out;
}

/**
 * Expand `filter.*` section tags, then bind `{{filter.*}}` / `{{{filter.*}}}`
 * placeholders.
 *
 * Intentionally does **not** use Mustache (or any template engine): the
 * query string is user-controlled on the widget preview path, and treating
 * it as an executable template is a code-injection sink (CodeQL
 * js/code-injection / alert #126).
 *
 * SHIELD: values are bound as ClickHouse query parameters rather than pasted
 * into the SQL — a pasted value such as `x') AS s, (SELECT …) AS b, ('` could
 * close the literal it sat in and add SQL of its own.
 */
function renderFilterPlaceholders(
	template: string,
	filter: MetricParams
): BoundWidgetSql {
	return bindFilterPlaceholders(renderFilterSections(template, filter), filter);
}

export async function getWidgetById(id: string) {
	const query = `
		SELECT id, title, description, widget_type AS type, created_at AS createdAt, updated_at AS updatedAt, properties,
			config
		FROM ${SHIELD360_WIDGET_TABLE_NAME} 
		WHERE id = '${Sanitizer.sanitizeValue(id)}'
	`;

	const { data, err } = await dataCollector({ query });

	if (err) {
		return { err: err.toString() || getMessage().WIDGET_FETCH_FAILED };
	}

	return { data: normalizeWidgetToClient((data as DatabaseWidget[])[0]) };
}

export async function getWidgets(
	widgetIds?: string[],
	databaseConfigId?: string
) {
	let query = "";
	if (!widgetIds || widgetIds.length === 0) {
		query = `
			SELECT w.id, w.title, w.description, w.widget_type AS type, w.properties,
			w.config, w.created_at AS createdAt, w.updated_at AS updatedAt, COUNT(DISTINCT bw.board_id) as totalBoards
		FROM ${SHIELD360_WIDGET_TABLE_NAME} w
		LEFT JOIN ${SHIELD360_BOARD_WIDGET_TABLE_NAME} bw ON w.id = bw.widget_id
		GROUP BY w.id, w.title, w.description, w.widget_type, w.properties, w.config, w.created_at, w.updated_at
		ORDER BY w.updated_at DESC
		`;
	} else {
		query = `
			SELECT w.id, w.title, w.description, w.widget_type AS type, w.properties,
			w.config, w.created_at AS createdAt, w.updated_at AS updatedAt
		FROM ${SHIELD360_WIDGET_TABLE_NAME} w
		${widgetIds
				? `WHERE id IN (${widgetIds
					.map((id) => `'${Sanitizer.sanitizeValue(id)}'`)
					.join(",")})`
				: ""
			}
		`;
	}

	const { data, err } = await dataCollector(
		{ query },
		"query",
		databaseConfigId
	);

	if (err) {
		return { err: err.toString() || getMessage().WIDGET_FETCH_FAILED };
	}

	// normalizeWidgetToClient is typed from the narrow DatabaseWidget
	// shape (properties/config strings). The SELECT always returns full
	// widget rows, so widen back to Widget for callers.
	return {
		data: (data as Array<DatabaseWidget>).map(
			normalizeWidgetToClient
		) as unknown as Widget[],
	};
}

export async function createWidget(widget: Widget, databaseConfigId?: string) {
	const sanitizedWidget = sanitizeWidget(widget);

	const { err, data } = await dataCollector(
		{
			table: SHIELD360_WIDGET_TABLE_NAME,
			values: [
				{
					id: sanitizedWidget.id,
					title: sanitizedWidget.title,
					description: sanitizedWidget.description,
					widget_type: sanitizedWidget.type,
					properties: JSON.stringify(sanitizedWidget.properties || {}),
					config: JSON.stringify(sanitizedWidget.config || {}),
				},
			],
		},
		"insert",
		databaseConfigId
	);

	if (err) {
		return { err: err || getMessage().WIDGET_CREATE_FAILED };
	}

	// Look up the widget we just inserted by id (we generated the id
	// client-side and supplied it). The previous implementation
	// searched by `ORDER BY created_at DESC LIMIT 1`, which raced
	// during dashboard seeding (multiple widgets inserted in the same
	// second-precision tick) and could return the wrong row.
	if (sanitizedWidget.id) {
		const result = await dataCollector({
			query: `SELECT id, title, description, widget_type AS type, created_at AS createdAt, properties,
			config, updated_at AS updatedAt FROM ${SHIELD360_WIDGET_TABLE_NAME}
			WHERE id = '${sanitizedWidget.id}' LIMIT 1`,
		}, "query", databaseConfigId);

		if (
			!result.err &&
			result.data &&
			Array.isArray(result.data) &&
			result.data.length > 0
		) {
			return {
				data: {
					...normalizeWidgetToClient(result.data[0] as DatabaseWidget),
				},
			};
		}
	}

	// Insert succeeded (we already checked `err`) but the readback
	// returned empty — most likely ClickHouse async commit hasn't
	// surfaced the row yet, or this code path is running before a
	// db-config is bound (e.g. seed at server startup). Either way,
	// the widget IS in the table; return the normalized widget we
	// just inserted so the caller can move on. Skipping the
	// readback failure makes seeding deterministic.
	return {
		data: normalizeWidgetToClient({
			id: sanitizedWidget.id as string,
			title: sanitizedWidget.title || "",
			description: sanitizedWidget.description || "",
			widget_type: sanitizedWidget.type || "",
			properties: JSON.stringify(sanitizedWidget.properties || {}),
			config: JSON.stringify(sanitizedWidget.config || {}),
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
		} as DatabaseWidget),
	};
}

export async function updateWidget(
	widget: Widget,
	databaseConfigId?: string
) {
	const sanitizedWidget = sanitizeWidget(widget);

	const updateValues = [
		sanitizedWidget.title && `title = '${sanitizedWidget.title}'`,
		sanitizedWidget.description &&
		`description = '${sanitizedWidget.description}'`,
		sanitizedWidget.type && `widget_type = '${sanitizedWidget.type}'`,
		sanitizedWidget.properties &&
		`properties = '${escapeSingleQuotes(jsonStringify(sanitizedWidget.properties))}'`,
		sanitizedWidget.config &&
		`config = '${escapeSingleQuotes(jsonStringify(sanitizedWidget.config))}'`,
		`updated_at = NOW()`,
	];

	const query = `
		ALTER TABLE ${SHIELD360_WIDGET_TABLE_NAME}
		UPDATE 
			${updateValues.filter((e) => e).join(" , ")}
		WHERE id = '${sanitizedWidget.id}'
	`;

	const { err, data } = await dataCollector(
		{ query },
		"exec",
		databaseConfigId
	);

	if (err || !(data as { query_id: string }).query_id) {
		return { err: err || getMessage().WIDGET_UPDATE_FAILED };
	}

	return { data: getMessage().WIDGET_UPDATED_SUCCESSFULLY };
}

export function deleteWidget(id: string, databaseConfigId?: string) {
	const query = `
		DELETE FROM ${SHIELD360_WIDGET_TABLE_NAME} 
		WHERE id = '${Sanitizer.sanitizeValue(id)}'
	`;

	return dataCollector({ query }, "exec", databaseConfigId);
}

/** Run raw ClickHouse SQL for a widget (built-in source path). */
async function runRawClickHouseWidgetQuery(
	query: string,
	filter: MetricParams,
	dbConfigId?: string,
	abortSignal?: AbortSignal
) {
	const messages = getMessage();
	// SHIELD: dashboard variables — $name becomes a {{filter.vars.name}}
	// placeholder for the variables the server validated (filter.vars is only
	// ever set by the query-run route, after it drops any the caller sent).
	const vars = (filter as { vars?: Record<string, unknown> } | undefined)?.vars;
	const withVars = vars && typeof vars === "object" ? substituteVariables(query, Object.keys(vars)) : query;
	// SHIELD: bind filter values, check the statement on its executable text,
	// and run it read-only with limits on whichever path it takes.
	const bound = renderFilterPlaceholders(withVars, filter);
	if (bound.err !== undefined) {
		return { err: bound.err };
	}

	const validation = validateWidgetSql(bound.query);
	if (!validation.valid) {
		return { err: validation.error || messages.WIDGET_QUERY_DISALLOWED_OPERATIONS };
	}

	const exactQuery = normalizeWidgetSql(bound.query);
	const readOptions = {
		...(Object.keys(bound.params).length ? { query_params: bound.params } : {}),
		...(abortSignal ? { abort_signal: abortSignal } : {}),
	};

	if (isLegacyOtelTracesSql(exactQuery)) {
		const {
			queryScopedTracesSql,
			scopeLegacyOtelTracesSql,
			traceReadScope,
		} = await import("@/lib/platform/traces/clickhouse-read");
		const scope = await traceReadScope(dbConfigId);
		const scopedQuery = scopeLegacyOtelTracesSql(exactQuery, scope);
		// The direct client applies no limits of its own; these are the ones
		// OpenPlait applies on the other path, and readonly=1 stops the query
		// from changing them.
		const { data, err } = await queryScopedTracesSql(scopedQuery, scope, dbConfigId, {
			...readOptions,
			clickhouse_settings: widgetQuerySettings(),
		});
		if (err) {
			return { err: messages.WIDGET_QUERY_EXECUTION_FAILED };
		}
		return { data };
	}

	const { data, err } = await dataCollector(
		{ query: exactQuery, enable_readonly: true, ...readOptions },
		"query",
		dbConfigId
	);

	if (err) {
		return { err: messages.WIDGET_QUERY_EXECUTION_FAILED };
	}

	return { data };
}

/** Build an Shield360Query time range from the dashboard filter's time limit. */
function timeRangeFromFilter(filter: MetricParams): { start: Date; end: Date } {
	const limit = (filter as { timeLimit?: { start?: unknown; end?: unknown } })
		?.timeLimit;
	const end = limit?.end ? new Date(limit.end as string) : new Date();
	const start = limit?.start
		? new Date(limit.start as string)
		: new Date(end.getTime() - 24 * 60 * 60 * 1000);
	return { start, end };
}

/**
 * Execute a structured widget query against an external adapter, dispatching by
 * signal + mode. Returns the DataFrame rows in the flat array shape the widget
 * renderers already consume.
 */
async function executeStructuredWidgetQuery(
	adapter: DataSourceAdapter,
	structured: NonNullable<Widget["config"]["structuredQuery"]>,
	filter: MetricParams
) {
	const base = (structured.query || {}) as Partial<Shield360Query>;
	const signal = (base.signal || "traces") as Signal;
	const fromFilter = metricParamsToShield360Query(filter, signal);
	const rawQuery = stripSyntheticDefaultEnvironment({
		...base,
		signal,
		timeRange: timeRangeFromFilter(filter),
		filters: [...(fromFilter.filters || []), ...(base.filters || [])],
		aiSelector: base.aiSelector ?? fromFilter.aiSelector,
	} as Shield360Query);
	// Enforce per-query budgets so a widget can never ask a vendor for an
	// unbounded scan (max rows + max time range + the vendor's lookback window).
	const maxLookbackMs =
		typeof adapter.capabilities === "function"
			? adapter.capabilities().maxLookbackMs
			: undefined;
	const { query } = clampQueryBudget(rawQuery, {
		...DEFAULT_QUERY_BUDGET,
		...(maxLookbackMs !== undefined ? { maxLookbackMs } : {}),
	});

	const mode = structured.mode || "timeseries";
	const observe = (frame: { rows: unknown[]; meta?: DataFrameMeta }) => {
		logQueryObservability(
			{
				sourceType: adapter.type,
				signal,
				mode,
				isBuiltIn: adapter.type === "clickhouse",
			},
			frame.meta,
			frame.rows.length
		);
		return { data: frame.rows };
	};
	try {
		if (signal === "logs") {
			const frame =
				mode === "list"
					? await adapter.listLogs(query)
					: await adapter.logTimeSeries(query);
			return observe(frame);
		}
		if (signal === "metrics") {
			const frame = await adapter.metricTimeSeries(query);
			return observe(frame);
		}
		// Traces: prefer QueryPlanner so agent/dashboard filters + L1/L2 apply.
		if (mode === "list") {
			const frame = await adapter.listSpans(query);
			return observe(frame);
		}
		const preferRollup = shouldPreferRollup(filter);
		const frame =
			mode === "aggregate"
				? await planAndAggregateSpans(adapter, query, { preferRollup })
				: await planAndSpanTimeSeries(adapter, query, { preferRollup });
		return observe(frame);
	} catch (e) {
		if (e instanceof UnsupportedCapabilityError) {
			return { err: e.message };
		}
		return { err: getMessage().WIDGET_STRUCTURED_QUERY_FAILED };
	}
}

/**
 * Legacy SQL widgets with no sourceId still hit ClickHouse unless the project
 * traces binding is external — then infer a structured query and run it there.
 *
 * Coding-agent seed widgets are an exception: their SQL depends on ClickHouse
 * session-rollup semantics and must never go through the Tempo/Jaeger bridge
 * (which collapses them to a generic count and invents huge % deltas).
 */
async function runLegacyWidgetQuery(
	sql: string,
	filter: MetricParams,
	abortSignal?: AbortSignal
) {
	if (!isLegacyOtelTracesSql(sql)) {
		return runRawClickHouseWidgetQuery(sql, filter, undefined, abortSignal);
	}

	const {
		isCodingAgentClickHouseSql,
		resolveCodingAgentsClickHouseDbConfigId,
	} = await import("@/lib/platform/coding-agents/source");

	if (isCodingAgentClickHouseSql(sql)) {
		const dbConfigId = await resolveCodingAgentsClickHouseDbConfigId({
			environment: filter.environment,
		});
		if (!dbConfigId) {
			return { err: getMessage().CODING_AGENTS_REQUIRES_CLICKHOUSE };
		}
		return runRawClickHouseWidgetQuery(sql, filter, dbConfigId, abortSignal);
	}

	const {
		getTelemetryAdapter,
		resolveTelemetrySourceDescriptor,
		sourceSupportsNativeSql,
	} = await import("@/lib/telemetry-source");

	let descriptor;
	try {
		descriptor = await resolveTelemetrySourceDescriptor({ signal: "traces", environment: filter.environment });
	} catch {
		return runRawClickHouseWidgetQuery(sql, filter, undefined, abortSignal);
	}

	if (sourceSupportsNativeSql(descriptor)) {
		return runRawClickHouseWidgetQuery(sql, filter, descriptor.dbConfigId, abortSignal);
	}

	const inferred = inferStructuredFromClickHouseSql(sql);
	if (!inferred) {
		return { err: getMessage().WIDGET_RAW_SQL_SOURCE_ONLY(descriptor.name) };
	}

	const adapter = await getTelemetryAdapter({ signal: "traces", environment: filter.environment });
	return executeInferredWidgetQuery(adapter, inferred, filter);
}

/**
 * SHIELD: dashboard variables — run SQL that is not a saved widget (a
 * variable's options query) on the same path widget SQL takes: filter values
 * bound, the statement checked, read-only with the widget limits, and trace
 * reads routed to the caller's own trace table.
 */
export async function runDashboardSql(sql: string, filter: MetricParams, abortSignal?: AbortSignal): Promise<{ data?: unknown; err?: string }> {
	return runLegacyWidgetQuery(sql, filter, abortSignal);
}

export async function runWidgetQuery(
	widgetId: string,
	{
		userQuery,
		filter,
		sourceId: sourceIdOverride,
		signal: signalOverride,
		structuredQuery: structuredOverride,
		abortSignal,
	}: {
		userQuery?: string;
		filter: MetricParams;
		sourceId?: string | null;
		signal?: Signal;
		structuredQuery?: Widget["config"]["structuredQuery"];
		/** SHIELD: cancels the ClickHouse query when the caller goes away. */
		abortSignal?: AbortSignal;
	}
): Promise<{ data?: unknown; err?: string }> {
	const { data: widget, err: widgetErr } = await getWidgetById(widgetId);

	if (widgetErr || !widget) {
		return { err: getMessage().WIDGET_FETCH_FAILED };
	}

	const config = widget.config || {};
	const structured = structuredOverride ?? config.structuredQuery;
	const requestedSql = userQuery || config.query || "";
	const signal = (
		signalOverride ??
		config.signal ??
		structured?.query?.signal ??
		(isLegacyOtelTracesSql(requestedSql) ? "traces" : undefined)
	) as Signal | undefined;
	// Prefer an explicit override (query-run body / panel config). When unset,
	// signal widgets follow the project's current per-signal binding.
	const sourceId =
		sourceIdOverride !== undefined
			? sourceIdOverride
			: (config.sourceId ?? null);

	// Legacy trace SQL also follows the current traces binding. Built-in
	// ClickHouse keeps raw SQL; external bindings use the SQL→structured bridge.
	if (!structured && isLegacyOtelTracesSql(requestedSql)) {
		return runLegacyWidgetQuery(requestedSql, filter, abortSignal);
	}

	// Non-signal legacy widgets retain their raw ClickHouse path.
	if (!sourceId && !signal && !structured) {
		return runLegacyWidgetQuery(
			requestedSql,
			filter,
			abortSignal
		);
	}

	// Lazy import breaks the common <-> board <-> widget cycle (see top-of-file
	// note): the datasource graph is only pulled in at call time, off the
	// static concatenation path.
	const {
		getTelemetryAdapter,
		resolveTelemetrySourceDescriptor,
		sourceSupportsNativeSql,
	} = await import("@/lib/telemetry-source");

	const descriptor = await resolveTelemetrySourceDescriptor({ sourceId, signal, environment: filter.environment });

	// Built-in ClickHouse: prefer structured Shield360Query when present so the
	// Grafana-style builder works natively; otherwise fall back to raw SQL.
	if (sourceSupportsNativeSql(descriptor)) {
		if (structured && !userQuery) {
			const adapter = await getTelemetryAdapter({ sourceId, signal, environment: filter.environment });
			return executeStructuredWidgetQuery(adapter, structured, filter);
		}
		const sql =
			userQuery ||
			config.query ||
			(structured
				? (
						await import("./widget-sql-bridge")
					).shield360QueryToClickHouseSql(
						(structured.query || {}) as any,
						structured.mode || "aggregate"
					)
				: "");
		return runRawClickHouseWidgetQuery(sql, filter, descriptor.dbConfigId, abortSignal);
	}

	// External source: raw SQL is not supported; require a structured query.
	if (userQuery || (config.query && !structured)) {
		return { err: getMessage().WIDGET_RAW_SQL_SOURCE_ONLY(descriptor.name) };
	}
	if (!structured) {
		return { err: getMessage().WIDGET_NO_STRUCTURED_QUERY };
	}

	const adapter = await getTelemetryAdapter({ sourceId, signal, environment: filter.environment });
	return executeStructuredWidgetQuery(adapter, structured, filter);
}
