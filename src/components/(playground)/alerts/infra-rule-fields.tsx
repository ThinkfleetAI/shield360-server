"use client";

/**
 * SHIELD: infrastructure — the fields of a metric threshold rule
 * (infra_metric): which metric, the threshold and window, whether every
 * reading in the window must cross it, and per what. Shares are entered as
 * percents and sent as fractions; the server checks every field again.
 */

import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { INFRA_AGGREGATIONS, INFRA_GROUP_BY, INFRA_METRICS, INFRA_WINDOW_LIMITS } from "@/lib/alerts/infra-rules/metric";
import { SHARE_METRICS, type InfraMetric } from "@/lib/infrastructure/sql";
import { Field, SELECT_CLASSES } from "./parts";

type Params = Record<string, unknown>;

const OPERATORS = ["gt", "gte", "lt", "lte"] as const;

export default function InfraMetricFields({ params, onChange }: { params: Params; onChange: (p: Params) => void }) {
	const m = getMessage();
	const metric = (INFRA_METRICS as readonly string[]).includes(String(params.metric)) ? (params.metric as InfraMetric) : "cpu";
	const share = SHARE_METRICS.includes(metric);
	const threshold = Number(params.threshold ?? 0.9);
	const shown = share ? Math.round(threshold * 1000) / 10 : threshold;
	const set = (patch: Params) => onChange({ ...params, ...patch });
	return (
		<div className="space-y-3">
			<div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
				<Field label={m.INFRA_RULE_FIELD_METRIC}>
					<select
						className={SELECT_CLASSES}
						value={metric}
						onChange={(e) => {
							const next = e.target.value as InfraMetric;
							// A share and a byte count do not convert: start the new one at a sensible value.
							set({ metric: next, threshold: SHARE_METRICS.includes(next) ? 0.9 : next === "event_loop" ? 0.1 : 1_000_000_000 });
						}}
					>
						{INFRA_METRICS.map((k) => (
							<option key={k} value={k}>
								{m.INFRA_METRIC_LABELS[k]}
							</option>
						))}
					</select>
				</Field>
				<Field label={m.ALERTS_FIELD_OPERATOR}>
					<select className={SELECT_CLASSES} value={String(params.operator || "gt")} onChange={(e) => set({ operator: e.target.value })}>
						{OPERATORS.map((op) => (
							<option key={op} value={op}>
								{m.ALERTS_CONDITION_OP_LABELS[op] || op}
							</option>
						))}
					</select>
				</Field>
				<Field label={share ? m.INFRA_RULE_FIELD_THRESHOLD_PERCENT : metric === "event_loop" ? m.INFRA_RULE_FIELD_THRESHOLD_SECONDS : m.INFRA_RULE_FIELD_THRESHOLD_BYTES}>
					<Input
						type="number"
						min={0}
						max={share ? 100 : undefined}
						step="any"
						value={Number.isFinite(shown) ? shown : ""}
						onChange={(e) => set({ threshold: share ? Number(e.target.value) / 100 : Number(e.target.value) })}
					/>
				</Field>
				<Field label={m.INFRA_RULE_FIELD_WINDOW} help={m.INFRA_RULE_FIELD_WINDOW_HELP}>
					<Input
						type="number"
						min={INFRA_WINDOW_LIMITS.min}
						max={INFRA_WINDOW_LIMITS.max}
						value={Number(params.windowSec ?? 300)}
						onChange={(e) => set({ windowSec: Number(e.target.value) })}
					/>
				</Field>
				<Field label={m.INFRA_RULE_FIELD_AGGREGATION}>
					<select className={SELECT_CLASSES} value={String(params.aggregation || "sustained")} onChange={(e) => set({ aggregation: e.target.value })}>
						{INFRA_AGGREGATIONS.map((a) => (
							<option key={a} value={a}>
								{m.INFRA_AGGREGATION_LABELS[a]}
							</option>
						))}
					</select>
				</Field>
				<Field label={m.INFRA_RULE_FIELD_GROUP_BY}>
					<select className={SELECT_CLASSES} value={String(params.groupBy || "entity")} onChange={(e) => set({ groupBy: e.target.value })}>
						{INFRA_GROUP_BY.map((g) => (
							<option key={g} value={g}>
								{m.INFRA_GROUP_BY_LABELS[g]}
							</option>
						))}
					</select>
				</Field>
			</div>
			<div className="grid grid-cols-2 gap-2">
				<Field label={m.INFRA_RULE_FIELD_SERVICE} help={m.INFRA_RULE_FIELD_SERVICE_HELP}>
					<Input value={String(params.service ?? "")} maxLength={200} onChange={(e) => set({ service: e.target.value.trim() || null })} />
				</Field>
				<Field label={m.INFRA_RULE_FIELD_MIN_SAMPLES}>
					<Input type="number" min={0} value={Number(params.minSamples ?? 2)} onChange={(e) => set({ minSamples: Number(e.target.value) })} />
				</Field>
			</div>
		</div>
	);
}
