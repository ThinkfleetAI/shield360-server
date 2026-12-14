import { escapeClickHouseString } from "@/lib/clickhouse-escape";
import {
	dateTruncGroupingLogic,
	getFilterPreviousParams,
	getFilterWhereCondition,
} from "@/helpers/server/platform";
import { MetricParams, dataCollector, OTEL_TRACES_TABLE_NAME } from "../common";
import { metricZone } from "@/lib/timezone";
import {
	getTraceMappingKeyFullPath,
	getTraceMappingKeyFullPaths,
} from "@/helpers/server/trace";
import {
	externalAverageCost,
	externalCostByApplication,
	externalCostByEnvironment,
	externalTotalCost,
} from "./external";

export function getProviderKeyPath() {
	const paths = (getTraceMappingKeyFullPaths("provider") as string[]).map(
		(path) => `SpanAttributes['${path}']`
	);
	return {
		paths,
		keyPath: paths.reduce(
			(expression, path) =>
				`if(notEmpty(${expression}), ${expression}, ${path})`
		),
	};
}

// SHIELD: the cost widgets read the span rollups (telemetry/trace-rollups)
// for any window they hold, so the Costs page does not scan every span of
// the window seven times over. Each helper returns null when the rollups
// cannot answer — reads off, a filter they do not keep, a window too short —
// and the caller then runs its own otel_traces query unchanged.
type RollupRunner = {
	tracesTable: string;
	run: (query: string) => Promise<{ data?: unknown; err?: unknown }>;
};

async function rollupRunner(params: MetricParams): Promise<RollupRunner | null> {
	const { rollupReadsEnabled } = await import("@/lib/platform/telemetry/trace-rollups/reads");
	if (!rollupReadsEnabled()) return null;
	let databaseConfigId = params.databaseConfigId;
	if (!databaseConfigId) {
		// The routes leave the config to the collector, which reads the
		// caller's current one; the rollups need it named.
		const { getDBConfigByUser } = await import("@/lib/db-config");
		const config = (await getDBConfigByUser(true).catch(() => null)) as { id?: string } | null;
		databaseConfigId = config?.id;
	}
	if (!databaseConfigId) return null;
	const { traceReadScope, queryScopedTracesSql } = await import("@/lib/platform/traces/clickhouse-read");
	const scope = await traceReadScope(databaseConfigId);
	return {
		tracesTable: scope.table,
		run: (query) => queryScopedTracesSql(query, scope, databaseConfigId),
	};
}

/** Cost summed per group over the rollups: rows of { g0, cost }, or null. */
async function costGroupedFromRollups(
	params: MetricParams & Record<string, any>,
	group: { field: string; raw: string } | null
): Promise<Record<string, unknown>[] | null> {
	if (!params.timeLimit?.start || !params.timeLimit?.end) return null;
	const runner = await rollupRunner(params);
	if (!runner) return null;
	const { aggregateFromRollups } = await import("@/lib/platform/telemetry/trace-rollups/reads");
	return aggregateFromRollups(params, {
		...runner,
		aiSelector: false,
		groups: group ? [group] : [],
		aggregations: [
			{ fn: "sum", field: "gen_ai.usage.cost", alias: "cost" },
			{ fn: "count", alias: "spans" },
		],
	});
}

function byCostDesc<T extends { cost: number }>(rows: T[]): T[] {
	return rows.sort((a, b) => b.cost - a.cost);
}

/** Current and previous window from the rollups, or null if either cannot be read. */
async function costTotalsFromRollups(params: MetricParams & Record<string, any>) {
	const previousParams = getFilterPreviousParams(params);
	const [current, previous] = await Promise.all([
		costGroupedFromRollups(params, null),
		costGroupedFromRollups(previousParams, null),
	]);
	if (!current || !previous) return null;
	const read = (rows: Record<string, unknown>[]) => ({
		cost: Number(rows[0]?.cost ?? 0) || 0,
		spans: Number(rows[0]?.spans ?? 0) || 0,
	});
	return { current: read(current), previous: read(previous) };
}

export async function getTotalCost(params: MetricParams) {
	const external = await externalTotalCost(params);
	if (external) return external;

	const keyPath = `SpanAttributes['${getTraceMappingKeyFullPath("cost")}']`;
	const currentWhereParams = { ...params, notEmpty: [{ key: keyPath }] };
	const previousWhereParams = getFilterPreviousParams(currentWhereParams);

	const rolled = await costTotalsFromRollups({ ...currentWhereParams, operationType: "llm" });
	if (rolled) {
		return {
			err: null,
			data: [{ total_usage_cost: rolled.current.cost, previous_total_usage_cost: rolled.previous.cost }],
		};
	}

	const commonQuery = (parameters: any) => `
		SELECT
			sum(toFloat64OrZero(${keyPath})) AS total_usage_cost,
			'${escapeClickHouseString(String(params.timeLimit.start))}' as start_date
		FROM ${OTEL_TRACES_TABLE_NAME} 
		WHERE ${getFilterWhereCondition({ ...parameters, operationType: "llm" }, true)}
	`;

	const query = `
		SELECT
			CAST(current_data.total_usage_cost AS FLOAT) AS total_usage_cost,
			CAST(previous_day.total_usage_cost AS FLOAT) AS previous_total_usage_cost
		FROM
			(
				${commonQuery(currentWhereParams)}
			) as current_data
			JOIN
			(
				${commonQuery(previousWhereParams)}
			) as previous_day
		ON
			current_data.start_date = previous_day.start_date;
	`;

	return dataCollector({ query });
}

