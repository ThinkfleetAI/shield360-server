"use client";

// SHIELD: log-based metrics — the log explorer's Metrics panel. Lists the
// environment's metrics with their last day of points, defines new ones
// (starting from the explorer's search text), changes and removes them. The
// server checks every field and permission; a metric is computed every
// minute into shield360_log_metric_points, which dashboards can query and the
// "Log-based metric" alert rule reads.

import { useCallback, useEffect, useId, useState } from "react";
import { Activity, Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import getMessage from "@/constants/messages";
import { useRootStore } from "@/store";
import { getFilterDetails } from "@/selectors/filter";
import { ConditionRow } from "@/components/(playground)/alerts/log-rule-fields";
import { Field, SELECT_CLASSES } from "@/components/(playground)/alerts/parts";
import { LOG_ATTRIBUTE_SUGGESTIONS, LOG_GROUP_FIELDS, LOG_STRING_FIELDS, type LogCondition } from "@/lib/alerts/log-rules/health";
import { LOG_METRIC_AGGREGATIONS, LOG_METRIC_INTERVALS, LOG_METRIC_LIMITS } from "@/lib/platform/logs/metrics/model";
import { LOG_METRIC_POINTS_TABLE } from "@/lib/platform/logs/metrics/schema";
import type { LogMetricView } from "@/lib/platform/logs/metrics/store";
import type { LogMetricSeries } from "@/lib/platform/logs/metrics/points";

const URL = "/api/telemetry/logs/metrics";

type Draft = { id?: string; key: string; name: string; description: string; aggregation: string; attribute: string; conditions: LogCondition[]; groupText: string; intervalSec: number; enabled: boolean };

async function call(url: string, init?: RequestInit): Promise<any> {
	const res = await fetch(url, { ...init, headers: init?.body ? { "Content-Type": "application/json" } : undefined });
	const json = await res.json().catch(() => ({}));
	if (!res.ok || json?.err) throw new Error(typeof json?.err === "string" ? json.err : getMessage().LOG_METRIC_FAILED);
	return json.data;
}

const splitList = (text: string) =>
	text
		.split(",")
		.map((v) => v.trim())
		.filter(Boolean);

function newDraft(search: string): Draft {
	return {
		key: "",
		name: "",
		description: "",
		aggregation: "count",
		attribute: "",
		conditions: search ? [{ field: "body", op: "contains", values: [search.slice(0, 256)] }] : [],
		groupText: "service",
		intervalSec: 60,
		enabled: true,
	};
}

function fromView(v: LogMetricView): Draft {
	return { id: v.id, key: v.key, name: v.name, description: v.description || "", aggregation: v.aggregation, attribute: v.attribute || "", conditions: v.conditions, groupText: v.groupBy.join(", "), intervalSec: v.intervalSec, enabled: v.enabled };
}

/** A small line of the metric's total per bucket over the last day. */
function Sparkline({ id }: { id: string }) {
	const m = getMessage();
	const [series, setSeries] = useState<LogMetricSeries[] | null>(null);
	const [error, setError] = useState(false);
	useEffect(() => {
		call(`${URL}/${encodeURIComponent(id)}/points?range=24h`)
			.then((data) => setSeries(Array.isArray(data?.series) ? data.series : []))
			.catch(() => setError(true));
	}, [id]);
	if (error) return <p className="text-xs text-red-700 dark:text-red-300">{m.LOG_METRIC_POINTS_FAILED}</p>;
	if (!series) return <div className="h-8 w-full animate-pulse rounded-sm bg-stone-100 dark:bg-stone-900" aria-busy="true" />;
	const totals = new Map<number, number>();
	for (const s of series) for (const p of s.points) totals.set(p.t, (totals.get(p.t) || 0) + p.value);
	const points = [...totals.entries()].sort(([a], [b]) => a - b);
	if (!points.length) return <p className="text-xs text-stone-500 dark:text-stone-400">{m.LOG_METRIC_NO_POINTS}</p>;
	const max = Math.max(...points.map(([, v]) => v), 1);
	const t0 = points[0][0];
	const span = Math.max(points[points.length - 1][0] - t0, 1);
	const d = points.map(([t, v]) => `${(((t - t0) / span) * 100).toFixed(2)},${(30 - (v / max) * 28).toFixed(2)}`).join(" ");
	const last = points[points.length - 1][1];
	return (
		<div className="flex items-center gap-3">
			<svg viewBox="0 0 100 30" preserveAspectRatio="none" className="h-8 w-full text-sky-600 dark:text-sky-400" role="img" aria-label={m.LOG_METRIC_SPARKLINE_LABEL(points.length, last.toLocaleString())}>
				<polyline points={d} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
			</svg>
			<span className="shrink-0 text-xs tabular-nums text-stone-600 dark:text-stone-300">{last.toLocaleString()}</span>
		</div>
	);
}

function Editor({ draft, onChange, onCancel, onSave, saving, error }: { draft: Draft; onChange: (d: Draft) => void; onCancel: () => void; onSave: () => void; saving: boolean; error: string | null }) {
	const m = getMessage();
	const listId = useId();
	const set = (patch: Partial<Draft>) => onChange({ ...draft, ...patch });
	return (
		<div className="flex flex-col gap-3 rounded-md border border-stone-200 p-3 dark:border-stone-800">
			<datalist id={listId}>
				{LOG_STRING_FIELDS.map((f) => (
					<option key={f} value={f} />
				))}
				{LOG_ATTRIBUTE_SUGGESTIONS.map((f) => (
					<option key={f} value={f} />
				))}
			</datalist>
			<div className="grid grid-cols-2 gap-2">
				<Field label={m.LOG_METRIC_NAME}>
					<Input value={draft.name} maxLength={LOG_METRIC_LIMITS.nameLength} onChange={(e) => set({ name: e.target.value })} />
				</Field>
				<Field label={m.LOG_METRIC_KEY} help={draft.id ? m.LOG_METRIC_KEY_FIXED : m.LOG_METRIC_KEY_HELP}>
					<Input value={draft.key} disabled={!!draft.id} maxLength={80} className="font-mono" onChange={(e) => set({ key: e.target.value.toLowerCase() })} />
				</Field>
			</div>
			<div className="grid grid-cols-3 gap-2">
				<Field label={m.LOG_METRIC_AGGREGATION}>
					<select className={SELECT_CLASSES} value={draft.aggregation} onChange={(e) => set({ aggregation: e.target.value })}>
						{LOG_METRIC_AGGREGATIONS.map((a) => (
							<option key={a} value={a}>
								{m.LOG_METRIC_AGGREGATION_LABELS[a]}
							</option>
						))}
					</select>
				</Field>
				{draft.aggregation !== "count" ? (
					<Field label={m.LOG_METRIC_ATTRIBUTE}>
						<Input list={listId} value={draft.attribute} maxLength={128} onChange={(e) => set({ attribute: e.target.value.trim() })} />
					</Field>
				) : null}
				<Field label={m.LOG_METRIC_INTERVAL}>
					<select className={SELECT_CLASSES} value={draft.intervalSec} onChange={(e) => set({ intervalSec: Number(e.target.value) })}>
						{LOG_METRIC_INTERVALS.map((s) => (
							<option key={s} value={s}>
								{m.LOG_METRIC_INTERVAL_LABELS[s]}
							</option>
						))}
					</select>
				</Field>
			</div>
			<fieldset className="space-y-2 text-sm">
				<legend className="font-medium text-stone-800 dark:text-stone-200">{m.ALERTS_LOG_FIELD_FILTERS}</legend>
				{draft.conditions.length ? null : <p className="text-xs text-stone-500 dark:text-stone-400">{m.LOG_METRIC_ALL_LOGS}</p>}
				{draft.conditions.map((c, i) => (
					<ConditionRow
						key={i}
						condition={c}
						listId={listId}
						onChange={(next) => set({ conditions: draft.conditions.map((x, j) => (j === i ? next : x)) })}
						onRemove={() => set({ conditions: draft.conditions.filter((_, j) => j !== i) })}
					/>
				))}
				<Button type="button" size="sm" variant="outline" onClick={() => set({ conditions: [...draft.conditions, { field: "severity", op: "gte", values: ["error"] }] })}>
					<Plus className="mr-1 h-3.5 w-3.5" aria-hidden />
					{m.ALERTS_CONDITION_ADD}
				</Button>
			</fieldset>
			<Field label={m.LOG_METRIC_GROUP_BY} help={m.LOG_METRIC_GROUP_BY_HELP(LOG_METRIC_LIMITS.groupBy)}>
				<Input value={draft.groupText} list={`${listId}-g`} onChange={(e) => set({ groupText: e.target.value })} />
			</Field>
			<datalist id={`${listId}-g`}>
				{LOG_GROUP_FIELDS.map((f) => (
					<option key={f} value={f} />
				))}
			</datalist>
			<Field label={m.LOG_METRIC_DESCRIPTION}>
				<Input value={draft.description} maxLength={LOG_METRIC_LIMITS.descriptionLength} onChange={(e) => set({ description: e.target.value })} />
			</Field>
			<label className="flex items-center gap-2 text-sm">
				<Switch checked={draft.enabled} onCheckedChange={(enabled) => set({ enabled })} />
				{m.LOG_METRIC_ENABLED}
			</label>
			{error ? (
				<p role="alert" className="text-sm text-red-700 dark:text-red-300">
					{error}
				</p>
			) : null}
			<div className="flex gap-2">
				<Button size="sm" onClick={onSave} disabled={saving}>
					{saving ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : null}
					{m.LOG_METRIC_SAVE}
				</Button>
				<Button size="sm" variant="ghost" onClick={onCancel}>
					{m.SAVED_VIEWS_CANCEL}
				</Button>
			</div>
		</div>
	);
}

export default function LogMetrics() {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const [open, setOpen] = useState(false);
	const [metrics, setMetrics] = useState<LogMetricView[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [draft, setDraft] = useState<Draft | null>(null);
	const [saving, setSaving] = useState(false);
	const [saveError, setSaveError] = useState<string | null>(null);

	const load = useCallback(() => {
		setError(null);
		call(URL)
			.then((data) => setMetrics(Array.isArray(data) ? data : []))
			.catch((err: Error) => setError(err.message));
	}, []);

	useEffect(() => {
		if (open && metrics === null) load();
	}, [open, metrics, load]);

	const save = () => {
		if (!draft) return;
		setSaving(true);
		setSaveError(null);
		const body = {
			...(draft.id ? {} : { key: draft.key }),
			name: draft.name,
			description: draft.description,
			aggregation: draft.aggregation,
			...(draft.aggregation !== "count" ? { attribute: draft.attribute } : {}),
			conditions: draft.conditions,
			groupBy: splitList(draft.groupText),
			intervalSec: draft.intervalSec,
			enabled: draft.enabled,
		};
		call(draft.id ? `${URL}/${encodeURIComponent(draft.id)}` : URL, { method: draft.id ? "PATCH" : "POST", body: JSON.stringify(body) })
			.then(() => {
				setDraft(null);
				load();
			})
			.catch((err: Error) => setSaveError(err.message))
			.finally(() => setSaving(false));
	};

	const remove = (metric: LogMetricView) => {
		call(`${URL}/${encodeURIComponent(metric.id)}`, { method: "DELETE" })
			.then(load)
			.catch((err: Error) => setError(err.message));
	};

	const search = typeof (filter.selectedConfig as Record<string, unknown>)?.search === "string" ? String((filter.selectedConfig as Record<string, unknown>).search) : "";

	return (
		<>
			<Button size="sm" variant="outline" onClick={() => setOpen(true)}>
				<Activity className="mr-1 h-3.5 w-3.5" aria-hidden />
				{m.LOG_METRIC_BUTTON}
			</Button>
			<Sheet open={open} onOpenChange={setOpen}>
				<SheetContent className="w-full overflow-y-auto sm:max-w-xl">
					<SheetHeader>
						<SheetTitle>{m.LOG_METRIC_TITLE}</SheetTitle>
						<SheetDescription>{m.LOG_METRIC_DESCRIPTION_TEXT}</SheetDescription>
					</SheetHeader>
					<div className="mt-4 flex flex-col gap-3">
						{draft ? (
							<Editor draft={draft} onChange={setDraft} onCancel={() => setDraft(null)} onSave={save} saving={saving} error={saveError} />
						) : (
							<div>
								<Button
									size="sm"
									onClick={() => {
										setSaveError(null);
										setDraft(newDraft(search));
									}}
									disabled={(metrics?.length || 0) >= LOG_METRIC_LIMITS.perConfig}
								>
									<Plus className="mr-1 h-3.5 w-3.5" aria-hidden />
									{search ? m.LOG_METRIC_NEW_FROM_SEARCH : m.LOG_METRIC_NEW}
								</Button>
							</div>
						)}
						{error ? (
							<div role="alert" className="flex items-center justify-between gap-2 text-sm text-red-700 dark:text-red-300">
								{error}
								<Button size="sm" variant="outline" onClick={load}>
									{m.LOG_METRIC_RETRY}
								</Button>
							</div>
						) : null}
						{metrics === null && !error ? <div className="h-24 animate-pulse rounded-sm bg-stone-100 dark:bg-stone-900" aria-busy="true" /> : null}
						{metrics && !metrics.length ? <p className="text-sm text-stone-500 dark:text-stone-400">{m.LOG_METRIC_EMPTY}</p> : null}
						{metrics?.map((metric) => (
							<section key={metric.id} className="flex flex-col gap-2 rounded-md border border-stone-200 p-3 dark:border-stone-800" aria-label={metric.name}>
								<header className="flex items-start justify-between gap-2">
									<div className="min-w-0">
										<div className="flex items-center gap-2">
											<span className="truncate text-sm font-medium">{metric.name}</span>
											{!metric.enabled ? <Badge variant="outline">{m.LOG_METRIC_PAUSED}</Badge> : null}
											{metric.lastError ? <Badge variant="destructive">{m.LOG_METRIC_ERRORS[metric.lastError] || m.LOG_METRIC_ERRORS.read_failed}</Badge> : null}
										</div>
										<p className="font-mono text-xs text-stone-500 dark:text-stone-400">
											{metric.key} · {m.LOG_METRIC_AGGREGATION_LABELS[metric.aggregation]}
											{metric.attribute ? ` ${metric.attribute}` : ""} · {m.LOG_METRIC_INTERVAL_LABELS[metric.intervalSec]}
											{metric.groupBy.length ? ` · ${m.LOG_METRIC_BY(metric.groupBy.join(", "))}` : ""}
										</p>
									</div>
									<div className="flex shrink-0 gap-1">
										<Button size="icon" variant="ghost" aria-label={m.LOG_METRIC_EDIT(metric.name)} onClick={() => setDraft(fromView(metric))}>
											<Pencil className="h-4 w-4" />
										</Button>
										<Button size="icon" variant="ghost" aria-label={m.LOG_METRIC_DELETE(metric.name)} onClick={() => remove(metric)}>
											<Trash2 className="h-4 w-4" />
										</Button>
									</div>
								</header>
								<Sparkline id={metric.id} />
								<p className="text-xs text-stone-500 dark:text-stone-400">{metric.computedUntil ? m.LOG_METRIC_COMPUTED_UNTIL(new Date(metric.computedUntil).toLocaleString()) : m.LOG_METRIC_NOT_COMPUTED}</p>
							</section>
						))}
						<div className="rounded-md bg-stone-50 p-3 text-xs text-stone-600 dark:bg-stone-900 dark:text-stone-300">
							<p className="mb-1 font-medium">{m.LOG_METRIC_DASHBOARD_HINT}</p>
							<code className="block whitespace-pre-wrap break-all font-mono">{`SELECT bucket_start, labels, value FROM ${LOG_METRIC_POINTS_TABLE} FINAL WHERE metric = 'checkout.payment_errors' ORDER BY bucket_start`}</code>
							<p className="mt-2">{m.LOG_METRIC_ALERT_HINT}</p>
						</div>
					</div>
				</SheetContent>
			</Sheet>
		</>
	);
}
