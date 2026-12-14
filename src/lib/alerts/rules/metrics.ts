import type { Window } from "@/lib/platform/collector/queries";
// SHIELD: windowed span-health rules read the data source's own otel_traces.
import type { HealthRow, SpanHealthParams } from "@/lib/alerts/span-rules/health";
// SHIELD: release tracking.
import type { RegressionParams, ReleaseRegression } from "@/lib/platform/releases/regressions";
// SHIELD: application logs — windowed log rules read the data source's own otel_logs.
import type { LogHealthParams } from "@/lib/alerts/log-rules/health";
// SHIELD: infrastructure — metric threshold rules read the data source's own otel_metrics_gauge.
import type { InfraMetricParams } from "@/lib/alerts/infra-rules/metric";
// SHIELD: log-based metrics.
import type { LogMetricRuleParams } from "@/lib/alerts/log-rules/metric";

// Where each rule's number comes from. Each is what its area's own page (and
// the Home overview, lib/platform/home/overview.ts) already reads, so a rule
// never disagrees with the screen it links to:
//
//   app spend          SHIELD: one app's priced usage from spend/app-cost
//                      its traces (Costs → Apps), an estimate
//   spend              seats + priced usage (the Costs     collector/spend-report
//                      report's billed figure). SHIELD: not the headline
//                      total — vendor and cloud bills arrive by the day, and
//                      a rule looks back hours, so a day's bill would land
//                      in one hour and read as a spike.
//   guard events       the Data protection report's totals  compliance/guard-events
//   silent collectors  the collector enrolment list         collector/enrollment
//   tools and models   the Costs report's tool/model rows   collector/spend-report
//   failed sign-ins    the audit log                        compliance/overview
//   gateway denials    the gateway's call log               agent-gateway/call-counts
//   eval failures      the Evaluations summary              evaluation/analytics
//   customer margin    SHIELD: Costs → Customers, month to   end-customers/costs
//                      date: cost / revenue per customer
//   span health        SHIELD: the data source's otel_traces span-rules/health
//                      over the rule's window (seconds to an hour)
//   release regression SHIELD: the Releases tab's comparison  releases/regressions
//   log health         SHIELD: the data source's otel_logs   log-rules/health
//                      over the rule's window (seconds to an hour)
//
// The evaluator takes these as a parameter so it can be tested without them.

export type MetricSources = {
	spend(tenantId: string, window: Window): Promise<number>;
	/** SHIELD: cost per app — one app's estimated cost (priced usage from its traces) over the window. */
	appSpend?(tenantId: string, window: Window, app: string): Promise<number>;
	guardEvents(tenantId: string, window: Window): Promise<{ blocked: number; redacted: number }>;
	/** Enrolled, unrevoked computers that have not checked in since `since`. */
	silentCollectors(tenantId: string, since: Date): Promise<number>;
	inventory(tenantId: string, window: Window): Promise<{ tools: string[]; models: string[] }>;
	failedSignIns(organisationId: string, window: Window): Promise<number>;
	gatewayDenied(tenantId: string, window: Window): Promise<number>;
	evaluationFailures(tenantId: string, window: Window): Promise<number>;
	/** SHIELD: one reading of a span-health rule: a row per group (one row when ungrouped). */
	spanHealth?(tenantId: string, params: SpanHealthParams, now: Date): Promise<HealthRow[]>;
	/** SHIELD: release tracking — newest releases worse than the one before, per metric. */
	releaseRegressions?(tenantId: string, params: RegressionParams, now: Date): Promise<ReleaseRegression[]>;
	/** SHIELD: one reading of a log-health rule: a row per group (one row when ungrouped). */
	logHealth?(tenantId: string, params: LogHealthParams, now: Date): Promise<HealthRow[]>;
	/** SHIELD: cost per end customer — month to date, customers whose AI cost passes `share` of revenue (the organisation's threshold when absent). */
	customersOverShare?(tenantId: string, now: Date, share?: number): Promise<{ threshold: number; over: { customer: string; name: string | null; cost: number; revenue: number; costShare: number }[] }>;
	/** SHIELD: one reading of an infrastructure metric rule: a row per host, container or service (one row when ungrouped). */
	infraMetric?(tenantId: string, params: InfraMetricParams, now: Date): Promise<HealthRow[]>;
	/** SHIELD: one reading of a log-based metric rule: a row per group of the metric. */
	logMetric?(tenantId: string, params: LogMetricRuleParams, now: Date): Promise<HealthRow[]>;
};

/** SHIELD: how long one span-health query may run, in seconds. */
export const SPAN_HEALTH_QUERY_SECONDS = 10;

