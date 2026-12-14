"use client";

/**
 * SHIELD: log-based metrics — the fields of a log_metric rule: which of this
 * environment's log metrics, how its points over the window are combined, and
 * the threshold. Metrics are defined in Logs → Metrics. The
 * server checks every field again.
 */

import { useEffect, useState } from "react";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { LOG_RULE_OPERATORS } from "@/lib/alerts/log-rules/health";
import { LOG_METRIC_RULE_MAX_WINDOW_SEC, LOG_METRIC_RULE_MIN_WINDOW_SEC } from "@/lib/alerts/log-rules/metric";
import { LOG_METRIC_WINDOW_AGGREGATES } from "@/lib/platform/logs/metrics/sql";
import type { LogMetricView } from "@/lib/platform/logs/metrics/store";
import { Field, SELECT_CLASSES } from "./parts";

type Params = Record<string, unknown>;

export default function LogMetricRuleFields({ params, onChange }: { params: Params; onChange: (p: Params) => void }) {
	const m = getMessage();
	const [metrics, setMetrics] = useState<LogMetricView[] | null>(null);
	const [error, setError] = useState(false);

	useEffect(() => {
		fetch("/api/telemetry/logs/metrics")
			.then((r) => r.json().then((j) => ({ ok: r.ok, j })))
			.then(({ ok, j }) => {
				if (!ok || j?.err) throw new Error();
				setMetrics(Array.isArray(j.data) ? j.data : []);
			})
			.catch(() => setError(true));
	}, []);

	const number = (name: string, value: string) => onChange({ ...params, [name]: value === "" ? "" : Number(value) });

	return (
		<div className="space-y-3">
			<Field label={m.ALERTS_LOG_METRIC_FIELD} help={m.ALERTS_LOG_METRIC_FIELD_HELP}>
				{error ? (
					<p role="alert" className="text-xs text-red-700 dark:text-red-300">
						{m.LOG_METRIC_FAILED}
					</p>
				) : metrics === null ? (
					<div className="h-9 animate-pulse rounded-sm bg-stone-100 dark:bg-stone-900" aria-busy="true" />
				) : !metrics.length ? (
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.ALERTS_LOG_METRIC_NONE}</p>
				) : (
					<select className={SELECT_CLASSES} value={String(params.metricId || "")} onChange={(e) => onChange({ ...params, metricId: e.target.value })}>
						<option value="">{m.ALERTS_LOG_METRIC_PICK}</option>
						{metrics.map((metric) => (
							<option key={metric.id} value={metric.id}>
								{metric.name} ({metric.key})
							</option>
						))}
					</select>
				)}
			</Field>
			<div className="grid grid-cols-3 gap-2">
				<Field label={m.ALERTS_LOG_METRIC_AGGREGATE}>
					<select className={SELECT_CLASSES} value={String(params.aggregate || "sum")} onChange={(e) => onChange({ ...params, aggregate: e.target.value })}>
						{LOG_METRIC_WINDOW_AGGREGATES.map((a) => (
							<option key={a} value={a}>
								{m.LOG_METRIC_WINDOW_AGGREGATE_LABELS[a]}
							</option>
						))}
					</select>
				</Field>
				<Field label={m.ALERTS_FIELD_OPERATOR}>
					<select className={SELECT_CLASSES} value={String(params.operator || "gt")} onChange={(e) => onChange({ ...params, operator: e.target.value })}>
						{LOG_RULE_OPERATORS.map((op) => (
							<option key={op} value={op}>
								{m.ALERTS_CONDITION_OP_LABELS[op] || op}
							</option>
						))}
					</select>
				</Field>
				<Field label={m.ALERTS_FIELD_THRESHOLD}>
					<Input type="number" step="any" value={String(params.threshold ?? "")} onChange={(e) => number("threshold", e.target.value)} />
				</Field>
			</div>
			<div className="grid grid-cols-2 gap-2">
				<Field label={m.ALERTS_FIELD_WINDOW_SECONDS}>
					<Input type="number" min={LOG_METRIC_RULE_MIN_WINDOW_SEC} max={LOG_METRIC_RULE_MAX_WINDOW_SEC} value={String(params.windowSec ?? "")} onChange={(e) => number("windowSec", e.target.value)} />
				</Field>
				<Field label={m.ALERTS_LOG_FIELD_MIN_SAMPLES}>
					<Input type="number" min={0} value={String(params.minSamples ?? "")} onChange={(e) => number("minSamples", e.target.value)} />
				</Field>
			</div>
		</div>
	);
}
