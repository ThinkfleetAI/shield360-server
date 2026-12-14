"use client";

// SHIELD: one rules engine — the editor's fields for a triggered rule: what is
// counted (the response rules' triggers), how many times within what window,
// per what, then what, for how long, and whether it only records (monitor),
// asks a person first, or may be decided by the organization's AI judge. The
// limits are the model's (model.ts parseTrigger); the route checks them again.

import { Input } from "@/components/base/input/input";
import { Toggle } from "@/components/base/toggle/toggle";
import getMessage from "@/constants/messages";
import { RESPONSE_DEFAULTS, RESPONSE_LIMITS, RESPONSE_MODES, TRIGGER_DEFAULTS, TRIGGER_FILTERS, TRIGGER_GROUPS, type ResponseGroup, type ResponseMode, type ResponseTrigger } from "@/lib/platform/response-rules/shared";
import { THRESHOLD_ACTIONS, THRESHOLD_MEASURES, type SecurityRule } from "@/lib/security/rules/model";

const SELECT = "h-9 rounded-lg bg-bg-primary px-3 text-sm text-text-primary ring-1 ring-border-primary outline-hidden focus:ring-2 focus:ring-brand disabled:opacity-60";
const LABEL = "text-sm font-medium text-text-secondary";
const HINT = "text-xs text-tertiary";

export type ThresholdAction = (typeof THRESHOLD_ACTIONS)[number];
export type ThresholdForm = {
	measure: ResponseTrigger;
	filter: string[];
	count: string;
	windowSeconds: string;
	per: ResponseGroup;
	action: ThresholdAction;
	durationMinutes: string;
	cooldownMinutes: string;
	mode: ResponseMode;
	requireApproval: boolean;
	aiJudge: boolean;
};

/** A triggered rule's form: from the rule, or the starting point for a measure (monitor mode, as response rules began). */
export function thresholdFormOf(rule: SecurityRule | null, measure: ResponseTrigger = "path_scan"): ThresholdForm {
	const t = rule?.trigger;
	if (t) {
		const a = rule.action.type;
		return {
			measure: t.measure,
			filter: t.filter,
			count: String(t.count),
			windowSeconds: String(t.windowSeconds),
			per: t.per,
			action: a === "block" || a === "challenge" ? a : "alert",
			durationMinutes: String(t.durationMinutes),
			cooldownMinutes: String(t.cooldownMinutes),
			mode: t.mode,
			requireApproval: t.requireApproval,
			aiJudge: t.aiJudge,
		};
	}
	const d = TRIGGER_DEFAULTS[measure];
	return {
		measure,
		filter: [],
		count: String(d.threshold),
		windowSeconds: String(RESPONSE_DEFAULTS.windowSeconds),
		per: d.groupBy,
		action: d.action,
		durationMinutes: String(RESPONSE_DEFAULTS.blockTtlMinutes),
		cooldownMinutes: String(RESPONSE_DEFAULTS.cooldownMinutes),
		mode: RESPONSE_DEFAULTS.mode,
		requireApproval: false,
		aiJudge: true,
	};
}

/** The rule body the form describes; the model checks it (parseRule). */
export function thresholdBody(f: ThresholdForm) {
	return {
		trigger: {
			kind: "threshold",
			measure: f.measure,
			filter: f.filter,
			count: Number(f.count),
			windowSeconds: Number(f.windowSeconds),
			per: f.per,
			mode: f.mode,
			durationMinutes: Number(f.durationMinutes),
			cooldownMinutes: Number(f.cooldownMinutes),
			requireApproval: f.requireApproval,
			aiJudge: f.aiJudge,
		},
		action: { type: f.action },
	};
}

const filterLabel = (measure: ResponseTrigger, v: string) => {
	const m = getMessage();
	return (measure === "waf_matches" ? m.RESPONSE_WAF_CATEGORY_LABELS[v] : m.RESPONSE_RASP_TYPE_LABELS[v]) ?? v;
};