export async function getAverageCost(params: MetricParams) {
	const external = await externalAverageCost(params);
	if (external) return external;

	const keyPath = `SpanAttributes['${getTraceMappingKeyFullPath("cost")}']`;

	const currentWhereParams = { ...params, notEmpty: [{ key: keyPath }] };
	const previousWhereParams = getFilterPreviousParams(currentWhereParams);

	const rolled = await costTotalsFromRollups({ ...currentWhereParams, operationType: "llm" });
	if (rolled) {
		const average = (part: { cost: number; spans: number }) => (part.spans ? part.cost / part.spans : 0);
		return {
			err: null,
			data: [{ average_usage_cost: average(rolled.current), previous_average_usage_cost: average(rolled.previous) }],
		};
	}

	const commonQuery = (parameters: any) => `
		SELECT
			avg(toFloat64OrZero(${keyPath})) AS average_usage_cost,
			'${escapeClickHouseString(String(params.timeLimit.start))}' as start_date
		FROM ${OTEL_TRACES_TABLE_NAME} 
		WHERE ${getFilterWhereCondition({ ...parameters, operationType: "llm" }, true)}
	`;

	const query = `
		SELECT
			CAST(current_data.average_usage_cost AS FLOAT) AS average_usage_cost,
			CAST(previous_day.average_usage_cost AS FLOAT) AS previous_average_usage_cost
		FROM
			(
				${commonQuery(currentWhereParams)}
			) as current_data
			JOIN
			(
				${commonQuery(previousWhereParams)}
			) as previous_day
		ON
			current_data.start_date = previous_day.start_date;
	`;

	return dataCollector({ query });
}

export async function getCostByApplication(params: MetricParams) {
	const external = await externalCostByApplication(params);
	if (external) {
		return {
			err: external.err,
			data: (external.data || []).map((row: any) => ({
				applicationName: row.application,
				cost: row.total_cost,
			})),
		};
	}

	// Prefer OTel ServiceName / service.name (what instrumented apps emit).
	// Legacy spans may still carry gen_ai.application_name. The previous
	// path wrapped the SpanAttributes key in ResourceAttributes[...], which
	// never matched and left Cost by application empty.
	const applicationPaths = [
		"ServiceName",
		"ResourceAttributes['service.name']",
		"SpanAttributes['gen_ai.application_name']",
	];
	const keyPathApplicationName = `coalesce(${applicationPaths
		.map((path) => `nullIf(${path}, '')`)
		.join(", ")})`;
	const keyPathCost = `SpanAttributes['${getTraceMappingKeyFullPath("cost")}']`;
	const whereParams = {
		...params,
		notOrEmpty: applicationPaths.map((key) => ({ key })),
		notEmpty: [{ key: keyPathCost }],
		operationType: "llm" as const,
	};
	// SHIELD: a window the span rollups hold reads them (telemetry/trace-rollups)
	// — the Costs page and Home's application count.
	const runner = await rollupRunner(params);
	if (runner) {
		const { costByApplicationFromRollups } = await import("@/lib/platform/telemetry/trace-rollups/reads");
		const rows = await costByApplicationFromRollups(whereParams, {
			...runner,
			rawApplication: keyPathApplicationName,
		});
		if (rows) return { err: null, data: rows };
	}
	const query = `SELECT
		${keyPathApplicationName} AS applicationName,
		SUM(toFloat64OrZero(${keyPathCost})) AS cost
		FROM ${OTEL_TRACES_TABLE_NAME}
		WHERE ${getFilterWhereCondition(whereParams, true)}
		GROUP BY applicationName`;

	return dataCollector({ query });
}

