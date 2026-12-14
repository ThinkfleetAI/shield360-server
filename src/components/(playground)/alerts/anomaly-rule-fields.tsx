"use client";

/**
 * SHIELD: anomaly rules and composite triggers — their fields in the rule
 * form, and the auto-actions both may run when they fire (all off unless
 * turned on here).
 */

import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import getMessage from "@/constants/messages";
import { BEHAVIOR_FINDING_KINDS, BEHAVIOR_SIGNALS } from "@/lib/behavior/shared";
import { signalLabel } from "@/lib/behavior/describe";
import type { RuleView } from "@/lib/alerts/shared";
import { Field, SELECT_CLASSES } from "./parts";

type Params = Record<string, unknown>;

function MultiPick({ legend, all, values, options, label, onChange }: { legend: string; all: string; values: string[]; options: readonly string[]; label: (v: string) => string; onChange: (v: string[]) => void }) {
	const any = values.includes("*");
	const toggle = (v: string) => {
		const next = values.includes(v) ? values.filter((x) => x !== v) : [...values.filter((x) => x !== "*"), v];
		onChange(next.length ? next : ["*"]);
	};
	return (
		<fieldset className="space-y-1 text-sm">
			<legend className="font-medium text-stone-800 dark:text-stone-200">{legend}</legend>
			<label className="flex items-center gap-2">
				<input type="checkbox" checked={any} onChange={() => onChange(any ? [] : ["*"])} />
				{all}
			</label>
			<div className="grid grid-cols-2 gap-1">
				{options.map((o) => (
					<label key={o} className="flex items-center gap-2">
						<input type="checkbox" checked={any || values.includes(o)} disabled={any} onChange={() => toggle(o)} />
						{label(o)}
					</label>
				))}
			</div>
		</fieldset>
	);
}

const listOf = (v: unknown) => (Array.isArray(v) ? (v as string[]) : ["*"]);

export function BehaviorAnomalyFields({ params, onChange }: { params: Params; onChange: (p: Params) => void }) {
	const m = getMessage();
	return (
		<div className="space-y-2">
			<MultiPick
				legend={m.ALERTS_FIELD_FINDING_KINDS}
				all={m.ALERTS_ANY}
				values={listOf(params.findingKinds)}
				options={BEHAVIOR_FINDING_KINDS}
				label={(k) => m.ALERTS_FINDING_KIND_LABELS[k] || k}
				onChange={(findingKinds) => onChange({ ...params, findingKinds })}
			/>
			<MultiPick
				legend={m.ALERTS_FIELD_SIGNALS}
				all={m.ALERTS_ANY}
				values={listOf(params.signals)}
				options={BEHAVIOR_SIGNALS}
				label={(s) => signalLabel(s)}
				onChange={(signals) => onChange({ ...params, signals })}
			/>
			<div className="grid grid-cols-3 gap-2">
				<Field label={m.ALERTS_FIELD_RELEASE_APP}>
					<Input value={String(params.app ?? "")} maxLength={256} placeholder={m.ALERTS_RELEASE_APP_ANY} onChange={(e) => onChange({ ...params, app: e.target.value })} />
				</Field>
				<Field label={m.ALERTS_FIELD_MIN_SEVERITY}>
					<select className={SELECT_CLASSES} value={String(params.minSeverity || "warning")} onChange={(e) => onChange({ ...params, minSeverity: e.target.value })}>
						<option value="info">{m.ALERT_SEVERITY_INFO}</option>
						<option value="warning">{m.ALERT_SEVERITY_WARNING}</option>
						<option value="critical">{m.ALERT_SEVERITY_CRITICAL}</option>
					</select>
				</Field>
				<Field label={m.ALERTS_FIELD_FINDINGS_COUNT}>
					<Input type="number" min={1} value={String(params.count ?? 1)} onChange={(e) => onChange({ ...params, count: e.target.value === "" ? "" : Number(e.target.value) })} />
				</Field>
			</div>
			<AutoActionFields params={params} onChange={onChange} />
		</div>
	);
}

export function CompositeFields({ params, rules, selfId, onChange }: { params: Params; rules: RuleView[]; selfId: string | null; onChange: (p: Params) => void }) {
	const m = getMessage();
	const chosen = Array.isArray(params.ruleIds) ? (params.ruleIds as string[]) : [];
	const candidates = rules.filter((r) => r.type !== "composite" && r.id !== selfId);
	const toggle = (id: string) => onChange({ ...params, ruleIds: chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id] });
	return (
		<div className="space-y-2">
			<Field label={m.ALERTS_FIELD_COMPOSITE_OP}>
				<select className={SELECT_CLASSES} value={String(params.op || "and")} onChange={(e) => onChange({ ...params, op: e.target.value })}>
					<option value="and">{m.ALERTS_COMPOSITE_AND}</option>
					<option value="or">{m.ALERTS_COMPOSITE_OR}</option>
				</select>
			</Field>
			<fieldset className="space-y-1 text-sm">
				<legend className="font-medium text-stone-800 dark:text-stone-200">{m.ALERTS_FIELD_COMPOSITE_RULES}</legend>
				{candidates.length ? (
					candidates.map((r) => (
						<label key={r.id} className="flex items-center gap-2">
							<input type="checkbox" checked={chosen.includes(r.id)} onChange={() => toggle(r.id)} />
							<span className="truncate">{r.name}</span>
						</label>
					))
				) : (
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.ALERTS_COMPOSITE_NO_RULES}</p>
				)}
			</fieldset>
			<AutoActionFields params={params} onChange={onChange} />
		</div>
	);
}

export function AutoActionFields({ params, onChange }: { params: Params; onChange: (p: Params) => void }) {
	const m = getMessage();
	const actions = (params.autoActions && typeof params.autoActions === "object" ? params.autoActions : {}) as Record<string, unknown>;
	const set = (patch: Record<string, unknown>) => onChange({ ...params, autoActions: { ...actions, ...patch } });
	return (
		<fieldset className="space-y-2 rounded-md border border-stone-200 p-3 text-sm dark:border-stone-800">
			<legend className="px-1 font-medium text-stone-800 dark:text-stone-200">{m.ALERTS_AUTO_ACTIONS}</legend>
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.ALERTS_AUTO_ACTIONS_HINT}</p>
			<label className="flex items-center justify-between gap-2">
				<span>{m.ALERTS_AUTO_OPEN_INCIDENT}</span>
				<Switch checked={actions.openIncident === true} onCheckedChange={(v) => set({ openIncident: v })} aria-label={m.ALERTS_AUTO_OPEN_INCIDENT} />
			</label>
			<label className="flex items-center justify-between gap-2">
				<span>{m.ALERTS_AUTO_CONTAIN}</span>
				<Switch checked={actions.containAgent === true} onCheckedChange={(v) => set({ containAgent: v })} aria-label={m.ALERTS_AUTO_CONTAIN} />
			</label>
			{actions.containAgent === true ? <p className="text-xs text-amber-700 dark:text-amber-400">{m.ALERTS_AUTO_CONTAIN_WARNING}</p> : null}
			<Field label={m.ALERTS_AUTO_RUNBOOK}>
				<Input value={String(actions.runbookUrl ?? "")} maxLength={2000} placeholder={m.ALERTS_AUTO_RUNBOOK_PLACEHOLDER} onChange={(e) => set({ runbookUrl: e.target.value })} />
			</Field>
		</fieldset>
	);
}