export default function ThresholdFields({ value, onChange }: { value: ThresholdForm; onChange: (f: ThresholdForm) => void }) {
	const m = getMessage();
	const f = value;
	const set = <K extends keyof ThresholdForm>(k: K, v: ThresholdForm[K]) => onChange({ ...f, [k]: v });
	const addressOnly = f.per !== "client_ip";
	const filters = TRIGGER_FILTERS[f.measure] ?? [];
	const digits = (v: string) => v.replace(/[^\d]/g, "");
	return (
		<div className="flex flex-col gap-4">
			<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
				<label className="flex flex-col gap-1">
					<span className={LABEL}>{m.RESPONSE_FIELD_TRIGGER}</span>
					<select
						className={SELECT}
						value={f.measure}
						onChange={(e) => {
							const measure = e.target.value as ResponseTrigger;
							const d = TRIGGER_DEFAULTS[measure];
							onChange({ ...f, measure, filter: [], per: d.groupBy, count: String(d.threshold), action: d.action });
						}}
					>
						{THRESHOLD_MEASURES.map((t) => (
							<option key={t} value={t}>
								{m.RESPONSE_TRIGGER_LABELS[t]}
							</option>
						))}
					</select>
				</label>
				<label className="flex flex-col gap-1">
					<span className={LABEL}>{m.RESPONSE_FIELD_GROUP}</span>
					<select
						className={SELECT}
						value={f.per}
						onChange={(e) => {
							const per = e.target.value as ResponseGroup;
							onChange({ ...f, per, action: per === "client_ip" ? f.action : "alert" });
						}}
					>
						{TRIGGER_GROUPS[f.measure].map((g) => (
							<option key={g} value={g}>
								{m.RESPONSE_GROUP_LABELS[g]}
							</option>
						))}
					</select>
				</label>
			</div>
			{filters.length ? (
				<fieldset className="flex flex-col gap-1">
					<legend className={LABEL}>{f.measure === "waf_matches" ? m.RESPONSE_FIELD_FILTER_WAF : m.RESPONSE_FIELD_FILTER_RASP}</legend>
					<div className="flex flex-wrap gap-3">
						{filters.map((v) => (
							<label key={v} className="flex items-center gap-1.5 text-sm text-text-secondary">
								<input type="checkbox" checked={f.filter.includes(v)} onChange={(e) => set("filter", e.target.checked ? Array.from(new Set([...f.filter, v])) : f.filter.filter((x) => x !== v))} />
								{filterLabel(f.measure, v)}
							</label>
						))}
					</div>
					{f.measure === "rasp_attacks" ? <p className={HINT}>{m.RESPONSE_RASP_TRIGGER_HINT}</p> : null}
				</fieldset>
			) : null}
			<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
				<Input size="sm" label={m.RESPONSE_FIELD_THRESHOLD} value={f.count} onChange={(v) => set("count", v.replace(/[^\d.]/g, ""))} />
				<Input size="sm" label={m.RESPONSE_FIELD_WINDOW} hint={m.SR_THRESHOLD_WINDOW_HINT(RESPONSE_LIMITS.minWindowSeconds, RESPONSE_LIMITS.maxWindowSeconds)} value={f.windowSeconds} onChange={(v) => set("windowSeconds", digits(v))} />
			</div>
			<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
				<label className="flex flex-col gap-1">
					<span className={LABEL}>{m.RESPONSE_FIELD_ACTION}</span>
					<select className={SELECT} value={f.action} onChange={(e) => set("action", e.target.value as ThresholdAction)}>
						{THRESHOLD_ACTIONS.map((a) => (
							<option key={a} value={a} disabled={addressOnly && a !== "alert"}>
								{m.RESPONSE_ACTION_LABELS[a]}
							</option>
						))}
					</select>
					{addressOnly ? <span className={HINT}>{m.RESPONSE_ACTION_NEEDS_ADDRESS}</span> : null}
				</label>
				<label className="flex flex-col gap-1">
					<span className={LABEL}>{m.RESPONSE_FIELD_MODE}</span>
					<select className={SELECT} value={f.mode} onChange={(e) => set("mode", e.target.value as ResponseMode)}>
						{RESPONSE_MODES.map((mode) => (
							<option key={mode} value={mode}>
								{m.RESPONSE_MODE_LABELS[mode]}
							</option>
						))}
					</select>
					<span className={HINT}>{m.SR_THRESHOLD_MODE_HINT}</span>
				</label>
			</div>
			<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
				<Input size="sm" label={m.RESPONSE_FIELD_TTL} hint={m.SR_THRESHOLD_TTL_HINT} isDisabled={f.action === "alert"} value={f.durationMinutes} onChange={(v) => set("durationMinutes", digits(v))} />
				<Input size="sm" label={m.RESPONSE_FIELD_COOLDOWN} hint={m.SR_THRESHOLD_COOLDOWN_HINT} value={f.cooldownMinutes} onChange={(v) => set("cooldownMinutes", digits(v))} />
			</div>
			<Toggle size="sm" label={m.RESPONSE_FIELD_APPROVAL} hint={m.SR_THRESHOLD_APPROVAL_HINT} isSelected={f.requireApproval} isDisabled={f.action === "alert"} onChange={(v) => set("requireApproval", v)} />
			<Toggle size="sm" label={m.SR_THRESHOLD_AI_JUDGE} hint={m.SR_THRESHOLD_AI_JUDGE_HINT} isSelected={f.aiJudge} isDisabled={f.per !== "client_ip"} onChange={(v) => set("aiJudge", v)} />
		</div>
	);
}