export const liveMetricSources: MetricSources = {
	async spend(tenantId, window) {
		const { getSpendReport } = await import("@/lib/platform/collector/spend-report");
		const report = await getSpendReport(window, tenantId, {});
		return Number(report.totals.billed) || 0;
	},

	async appSpend(tenantId, window, app) {
		const { appSpend } = await import("@/lib/platform/spend/app-cost");
		return appSpend(tenantId, window, app);
	},

	async guardEvents(tenantId, window) {
		const { getGuardEventsReport } = await import("@/lib/platform/compliance/guard-events");
		const report = await getGuardEventsReport(tenantId, window, {});
		return { blocked: Number(report.summary.blocked) || 0, redacted: Number(report.summary.redacted) || 0 };
	},

	async silentCollectors(tenantId, since) {
		const { listCollectorDevices } = await import("@/lib/platform/collector/enrollment");
		const devices = await listCollectorDevices(tenantId);
		return devices.filter((d) => {
			if (d.revokedAt) return false;
			const last = d.lastSeenAt || d.enrolledAt;
			return !!last && new Date(last) < since;
		}).length;
	},

	async inventory(tenantId, window) {
		const { getSpendReport } = await import("@/lib/platform/collector/spend-report");
		const report = await getSpendReport(window, tenantId, {});
		const keys = (rows: { key: string }[]) => rows.map((r) => r.key).filter((k) => typeof k === "string" && k.trim() !== "");
		return { tools: keys(report.byTool.rows), models: keys(report.byModel.rows) };
	},

	async failedSignIns(organisationId, window) {
		const prisma = (await import("@/lib/prisma")).default;
		return prisma.auditEvent.count({
			where: { organisationId, category: "auth", outcome: "failed", createdAt: { gte: window.start, lte: window.end } },
		});
	},

	async gatewayDenied(tenantId, window) {
		const { countGatewayCalls } = await import("@/lib/platform/agent-gateway/call-counts");
		return (await countGatewayCalls(tenantId, window)).denied;
	},

	async evaluationFailures(tenantId, window) {
		const { getEvaluationAnalyticsSummary } = await import("@/lib/platform/evaluation/analytics");
		const { data, err } = await getEvaluationAnalyticsSummary({
			timeLimit: { start: window.start.toISOString(), end: window.end.toISOString(), type: "CUSTOM" },
			selectedConfig: {},
			databaseConfigId: tenantId,
		} as Parameters<typeof getEvaluationAnalyticsSummary>[0]);
		if (err || !data) throw new Error(err instanceof Error ? err.message : "Evaluations could not be read.");
		return Number(data.failedScores) || 0;
	},

	async customersOverShare(tenantId, now, share) {
		const { customersOverShare } = await import("@/lib/platform/end-customers/costs");
		return customersOverShare(tenantId, now, share);
	},

	async spanHealth(tenantId, params, now) {
		const { traceReadScope, queryScopedTracesSql } = await import("@/lib/platform/traces/clickhouse-read");
		const { buildSpanHealthQuery, healthRows } = await import("@/lib/alerts/span-rules/health");
		const scope = await traceReadScope(tenantId);
		const { sql, params: bound } = buildSpanHealthQuery(params, scope.table, now);
		const { err, data } = await queryScopedTracesSql(sql, scope, tenantId, {
			query_params: bound,
			clickhouse_settings: { max_execution_time: SPAN_HEALTH_QUERY_SECONDS },
		});
		if (err) throw new Error(typeof err === "string" ? err : "Span health could not be read.");
		return healthRows(params, data);
	},

	async releaseRegressions(tenantId, params, now) {
		const { findReleaseRegressions } = await import("@/lib/platform/releases/regressions");
		return findReleaseRegressions(tenantId, params, now);
	},

	// SHIELD: application logs. The query names otel_logs; the read path
	// rewrites it to the config's own logs table, and a database no log has
	// reached yet (no table) reads as no logs.
	async logHealth(tenantId, params, now) {
		const { connectorReadDataCollector } = await import("@/lib/platform/common");
		const { isMissingTable } = await import("@/lib/platform/clickhouse/errors");
		const { buildLogHealthQuery } = await import("@/lib/alerts/log-rules/health");
		const { healthRows } = await import("@/lib/alerts/span-rules/health");
		const { sql, params: bound } = buildLogHealthQuery(params, now);
		const { err, data } = await connectorReadDataCollector(
			{ query: sql, query_params: bound, clickhouse_settings: { max_execution_time: SPAN_HEALTH_QUERY_SECONDS } },
			"query",
			tenantId
		);
		if (err && isMissingTable(err)) return [];
		if (err) throw new Error(typeof err === "string" ? err : "Log health could not be read.");
		return healthRows(params, data);
	},

	// SHIELD: log-based metrics. Points are read from the rule's own database
	// only; one the first computation has not reached (no table) reads as none.
	async logMetric(tenantId, params, now) {
		const { connectorReadDataCollector } = await import("@/lib/platform/common");
		const { isMissingTable } = await import("@/lib/platform/clickhouse/errors");
		const { buildLogMetricAlertQuery } = await import("@/lib/platform/logs/metrics/sql");
		const { logMetricRows } = await import("@/lib/alerts/log-rules/metric");
		const { sql, params: bound } = buildLogMetricAlertQuery(params, now);
		const { err, data } = await connectorReadDataCollector(
			{ query: sql, query_params: bound, clickhouse_settings: { max_execution_time: SPAN_HEALTH_QUERY_SECONDS } },
			"query",
			tenantId
		);
		if (err && isMissingTable(err)) return [];
		if (err) throw new Error(typeof err === "string" ? err : "Log metric could not be read.");
		return logMetricRows(data);
	},

	// SHIELD: infrastructure. A database no metric has reached yet reads as none.
	async infraMetric(tenantId, params, now) {
		const { connectorReadDataCollector } = await import("@/lib/platform/common");
		const { isMissingTable } = await import("@/lib/platform/clickhouse/errors");
		const { buildRuleQuery } = await import("@/lib/infrastructure/sql");
		const { sql, params: bound } = buildRuleQuery(params.metric, {
			windowSec: params.windowSec,
			now,
			aggregation: params.aggregation,
			operator: params.operator as "gt" | "gte" | "lt" | "lte",
			groupBy: params.groupBy,
			filter: { service: params.service },
			minSamples: params.minSamples,
		});
		const { err, data } = await connectorReadDataCollector(
			{ query: sql, query_params: bound, clickhouse_settings: { max_execution_time: SPAN_HEALTH_QUERY_SECONDS } },
			"query",
			tenantId
		);
		if (err && isMissingTable(err)) return [];
		if (err) throw new Error(typeof err === "string" ? err : "Infrastructure metrics could not be read.");
		const { infraRows } = await import("@/lib/alerts/infra-rules/metric");
		return infraRows(params, data);
	},
};
