"use client";

/**
 * Alerts → Rules: what this project watches, and where each rule sends.
 * Each rule type has its own fields; every rule has a severity, channels,
 * a repeat interval and optional quiet hours.
 */

import { useEffect, useMemo, useState } from "react";
// SHIELD: query-threshold rules.
import { QUERY_THRESHOLD_OPS, QUERY_THRESHOLD_REDUCERS } from "@/lib/alerts/rules/query-threshold-shared";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import getMessage from "@/constants/messages";
// SHIELD: release tracking.
import { RELEASE_METRICS } from "@/lib/platform/releases/compare";
// SHIELD: forecast rules.
import ForecastRuleFields from "./forecast-rule-fields";
// SHIELD: SLO burn-rate rules.
import SloBurnRuleFields from "@/components/(playground)/slos/slo-burn-rule-fields";
import type { AlertsMeta, ChannelView, RuleView } from "@/lib/alerts/shared";
import { formatDateTime } from "@/utils/date";
// SHIELD: hysteresis, flap detection and escalation.
import RuleSilenceFields, { newSilenceForm, silenceBody, silenceFormOf, type SilenceForm } from "./rule-silence-fields";
// SHIELD: span rules — conditions and group-by.
import SpanRuleFields, { SpanHealthFields } from "./span-rule-fields";
import LogHealthFields from "./log-rule-fields";
// SHIELD: infrastructure — metric threshold rules.
import InfraMetricFields from "./infra-rule-fields";
// SHIELD: anomaly rules and composite triggers.
import { BehaviorAnomalyFields, CompositeFields } from "./anomaly-rule-fields";
import LogMetricRuleFields from "./log-metric-rule-fields";
import { alertsApi, Empty, Failed, Field, Forbidden, Loading, ReadOnlyNote, SELECT_CLASSES, SeverityBadge, useAlertsData, useAlertsMeta } from "./parts";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
// SHIELD: natural-language rules.
import { DescribeRuleButton, type RuleDraftView } from "@/components/(playground)/analyst/describe-builder";
// SHIELD: query actions — a new rule's form from the filter bar's query.
import { queryRuleDraftFromLocation } from "./query-rule-prefill";
// SHIELD: alerts as code — Prometheus rule files in and out.
import { PrometheusExportButton, PrometheusImportDialog } from "./prometheus-rules";
import { cn } from "@/lib/utils";

type Params = Record<string, unknown>;

type Form = {
	name: string;
	type: string;
	severity: string;
	channelIds: string[];
	cooldownMinutes: string;
	quiet: boolean;
	quietStart: string;
	quietEnd: string;
	timeZone: string;
	params: Params;
	silence: SilenceForm;
};

const browserZone = () => {
	try {
		return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
	} catch {
		return "UTC";
	}
};

function newForm(meta: AlertsMeta, type = "spend_over"): Form {
	const def = meta.ruleTypes.find((t) => t.type === type);
	return {
		name: "",
		type,
		severity: def?.defaultSeverity || "warning",
		channelIds: [],
		cooldownMinutes: "60",
		quiet: false,
		quietStart: "22:00",
		quietEnd: "07:00",
		timeZone: browserZone(),
		params: { ...(def?.defaults || {}) },
		silence: newSilenceForm(),
	};
}

/** SHIELD: natural-language rules — a new rule's form from the analyst's draft (already validated by the server). */
function draftForm(meta: AlertsMeta, draft: RuleDraftView["input"]): Form {
	const base = newForm(meta, draft.type);
	return { ...base, name: draft.name, severity: draft.severity, cooldownMinutes: String(draft.cooldownMinutes), params: { ...base.params, ...draft.params } };
}