export async function getCostByEnvironment(params: MetricParams) {
	const external = await externalCostByEnvironment(params);
	if (external) return external;

	const keyPathEnvironment = `ResourceAttributes['deployment.environment']`;
	const keyPathCost = `SpanAttributes['${getTraceMappingKeyFullPath("cost")}']`;
	const rolled = await costGroupedFromRollups(
		{
			...params,
			notEmpty: [{ key: keyPathEnvironment }, { key: keyPathCost }],
			operationType: "llm",
		},
		{ field: "resource:deployment.environment", raw: keyPathEnvironment }
	);
	if (rolled) {
		return {
			err: null,
			data: rolled.map((row) => ({ environment: String(row.g0 ?? ""), cost: Number(row.cost) || 0 })),
		};
	}
	const query = `SELECT 
			DISTINCT ${keyPathEnvironment} as environment, 
			SUM(toFloat64OrZero(${keyPathCost})) AS cost
		FROM ${OTEL_TRACES_TABLE_NAME} 
		WHERE ${getFilterWhereCondition({
			...params,
			notEmpty: [{ key: keyPathEnvironment }, { key: keyPathCost }],
			operationType: "llm",
		}, true)}
		GROUP BY environment`;

	return dataCollector({ query });
}

export async function getCostByProvider(params: MetricParams) {
	const { paths, keyPath } = getProviderKeyPath();
	const keyPathCost = `SpanAttributes['${getTraceMappingKeyFullPath("cost")}']`;
	const rolled = await costGroupedFromRollups(
		{
			...params,
			notOrEmpty: paths.map((key) => ({ key })),
			notEmpty: [{ key: keyPathCost }],
			operationType: "llm",
		},
		{ field: "gen_ai.provider.name", raw: keyPath }
	);
	if (rolled) {
		return {
			err: null,
			data: byCostDesc(rolled.map((row) => ({ provider: String(row.g0 ?? ""), cost: Number(row.cost) || 0 }))),
		};
	}
	const query = `
		SELECT
			${keyPath} AS provider,
			SUM(toFloat64OrZero(${keyPathCost})) AS cost
		FROM ${OTEL_TRACES_TABLE_NAME}
		WHERE ${getFilterWhereCondition({
			...params,
			notOrEmpty: paths.map((key) => ({ key })),
			notEmpty: [{ key: keyPathCost }],
			operationType: "llm",
		}, true)}
		GROUP BY provider
		ORDER BY cost DESC;
	`;

	return dataCollector({ query });
}

export async function getCostByModel(params: MetricParams) {
	const keyPathModel = `SpanAttributes['${getTraceMappingKeyFullPath("model")}']`;
	const keyPathCost = `SpanAttributes['${getTraceMappingKeyFullPath("cost")}']`;
	const rolled = await costGroupedFromRollups(
		{
			...params,
			notEmpty: [{ key: keyPathModel }, { key: keyPathCost }],
			operationType: "llm",
		},
		{ field: `span:${getTraceMappingKeyFullPath("model")}`, raw: keyPathModel }
	);
	if (rolled) {
		return {
			err: null,
			data: byCostDesc(rolled.map((row) => ({ model: String(row.g0 ?? ""), cost: Number(row.cost) || 0 }))),
		};
	}
	const query = `
		SELECT
			${keyPathModel} AS model,
			SUM(toFloat64OrZero(${keyPathCost})) AS cost
		FROM ${OTEL_TRACES_TABLE_NAME}
		WHERE ${getFilterWhereCondition({
			...params,
			notEmpty: [{ key: keyPathModel }, { key: keyPathCost }],
			operationType: "llm",
		}, true)}
		GROUP BY model
		ORDER BY cost DESC;
	`;

	return dataCollector({ query });
}

export async function getCostPerTime(params: MetricParams) {
	const { start, end } = params.timeLimit;
	const dateTrunc = dateTruncGroupingLogic(end as Date, start as Date);
	const keyPathCost = `SpanAttributes['${getTraceMappingKeyFullPath("cost")}']`;

	const runner = start && end ? await rollupRunner(params) : null;
	if (runner) {
		const { summaryFromRollups } = await import("@/lib/platform/telemetry/trace-rollups/reads");
		const rows = await summaryFromRollups(
			{ ...params, notEmpty: [{ key: keyPathCost }], operationType: "llm" } as MetricParams,
			{ ...runner, bucket: dateTrunc, zone: metricZone(params), labelFormat: "%Y/%m/%d %R" }
		);
		if (rows) {
			return {
				err: null,
				data: rows
					.map((row) => ({ cost: Number(row.cost) || 0, request_time: String(row.label ?? "") }))
					.sort((a, b) => a.request_time.localeCompare(b.request_time)),
			};
		}
	}

	const query = `
		SELECT
			CAST(SUM(toFloat64OrZero(${keyPathCost})) AS FLOAT) AS cost,
			formatDateTime(DATE_TRUNC('${dateTrunc}', Timestamp, '${metricZone(params)}'), '%Y/%m/%d %R', '${metricZone(params)}') AS request_time
		FROM ${OTEL_TRACES_TABLE_NAME}
		WHERE ${getFilterWhereCondition({
			...params,
			notEmpty: [{ key: keyPathCost }],
			operationType: "llm",
		}, true)}
		GROUP BY request_time
		ORDER BY request_time;
	`;

	return dataCollector({ query });
}
