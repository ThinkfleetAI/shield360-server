"use client";

/** SHIELD: forecast rules — the fields of a rule that fires before a breach the forecast sees coming. */

import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { FORECAST_SIGNALS } from "@/lib/behavior/forecast";
import { Field, SELECT_CLASSES } from "./parts";

type Params = Record<string, unknown>;

export default function ForecastRuleFields({ params, onChange }: { params: Params; onChange: (p: Params) => void }) {
	const m = getMessage();
	const mode = params.mode === "slo" ? "slo" : "threshold";
	const num = (v: string) => (v === "" ? "" : Number(v));
	return (
		<div className="space-y-2">
			<div className="grid grid-cols-2 gap-2">
				<Field label={m.FORECAST_FIELD_APP}>
					<Input value={String(params.app ?? "")} maxLength={256} placeholder={m.FORECAST_FIELD_APP_PLACEHOLDER} onChange={(e) => onChange({ ...params, app: e.target.value })} />
				</Field>
				<Field label={m.FORECAST_FIELD_SIGNAL}>
					<select
						className={SELECT_CLASSES}
						value={String(params.signal || "request_rate")}
						onChange={(e) => onChange({ ...params, signal: e.target.value, ...(e.target.value !== "error_rate" ? { mode: "threshold" } : {}) })}
					>
						{FORECAST_SIGNALS.map((s) => (
							<option key={s} value={s}>
								{m.FORECAST_SIGNAL_LABELS[s] || s}
							</option>
						))}
					</select>
				</Field>
			</div>
			<div className="grid grid-cols-3 gap-2">
				<Field label={m.ALERTS_FIELD_FORECAST_MODE}>
					<select className={SELECT_CLASSES} value={mode} onChange={(e) => onChange({ ...params, mode: e.target.value })}>
						<option value="threshold">{m.ALERTS_FORECAST_MODE_THRESHOLD}</option>
						<option value="slo" disabled={params.signal !== "error_rate"}>
							{m.ALERTS_FORECAST_MODE_SLO}
						</option>
					</select>
				</Field>
				{mode === "slo" ? (
					<Field label={m.FORECAST_FIELD_SLO}>
						<Input type="number" min={50} max={99.999} step="any" value={String(params.sloTarget ?? "")} onChange={(e) => onChange({ ...params, sloTarget: num(e.target.value) })} />
					</Field>
				) : (
					<Field label={m.ALERTS_FIELD_FORECAST_THRESHOLD}>
						<Input type="number" min={0} step="any" value={String(params.threshold ?? "")} onChange={(e) => onChange({ ...params, threshold: num(e.target.value) })} />
					</Field>
				)}
				<Field label={m.ALERTS_FIELD_FORECAST_WITHIN}>
					<Input type="number" min={1} max={168} value={String(params.withinHours ?? "")} onChange={(e) => onChange({ ...params, withinHours: num(e.target.value) })} />
				</Field>
			</div>
		</div>
	);
}