function formOf(rule: RuleView): Form {
	return {
		name: rule.name,
		type: rule.type,
		severity: rule.severity,
		channelIds: rule.channelIds,
		cooldownMinutes: String(rule.cooldownMinutes),
		quiet: !!rule.quietHours,
		quietStart: rule.quietHours?.start || "22:00",
		quietEnd: rule.quietHours?.end || "07:00",
		timeZone: rule.quietHours?.timeZone || browserZone(),
		params: { ...rule.params },
		silence: silenceFormOf(rule),
	};
}

function bodyOf(form: Form, editing: boolean) {
	return {
		name: form.name,
		...(editing ? {} : { type: form.type }),
		severity: form.severity,
		channelIds: form.channelIds,
		cooldownMinutes: Number(form.cooldownMinutes),
		quietHours: form.quiet ? { start: form.quietStart, end: form.quietEnd, timeZone: form.timeZone } : null,
		params: form.params,
		...silenceBody(form.silence, form.type),
	};
}

function NumberParam({ form, name, label, onChange, step = "1" }: { form: Form; name: string; label: string; onChange: (p: Params) => void; step?: string }) {
	return (
		<Field label={label}>
			<Input
				type="number"
				min={0}
				step={step}
				value={String(form.params[name] ?? "")}
				onChange={(e) => onChange({ ...form.params, [name]: e.target.value === "" ? "" : Number(e.target.value) })}
			/>
		</Field>
	);
}

/** SHIELD: cost per app — a spend rule may watch one app's estimated cost. */
function AppParam({ form, onChange }: { form: Form; onChange: (p: Params) => void }) {
	const m = getMessage();
	return (
		<Field label={m.ALERTS_FIELD_APP} help={m.ALERTS_FIELD_APP_HINT}>
			<Input
				value={String(form.params.app ?? "")}
				maxLength={256}
				placeholder={m.ALERTS_FIELD_APP_PLACEHOLDER}
				onChange={(e) => onChange({ ...form.params, app: e.target.value })}
			/>
		</Field>
	);
}

function TypeFields({ form, meta, rules, selfId, onChange }: { form: Form; meta: AlertsMeta; rules: RuleView[]; selfId: string | null; onChange: (p: Params) => void }) {
	const m = getMessage();
	const windowField = <NumberParam form={form} name="windowHours" label={m.ALERTS_FIELD_WINDOW_HOURS} onChange={onChange} />;
	const count = <NumberParam form={form} name="count" label={m.ALERTS_FIELD_COUNT} onChange={onChange} />;
	switch (form.type) {
		case "spend_over":
			return (
				<div className="space-y-2">
					<div className="grid grid-cols-2 gap-2">
						<NumberParam form={form} name="amount" label={m.ALERTS_FIELD_AMOUNT} onChange={onChange} step="0.01" />
						{windowField}
					</div>
					<AppParam form={form} onChange={onChange} />
				</div>
			);
		case "spend_spike":
			return (
				<div className="space-y-2">
					<div className="grid grid-cols-3 gap-2">
						<NumberParam form={form} name="percent" label={m.ALERTS_FIELD_PERCENT} onChange={onChange} />
						{windowField}
						<NumberParam form={form} name="minAmount" label={m.ALERTS_FIELD_MIN_AMOUNT} onChange={onChange} step="0.01" />
					</div>
					<AppParam form={form} onChange={onChange} />
				</div>
			);
		case "guard_blocked":
			return (
				<div className="grid grid-cols-3 gap-2">
					<Field label={m.ALERTS_FIELD_GUARD_ACTION}>
						<select className={SELECT_CLASSES} value={String(form.params.action || "either")} onChange={(e) => onChange({ ...form.params, action: e.target.value })}>
							<option value="either">{m.ALERTS_GUARD_EITHER}</option>
							<option value="blocked">{m.ALERTS_GUARD_BLOCKED}</option>
							<option value="redacted">{m.ALERTS_GUARD_REDACTED}</option>
						</select>
					</Field>
					{count}
					{windowField}
				</div>
			);
		case "collector_silent":
			return <NumberParam form={form} name="hours" label={m.ALERTS_FIELD_HOURS} onChange={onChange} />;
		case "first_seen":
			return (
				<div className="grid grid-cols-2 gap-2">
					<Field label={m.ALERTS_FIELD_WHAT}>
						<select className={SELECT_CLASSES} value={String(form.params.what || "either")} onChange={(e) => onChange({ ...form.params, what: e.target.value })}>
							<option value="either">{m.ALERTS_WHAT_EITHER}</option>
							<option value="tool">{m.ALERTS_WHAT_TOOL}</option>
							<option value="model">{m.ALERTS_WHAT_MODEL}</option>
						</select>
					</Field>
					{windowField}
				</div>
			);
		case "span_match":
			return <SpanRuleFields params={form.params} onChange={onChange} />;
		// SHIELD: cost per end customer.
		case "customer_margin":
			return (
				<Field label={m.ALERTS_FIELD_CUSTOMER_SHARE} help={m.ALERTS_FIELD_CUSTOMER_SHARE_HINT}>
					<Input
						type="number"
						min={1}
						max={1000}
						step="1"
						value={String(form.params.percent ?? "")}
						onChange={(e) => onChange({ ...form.params, percent: e.target.value === "" ? "" : Number(e.target.value) })}
					/>
				</Field>
			);
		case "span_health":
			return <SpanHealthFields params={form.params} onChange={onChange} />;
		// SHIELD: release tracking.
		// SHIELD: forecast rules.
		case "forecast_breach":
			return <ForecastRuleFields params={form.params} onChange={onChange} />;
		// SHIELD: SLO burn-rate rules.
		case "slo_burn_rate":
			return <SloBurnRuleFields params={form.params} onChange={onChange} />;
		case "release_regression": {
			const metrics = Array.isArray(form.params.metrics) ? (form.params.metrics as string[]) : ["*"];
			const all = metrics.includes("*");
			const toggle = (metric: string) => {
				const next = metrics.includes(metric) ? metrics.filter((k) => k !== metric) : [...metrics.filter((k) => k !== "*"), metric];
				onChange({ ...form.params, metrics: next.length ? next : ["*"] });
			};
			return (
				<div className="space-y-2">
					<div className="grid grid-cols-3 gap-2">
						<NumberParam form={form} name="percent" label={m.ALERTS_FIELD_REGRESSION_PERCENT} onChange={onChange} />
						<NumberParam form={form} name="minCalls" label={m.ALERTS_FIELD_MIN_CALLS} onChange={onChange} />
						<NumberParam form={form} name="windowHours" label={m.ALERTS_FIELD_RELEASE_WINDOW} onChange={onChange} />
					</div>
					<Field label={m.ALERTS_FIELD_RELEASE_APP}>
						<Input value={String(form.params.app ?? "")} placeholder={m.ALERTS_RELEASE_APP_ANY} onChange={(e) => onChange({ ...form.params, app: e.target.value })} />
					</Field>
					<fieldset className="space-y-1 text-sm">
						<legend className="font-medium text-stone-800 dark:text-stone-200">{m.ALERTS_FIELD_RELEASE_METRICS}</legend>
						<label className="flex items-center gap-2">
							<input type="checkbox" checked={all} onChange={() => onChange({ ...form.params, metrics: all ? [] : ["*"] })} />
							{m.ALERTS_RELEASE_METRICS_ALL}
						</label>
						{RELEASE_METRICS.map((metric) => (
							<label key={metric} className="flex items-center gap-2">
								<input type="checkbox" checked={all || metrics.includes(metric)} disabled={all} onChange={() => toggle(metric)} />
								{m.RELEASES_METRIC_LABELS[metric] || metric}
							</label>
						))}
					</fieldset>
				</div>
			);
		}
		// SHIELD: application logs — windowed log rules.
		case "log_health":
			return <LogHealthFields params={form.params} onChange={onChange} />;
		// SHIELD: infrastructure — metric threshold rules.
		case "infra_metric":
			return <InfraMetricFields params={form.params} onChange={onChange} />;
		// SHIELD: anomaly rules and composite triggers.
		case "behavior_anomaly":
			return <BehaviorAnomalyFields params={form.params} onChange={onChange} />;
		case "composite":
			return <CompositeFields params={form.params} rules={rules} selfId={selfId} onChange={onChange} />;
		// SHIELD: log-based metrics.
		case "log_metric":
			return <LogMetricRuleFields params={form.params} onChange={onChange} />;
		// SHIELD: query-threshold rules (migrated Datadog monitors among them).
		case "query_threshold":
			return (
				<div className="space-y-2">
					<Field label={m.ALERTS_FIELD_QUERY}>
						<textarea
							className={cn(SELECT_CLASSES, "h-20 font-mono text-xs")}
							value={String(form.params.expr ?? "")}
							maxLength={4000}
							onChange={(e) => onChange({ ...form.params, expr: e.target.value })}
						/>
					</Field>
					<div className="grid grid-cols-4 gap-2">
						<Field label={m.ALERTS_FIELD_QUERY_REDUCE}>
							<select className={SELECT_CLASSES} value={String(form.params.reduce || "avg")} onChange={(e) => onChange({ ...form.params, reduce: e.target.value })}>
								{QUERY_THRESHOLD_REDUCERS.map((r) => (
									<option key={r} value={r}>
										{r}
									</option>
								))}
							</select>
						</Field>
						<NumberParam form={form} name="windowMinutes" label={m.ALERTS_FIELD_WINDOW_MINUTES} onChange={onChange} />
						<Field label={m.ALERTS_FIELD_QUERY_OP}>
							<select className={SELECT_CLASSES} value={String(form.params.op || ">")} onChange={(e) => onChange({ ...form.params, op: e.target.value })}>
								{QUERY_THRESHOLD_OPS.map((op) => (
									<option key={op} value={op}>
										{op}
									</option>
								))}
							</select>
						</Field>
						<NumberParam form={form} name="threshold" label={m.ALERTS_FIELD_THRESHOLD} onChange={onChange} step="any" />
					</div>
				</div>
			);
		case "event": {
			const kinds = Array.isArray(form.params.kinds) ? (form.params.kinds as string[]) : ["*"];
			const all = kinds.includes("*");
			const toggle = (kind: string) => {
				const next = kinds.includes(kind) ? kinds.filter((k) => k !== kind) : [...kinds.filter((k) => k !== "*"), kind];
				onChange({ ...form.params, kinds: next.length ? next : ["*"] });
			};
			return (
				<div className="space-y-2">
					<fieldset className="space-y-1 text-sm">
						<legend className="font-medium text-stone-800 dark:text-stone-200">{m.ALERTS_FIELD_KINDS}</legend>
						<label className="flex items-center gap-2">
							<input type="checkbox" checked={all} onChange={() => onChange({ ...form.params, kinds: all ? [] : ["*"] })} />
							{m.ALERTS_KINDS_ALL}
						</label>
						{meta.kinds
							.filter((k) => k.source === "event")
							.map((k) => (
								<label key={k.kind} className="flex items-start gap-2">
									<input type="checkbox" className="mt-1" checked={all || kinds.includes(k.kind)} disabled={all} onChange={() => toggle(k.kind)} />
									<span>
										<span className="font-mono text-xs">{k.kind}</span>
										<span className="block text-xs text-stone-500 dark:text-stone-400">{k.description}</span>
									</span>
								</label>
							))}
					</fieldset>
					<Field label={m.ALERTS_FIELD_MIN_SEVERITY}>
						<select className={SELECT_CLASSES} value={String(form.params.minSeverity || "warning")} onChange={(e) => onChange({ ...form.params, minSeverity: e.target.value })}>
							<option value="info">{m.ALERT_SEVERITY_INFO}</option>
							<option value="warning">{m.ALERT_SEVERITY_WARNING}</option>
							<option value="critical">{m.ALERT_SEVERITY_CRITICAL}</option>
						</select>
					</Field>
				</div>
			);
		}
		default:
			return (
				<div className="grid grid-cols-2 gap-2">
					{count}
					{windowField}
				</div>
			);
	}
}

function RuleDialog({
	open,
	rule,
	draft,
	meta,
	channels,
	rules,
	onClose,
	onSaved,
}: {
	open: boolean;
	rule: RuleView | null;
	/** SHIELD: a natural-language draft to start a new rule from. */
	draft?: RuleDraftView["input"];
	meta: AlertsMeta;
	channels: ChannelView[];
	/** SHIELD: the project's rules, for a composite rule to combine. */
	rules: RuleView[];
	onClose: () => void;
	onSaved: (rule: RuleView) => void;
}) {
	const m = getMessage();
	const [form, setForm] = useState<Form>(() => (rule ? formOf(rule) : draft ? draftForm(meta, draft) : newForm(meta)));
	const [saving, setSaving] = useState(false);
	// SHIELD: span rule templates; a new rule only. The key remounts the type's fields.
	const [templateId, setTemplateId] = useState("");
	const editing = !!rule;
	const templates = meta.templates || [];
	const applyTemplate = (id: string) => {
		setTemplateId(id);
		const t = templates.find((x) => x.id === id);
		if (!t) return;
		setForm((f) => ({
			...newForm(meta, t.type),
			name: f.name.trim() ? f.name : t.name,
			channelIds: f.channelIds,
			severity: t.severity,
			cooldownMinutes: String(t.cooldownMinutes),
			params: JSON.parse(JSON.stringify(t.params)),
		}));
	};
	const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));

	const save = async () => {
		setSaving(true);
		try {
			const saved = await alertsApi<RuleView>(editing ? `/api/alerting/rules/${rule!.id}` : "/api/alerting/rules", {
				method: editing ? "PATCH" : "POST",
				body: JSON.stringify(bodyOf(form, editing)),
			});
			toast.success(m.ALERTS_RULE_SAVED);
			onSaved(saved);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_RULE_SAVE_FAILED);
		} finally {
			setSaving(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={(o) => !o && onClose()}>
			<DialogContent className="max-h-[90vh] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>{editing ? m.ALERTS_RULE_EDIT_TITLE : m.ALERTS_RULE_NEW_TITLE}</DialogTitle>
					<DialogDescription>{m.ALERTS_RULE_FORM_DESCRIPTION}</DialogDescription>
				</DialogHeader>
				<div className="space-y-3">
					{!editing && templates.length ? (
						<Field label={m.ALERTS_TEMPLATES} help={templates.find((t) => t.id === templateId)?.description}>
							<select className={SELECT_CLASSES} value={templateId} onChange={(e) => applyTemplate(e.target.value)}>
								<option value="">{m.ALERTS_TEMPLATE_NONE}</option>
								{templates.map((t) => (
									<option key={t.id} value={t.id}>
										{t.name}
									</option>
								))}
							</select>
						</Field>
					) : null}
					<Field label={m.ALERTS_FIELD_NAME}>
						<Input value={form.name} maxLength={120} onChange={(e) => set({ name: e.target.value })} />
					</Field>
					<Field label={m.ALERTS_FIELD_TYPE} help={m.ALERTS_RULE_TYPE_HELP[form.type]}>
						<select
							className={SELECT_CLASSES}
							value={form.type}
							disabled={editing}
							onChange={(e) => {
								setTemplateId("");
								setForm((f) => ({ ...newForm(meta, e.target.value), name: f.name, channelIds: f.channelIds }));
							}}
						>
							{meta.ruleTypes.map((t) => (
								<option key={t.type} value={t.type}>
									{m.ALERTS_RULE_TYPE_LABELS[t.type] || t.type}
								</option>
							))}
						</select>
					</Field>
					<TypeFields key={`${form.type}:${templateId}`} form={form} meta={meta} rules={rules} selfId={rule?.id ?? null} onChange={(params) => set({ params })} />
					{form.type !== "event" ? (
						<Field label={m.ALERTS_FIELD_SEVERITY}>
							<select className={SELECT_CLASSES} value={form.severity} onChange={(e) => set({ severity: e.target.value })}>
								<option value="info">{m.ALERT_SEVERITY_INFO}</option>
								<option value="warning">{m.ALERT_SEVERITY_WARNING}</option>
								<option value="critical">{m.ALERT_SEVERITY_CRITICAL}</option>
							</select>
						</Field>
					) : null}
					<fieldset className="space-y-1 text-sm">
						<legend className="font-medium text-stone-800 dark:text-stone-200">{m.ALERTS_FIELD_CHANNELS}</legend>
						{channels.length ? (
							channels.map((c) => (
								<label key={c.id} className="flex items-center gap-2">
									<input
										type="checkbox"
										checked={form.channelIds.includes(c.id)}
										onChange={() =>
											set({ channelIds: form.channelIds.includes(c.id) ? form.channelIds.filter((id) => id !== c.id) : [...form.channelIds, c.id] })
										}
									/>
									{c.name}
									<span className="text-xs text-stone-500 dark:text-stone-400">{m.ALERTS_CHANNEL_TYPE_LABELS[c.type]}</span>
								</label>
							))
						) : (
							<p className="text-xs text-stone-500 dark:text-stone-400">{m.ALERTS_FIELD_NO_CHANNELS}</p>
						)}
					</fieldset>
					{form.type !== "event" ? (
						<Field label={m.ALERTS_FIELD_COOLDOWN} help={m.ALERTS_FIELD_COOLDOWN_HELP}>
							<Input type="number" min={form.type === "span_match" || form.type === "span_health" || form.type === "log_health" || form.type === "infra_metric" ? 1 : 5} value={form.cooldownMinutes} onChange={(e) => set({ cooldownMinutes: e.target.value })} />
						</Field>
					) : null}
					<div className="space-y-2 text-sm">
						<label className="flex items-center gap-2 font-medium text-stone-800 dark:text-stone-200">
							<Switch checked={form.quiet} onCheckedChange={(quiet) => set({ quiet })} aria-label={m.ALERTS_FIELD_QUIET_HOURS} />
							{m.ALERTS_FIELD_QUIET_HOURS}
						</label>
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.ALERTS_FIELD_QUIET_HOURS_HELP}</p>
						{form.quiet ? (
							<div className="grid grid-cols-3 gap-2">
								<Field label={m.ALERTS_FIELD_QUIET_START}>
									<Input type="time" value={form.quietStart} onChange={(e) => set({ quietStart: e.target.value })} />
								</Field>
								<Field label={m.ALERTS_FIELD_QUIET_END}>
									<Input type="time" value={form.quietEnd} onChange={(e) => set({ quietEnd: e.target.value })} />
								</Field>
								<Field label={m.ALERTS_FIELD_TIME_ZONE}>
									<Input value={form.timeZone} onChange={(e) => set({ timeZone: e.target.value })} />
								</Field>
							</div>
						) : null}
					</div>
					<RuleSilenceFields form={form.silence} type={form.type} channels={channels} onChange={(silence) => set({ silence })} />
				</div>
				<DialogFooter>
					<Button variant="outline" onClick={onClose}>
						{m.ALERTS_CANCEL}
					</Button>
					<Button onClick={save} disabled={saving || !form.name.trim()}>
						{saving ? m.ALERTS_SAVING : m.ALERTS_SAVE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function RuleRow({
	rule,
	channels,
	canManage,
	onEdit,
	onChanged,
	onDelete,
}: {
	rule: RuleView;
	channels: ChannelView[];
	canManage: boolean;
	onEdit: () => void;
	onChanged: (rule: RuleView) => void;
	onDelete: () => void;
}) {
	const m = getMessage();
	const [busy, setBusy] = useState(false);
	const names = channels.filter((c) => rule.channelIds.includes(c.id)).map((c) => c.name);
	const toggle = async (enabled: boolean) => {
		setBusy(true);
		try {
			onChanged(await alertsApi<RuleView>(`/api/alerting/rules/${rule.id}`, { method: "PATCH", body: JSON.stringify({ enabled }) }));
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_RULE_SAVE_FAILED);
		} finally {
			setBusy(false);
		}
	};
	return (
		<li className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
			<div className="min-w-0 space-y-1">
				<div className="flex flex-wrap items-center gap-2">
					<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{rule.name}</span>
					{rule.type !== "event" ? <SeverityBadge severity={rule.severity} /> : null}
					{rule.firing ? (
						<span className="inline-flex rounded-full bg-red-600 px-2 py-0.5 text-xs font-medium text-white dark:bg-red-500">{m.ALERTS_RULE_FIRING}</span>
					) : null}
					{rule.flapping ? (
						<span className="inline-flex rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800 ring-1 ring-inset ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900">
							{m.ALERTS_FLAPPING}
						</span>
					) : null}
				</div>
				<p className="text-xs text-stone-500 dark:text-stone-400">
					{[
						m.ALERTS_RULE_TYPE_LABELS[rule.type] || rule.type,
						rule.type === "event"
							? m.ALERTS_RULE_ROUTES_EVENTS
							: rule.type === "span_match"
								? m.ALERTS_RULE_CHECKED_ON_ARRIVAL
								: rule.lastEvaluatedAt ? m.ALERTS_RULE_LAST_CHECKED(formatDateTime(rule.lastEvaluatedAt)) : m.ALERTS_RULE_NOT_CHECKED,
						names.length ? names.join(", ") : m.ALERTS_RULE_CHANNEL_COUNT(0),
					].join(" · ")}
				</p>
				{rule.lastError ? <p className="text-xs text-red-600 dark:text-red-400">{rule.lastError}</p> : null}
			</div>
			<div className="flex shrink-0 items-center gap-2">
				<DemoReadOnly>
					<Switch checked={rule.enabled} disabled={!canManage || busy} onCheckedChange={toggle} aria-label={m.ALERTS_TOGGLE_LABEL(rule.name)} />
				</DemoReadOnly>
				<span className="w-6 text-xs text-stone-500 dark:text-stone-400">{rule.enabled ? m.ALERTS_ENABLED : m.ALERTS_DISABLED}</span>
				{canManage ? (
					<>
						<DemoReadOnly>
							<Button size="sm" variant="ghost" onClick={onEdit} aria-label={`${m.ALERTS_EDIT} ${rule.name}`}>
								<Pencil className="h-3.5 w-3.5" aria-hidden />
							</Button>
						</DemoReadOnly>
						<DemoReadOnly>
							<Button size="sm" variant="ghost" onClick={onDelete} aria-label={`${m.ALERTS_DELETE} ${rule.name}`}>
								<Trash2 className="h-3.5 w-3.5" aria-hidden />
							</Button>
						</DemoReadOnly>
					</>
				) : null}
			</div>
		</li>
	);
}

export default function AlertRules() {
	const m = getMessage();
	const meta = useAlertsMeta();
	const [rules, reload, update] = useAlertsData<RuleView[]>("/api/alerting/rules");
	const [channels] = useAlertsData<ChannelView[]>("/api/alerting/channels");
	const [dialog, setDialog] = useState<{ rule: RuleView | null; draft?: RuleDraftView["input"] } | null>(null);
	const [deleting, setDeleting] = useState<RuleView | null>(null);
	const [busy, setBusy] = useState(false);
	const [importing, setImporting] = useState(false);
	const channelList = useMemo(() => (channels.state === "ready" ? channels.data : []), [channels]);
	const canManage = meta.state === "ready" && meta.data.canManage;

	// SHIELD: query actions — "Create alert rule" from Logs or Traces opens the form prefilled, once.
	useEffect(() => {
		if (!canManage) return;
		const draft = queryRuleDraftFromLocation();
		if (draft) setDialog({ rule: null, draft });
	}, [canManage]);

	const saved = (rule: RuleView) => {
		update((list) => (list.some((r) => r.id === rule.id) ? list.map((r) => (r.id === rule.id ? rule : r)) : [rule, ...list]));
		setDialog(null);
	};

	const remove = async () => {
		if (!deleting) return;
		setBusy(true);
		try {
			await alertsApi(`/api/alerting/rules/${deleting.id}`, { method: "DELETE" });
			update((list) => list.filter((r) => r.id !== deleting.id));
			toast.success(m.ALERTS_RULE_DELETED);
			setDeleting(null);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_RULE_SAVE_FAILED);
		} finally {
			setBusy(false);
		}
	};

	if (rules.state === "loading" || meta.state === "loading") return <Loading />;
	if (rules.state === "forbidden") return <Forbidden message={rules.message} />;
	if (meta.state === "forbidden") return <Forbidden message={meta.message} />;
	if (rules.state === "error") return <Failed message={rules.message} onRetry={reload} />;
	if (meta.state === "error") return <Failed message={meta.message} onRetry={reload} />;

	const addButton = canManage ? (
		<DemoReadOnly>
			<div className="flex flex-wrap items-center gap-2">
				{/* SHIELD: natural-language rules — a draft opens in the form, never saved by itself. */}
				<DescribeRuleButton typeLabel={(t) => m.ALERTS_RULE_TYPE_LABELS[t] || t} onUse={(d) => setDialog({ rule: null, draft: d.input })} />
				<Button size="sm" variant="outline" onClick={() => setImporting(true)}>
					{m.PROM_IMPORT}
				</Button>
				<Button size="sm" onClick={() => setDialog({ rule: null })}>
					<Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden />
					{m.ALERTS_RULES_ADD}
				</Button>
			</div>
		</DemoReadOnly>
	) : null;

	return (
		<div className="flex flex-col gap-3">
			<div className="flex items-center justify-between gap-2">
				{canManage ? <span /> : <ReadOnlyNote />}
				{/* SHIELD: alerts as code — export for anyone who can read the rules. */}
				{rules.data.length ? (
					<div className="flex flex-wrap items-center justify-end gap-2">
						<PrometheusExportButton />
						{addButton}
					</div>
				) : null}
			</div>
			{!rules.data.length ? (
				<Empty action={addButton}>{m.ALERTS_RULES_EMPTY}</Empty>
			) : (
				<ul className="divide-y divide-stone-200 rounded-lg border border-stone-200 bg-white dark:divide-stone-800 dark:border-stone-800 dark:bg-stone-900">
					{rules.data.map((rule) => (
						<RuleRow
							key={rule.id}
							rule={rule}
							channels={channelList}
							canManage={canManage}
							onEdit={() => setDialog({ rule })}
							onChanged={saved}
							onDelete={() => setDeleting(rule)}
						/>
					))}
				</ul>
			)}
			{dialog ? (
				<RuleDialog
					key={dialog.rule?.id || "new"}
					open
					rule={dialog.rule}
					draft={dialog.draft}
					meta={meta.data}
					channels={channelList}
					rules={rules.data}
					onClose={() => setDialog(null)}
					onSaved={saved}
				/>
			) : null}
			{importing ? <PrometheusImportDialog onClose={() => setImporting(false)} onImported={reload} /> : null}
			<AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{m.ALERTS_DELETE}</AlertDialogTitle>
						<AlertDialogDescription>{deleting ? m.ALERTS_RULE_DELETE_CONFIRM(deleting.name) : ""}</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>{m.ALERTS_CANCEL}</AlertDialogCancel>
						<AlertDialogAction onClick={remove} disabled={busy}>
							{busy ? m.ALERTS_DELETING : m.ALERTS_DELETE}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}
