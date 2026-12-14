"use client";

/**
 * SHIELD: the detection rule builder — one screen per rule, new or saved.
 *
 * Signal → filters → aggregation and grouping → comparison → window, schedule
 * and cooldown → actions, with a preview of what the rule would have matched
 * in the last day, week or month, and the rule's version history. The
 * server validates everything again; what is disabled here is presentation.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Panel } from "@/components/(playground)/compliance/parts";
import { Empty, Failed, Field, Forbidden, Loading, SELECT_CLASSES } from "@/components/(playground)/alerts/parts";
import getMessage from "@/constants/messages";
// SHIELD: an AI analyst suggestion to raise the threshold or cooldown, filled in for review.
import { SuggestionBanner, useSuggestionPrefill } from "@/components/(playground)/analyst/suggestion-prefill";
// SHIELD: change control — banner, change comment, and revert to a version.
import { commentModeOf, notifyChangeControl, useChangeControl } from "@/components/(playground)/compliance/change-control/api";
import { ChangeCommentField, ChangeControlBanner, commentMissing } from "@/components/(playground)/compliance/change-control/parts";
import { RISK_CATEGORIES } from "@/lib/platform/governance/risk/types";
import { operatorsFor } from "@/lib/platform/rule-engine/operators";
import {
	AGGREGATES,
	isMeasured,
	BASELINE_METHODS,
	COMPARATORS,
	DETECTION_SEVERITIES,
	PREVIEW_RANGES,
	SEASONALITIES,
	// SHIELD: agent containment — whether the rule's matches name one gateway agent.
	isContainable,
	type DetectionActions,
	type DetectionDefinition,
	type DetectionKind,
	type DetectionRuleView,
	type DetectionVersionView,
	type Dimension,
	type Filter,
	type PreviewRange,
	type PreviewResult,
} from "@/lib/platform/detections/types";
import {
	DetectionApiError,
	KindBadge,
	ROW_CLASSES,
	TABLE_CLASSES,
	TD_CLASSES,
	TH_CLASSES,
	detectionApi,
	detectionChange,
	dimensionLabel,
	fieldLabel,
	matchGroup,
	measureLabel,
	signalLabel,
	useDetectionData,
	when,
	type DetectionList,
	type SignalOption,
} from "./parts";
import { cn } from "@/lib/utils";

type Draft = {
	name: string;
	description: string;
	severity: string;
	enabled: boolean;
	scheduleMinutes: number;
	cooldownMinutes: number;
	actions: DetectionActions;
	definition: DetectionDefinition;
};

const DEFAULT_ACTIONS: DetectionActions = { alert: true, risk: { enabled: false, category: "other" }, investigate: false };

export function defaultDefinition(kind: DetectionKind): DetectionDefinition {
	switch (kind) {
		case "baseline":
			return { kind, signal: "usage", filters: [], aggregate: { fn: "sum", measure: "total_tokens" }, groupBy: "person", windowMinutes: 1440, historyDays: 14, seasonality: "none", method: "ratio", threshold: 3, minVolume: 0 };
		case "sequence":
			return { kind, subject: "session", first: { signal: "agent_tool_calls", filters: [] }, then: { signal: "agent_tool_calls", filters: [] }, withinMinutes: 10, windowMinutes: 30 };
		case "first_seen":
			return { kind, signal: "usage", filters: [], field: "model", groupBy: null, lookbackDays: 30, windowMinutes: 60 };
		case "absence":
			return { kind, signal: "collector_heartbeats", filters: [], groupBy: "machine", silentMinutes: 1440, expectedDays: 1 };
		default:
			return { kind: "threshold", signal: "guard_decisions", filters: [], aggregate: { fn: "count" }, groupBy: "person", comparator: "gt", value: 10, windowMinutes: 60 };
	}
}

function draftOf(rule: DetectionRuleView): Draft {
	return {
		name: rule.name,
		description: rule.description,
		severity: rule.severity,
		enabled: rule.enabled,
		scheduleMinutes: rule.scheduleMinutes,
		cooldownMinutes: rule.cooldownMinutes,
		actions: rule.actions,
		definition: rule.definition,
	};
}

const newDraft = (kind: DetectionKind): Draft => ({
	name: "",
	description: "",
	severity: "warning",
	enabled: false,
	scheduleMinutes: 15,
	cooldownMinutes: 60,
	actions: DEFAULT_ACTIONS,
	definition: defaultDefinition(kind),
});

// ---------------------------------------------------------------- pieces

function NumberField({ label, help, value, onChange, disabled, min, max, step }: { label: string; help?: string; value: number; onChange: (n: number) => void; disabled?: boolean; min?: number; max?: number; step?: number }) {
	return (
		<Field label={label} help={help}>
			<Input type="number" value={Number.isFinite(value) ? value : ""} min={min} max={max} step={step ?? 1} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))} />
		</Field>
	);
}

function SignalSelect({ label, value, signals, onChange, disabled }: { label: string; value: string; signals: SignalOption[]; onChange: (key: string) => void; disabled?: boolean }) {
	const m = getMessage();
	return (
		<Field label={label} help={m.DETECTION_SIGNAL_HELP[value]}>
			<select className={SELECT_CLASSES} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
				{signals.map((s) => (
					<option key={s.key} value={s.key} disabled={!s.allowed}>
						{signalLabel(s.key)}
						{s.allowed ? "" : ` ${m.DETECTION_SIGNAL_NOT_ALLOWED}`}
					</option>
				))}
			</select>
		</Field>
	);
}

function DimensionSelect({ label, value, dimensions, onChange, allowNone, disabled, help }: { label: string; value: Dimension | null; dimensions: Dimension[]; onChange: (d: Dimension | null) => void; allowNone?: boolean; disabled?: boolean; help?: string }) {
	const m = getMessage();
	return (
		<Field label={label} help={help}>
			<select className={SELECT_CLASSES} value={value ?? ""} disabled={disabled} onChange={(e) => onChange((e.target.value || null) as Dimension | null)}>
				{allowNone ? <option value="">{m.DETECTION_GROUP_NONE}</option> : null}
				{dimensions.map((d) => (
					<option key={d} value={d}>
						{dimensionLabel(d)}
					</option>
				))}
			</select>
		</Field>
	);
}

function FiltersEditor({ signal, filters, onChange, disabled }: { signal: SignalOption | undefined; filters: Filter[]; onChange: (f: Filter[]) => void; disabled?: boolean }) {
	const m = getMessage();
	const fields = signal?.fields || [];
	const typeOf = (field: string) => fields.find((f) => f.key === field)?.type || "string";
	const set = (i: number, patch: Partial<Filter>) => onChange(filters.map((f, j) => (j === i ? { ...f, ...patch } : f)));
	return (
		<div className="space-y-2">
			{filters.length === 0 ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.DETECTION_FILTERS_NONE}</p> : null}
			{filters.map((f, i) => (
				<div key={i} className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_9rem_1fr_auto]">
					<select
						aria-label={m.DETECTION_FILTER_FIELD}
						className={SELECT_CLASSES}
						value={f.field}
						disabled={disabled}
						onChange={(e) => set(i, { field: e.target.value, operator: operatorsFor(typeOf(e.target.value))[0].value, value: "" })}
					>
						{fields.map((field) => (
							<option key={field.key} value={field.key}>
								{fieldLabel(field.key)}
							</option>
						))}
					</select>
					<select aria-label={m.DETECTION_FILTER_OPERATOR} className={SELECT_CLASSES} value={f.operator} disabled={disabled} onChange={(e) => set(i, { operator: e.target.value as Filter["operator"] })}>
						{operatorsFor(typeOf(f.field)).map((o) => (
							<option key={o.value} value={o.value}>
								{o.label}
							</option>
						))}
					</select>
					<Input
						aria-label={m.DETECTION_FILTER_VALUE}
						value={f.value}
						maxLength={500}
						placeholder={f.operator === "in" || f.operator === "not_in" ? m.DETECTION_FILTER_LIST_HINT : f.operator === "between" ? m.DETECTION_FILTER_BETWEEN_HINT : ""}
						disabled={disabled}
						onChange={(e) => set(i, { value: e.target.value })}
					/>
					<Button type="button" size="icon" variant="ghost" disabled={disabled} aria-label={m.DETECTION_FILTER_REMOVE} onClick={() => onChange(filters.filter((_, j) => j !== i))}>
						<Trash2 className="h-4 w-4" aria-hidden />
					</Button>
				</div>
			))}
			<Button
				type="button"
				size="sm"
				variant="outline"
				disabled={disabled || !fields.length || filters.length >= 10}
				onClick={() => onChange([...filters, { field: fields[0].key, operator: operatorsFor(fields[0].type)[0].value, value: "" }])}
			>
				<Plus className="mr-1 h-3.5 w-3.5" aria-hidden />
				{m.DETECTION_FILTER_ADD}
			</Button>
		</div>
	);
}

/** A definition moved onto another signal: filters cleared, groupings it lacks dropped. */
function onSignal(def: DetectionDefinition, signal: SignalOption): DetectionDefinition {
	if (def.kind === "sequence") return def;
	const has = (d: Dimension | null | undefined) => !!d && signal.dimensions.includes(d);
	const base = { ...def, signal: signal.key, filters: [] };
	if (base.kind === "first_seen") return { ...base, field: has(base.field) ? base.field : signal.dimensions[0], groupBy: has(base.groupBy) ? base.groupBy : null };
	if (base.kind === "absence") return { ...base, groupBy: has(base.groupBy) ? base.groupBy : null };
	const aggregate =
		isMeasured(base.aggregate.fn) && !signal.measures.includes(base.aggregate.measure || "")
			? signal.measures.length
				? { fn: base.aggregate.fn, measure: signal.measures[0] }
				: { fn: "count" as const }
			: base.aggregate.fn === "distinct" && !has(base.aggregate.dimension)
				? { fn: "count" as const }
				: base.aggregate;
	return { ...base, aggregate, groupBy: has(base.groupBy) ? base.groupBy : null } as DetectionDefinition;
}

// ---------------------------------------------------------------- definition

function DefinitionEditor({ def, signals, onChange, disabled }: { def: DetectionDefinition; signals: SignalOption[]; onChange: (d: DetectionDefinition) => void; disabled?: boolean }) {
	const m = getMessage();
	const byKey = (key: string) => signals.find((s) => s.key === key);

	if (def.kind === "sequence") {
		const a = byKey(def.first.signal);
		const b = byKey(def.then.signal);
		const shared = (a?.dimensions || []).filter((d) => (b?.dimensions || []).includes(d));
		const step = (which: "first" | "then", label: string) => {
			const current = def[which];
			const signal = byKey(current.signal);
			return (
				<div className="space-y-3 rounded-md border border-stone-200 p-3 dark:border-stone-800">
					<p className="text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{label}</p>
					<SignalSelect label={m.DETECTION_FIELD_SIGNAL} value={current.signal} signals={signals} disabled={disabled} onChange={(key) => onChange({ ...def, [which]: { signal: key, filters: [] } })} />
					<FiltersEditor signal={signal} filters={current.filters} disabled={disabled} onChange={(filters) => onChange({ ...def, [which]: { ...current, filters } })} />
				</div>
			);
		};
		return (
			<div className="space-y-4">
				<div className="grid gap-3 lg:grid-cols-2">
					{step("first", m.DETECTION_SEQUENCE_FIRST)}
					{step("then", m.DETECTION_SEQUENCE_THEN)}
				</div>
				<div className="grid gap-3 sm:grid-cols-3">
					<DimensionSelect label={m.DETECTION_FIELD_SUBJECT} help={m.DETECTION_FIELD_SUBJECT_HELP} value={shared.includes(def.subject) ? def.subject : shared[0] ?? null} dimensions={shared} disabled={disabled} onChange={(d) => d && onChange({ ...def, subject: d })} />
					<NumberField label={m.DETECTION_FIELD_WITHIN} value={def.withinMinutes} min={1} max={1440} disabled={disabled} onChange={(n) => onChange({ ...def, withinMinutes: n })} />
					<NumberField label={m.DETECTION_FIELD_WINDOW} help={m.DETECTION_FIELD_WINDOW_HELP} value={def.windowMinutes} min={5} max={10080} disabled={disabled} onChange={(n) => onChange({ ...def, windowMinutes: n })} />
				</div>
				{/* SHIELD: detections from logs — a storm, not one event, after the first step. */}
				<div className="grid gap-3 sm:grid-cols-3">
					<NumberField label={m.DETECTION_FIELD_THEN_COUNT} help={m.DETECTION_FIELD_THEN_COUNT_HELP} value={def.thenCount ?? 1} min={1} max={1000} disabled={disabled} onChange={(n) => onChange({ ...def, thenCount: n })} />
				</div>
			</div>
		);
	}

	const signal = byKey(def.signal);
	const dims = signal?.dimensions || [];
	return (
		<div className="space-y-4">
			<SignalSelect label={m.DETECTION_FIELD_SIGNAL} value={def.signal} signals={signals} disabled={disabled} onChange={(key) => signals.find((s) => s.key === key) && onChange(onSignal(def, byKey(key)!))} />
			<div>
				<p className="mb-2 text-sm font-medium text-stone-800 dark:text-stone-200">{m.DETECTION_FIELD_FILTERS}</p>
				<FiltersEditor signal={signal} filters={def.filters} disabled={disabled} onChange={(filters) => onChange({ ...def, filters })} />
			</div>

			{def.kind === "threshold" || def.kind === "baseline" ? (
				<div className="grid gap-3 sm:grid-cols-3">
					<Field label={m.DETECTION_FIELD_AGGREGATE}>
						<select
							className={SELECT_CLASSES}
							value={def.aggregate.fn}
							disabled={disabled}
							onChange={(e) => {
								const fn = e.target.value as (typeof AGGREGATES)[number];
								const aggregate = isMeasured(fn) ? { fn, measure: signal?.measures[0] } : fn === "distinct" ? { fn, dimension: dims[0] } : { fn };
								onChange({ ...def, aggregate });
							}}
						>
							{AGGREGATES.filter((fn) => (isMeasured(fn) ? !!signal?.measures.length : fn === "distinct" ? dims.length > 0 : true)).map((fn) => (
								<option key={fn} value={fn}>
									{m.DETECTION_AGGREGATE_LABELS[fn]}
								</option>
							))}
						</select>
					</Field>
					{isMeasured(def.aggregate.fn) ? (
						<Field label={m.DETECTION_FIELD_MEASURE}>
							<select className={SELECT_CLASSES} value={def.aggregate.measure} disabled={disabled} onChange={(e) => onChange({ ...def, aggregate: { fn: def.aggregate.fn, measure: e.target.value } })}>
								{(signal?.measures || []).map((x) => (
									<option key={x} value={x}>
										{measureLabel(x)}
									</option>
								))}
							</select>
						</Field>
					) : def.aggregate.fn === "distinct" ? (
						<DimensionSelect label={m.DETECTION_FIELD_DISTINCT} value={def.aggregate.dimension ?? null} dimensions={dims} disabled={disabled} onChange={(d) => d && onChange({ ...def, aggregate: { fn: "distinct", dimension: d } })} />
					) : (
						<div />
					)}
					<DimensionSelect label={m.DETECTION_FIELD_GROUP_BY} value={def.groupBy} dimensions={dims} allowNone disabled={disabled} onChange={(d) => onChange({ ...def, groupBy: d })} />
				</div>
			) : null}

			{def.kind === "threshold" ? (
				<div className="grid gap-3 sm:grid-cols-3">
					<Field label={m.DETECTION_FIELD_COMPARATOR}>
						<select className={SELECT_CLASSES} value={def.comparator} disabled={disabled} onChange={(e) => onChange({ ...def, comparator: e.target.value as typeof def.comparator })}>
							{COMPARATORS.map((c) => (
								<option key={c} value={c}>
									{m.DETECTION_COMPARATOR_LABELS[c]}
								</option>
							))}
						</select>
					</Field>
					<NumberField label={m.DETECTION_FIELD_VALUE} value={def.value} step={0.01} disabled={disabled} onChange={(n) => onChange({ ...def, value: n })} />
					<NumberField label={m.DETECTION_FIELD_WINDOW} help={m.DETECTION_FIELD_WINDOW_HELP} value={def.windowMinutes} min={5} max={10080} disabled={disabled} onChange={(n) => onChange({ ...def, windowMinutes: n })} />
				</div>
			) : null}

			{def.kind === "baseline" ? (
				<div className="grid gap-3 sm:grid-cols-3">
					<NumberField label={m.DETECTION_FIELD_WINDOW} help={m.DETECTION_FIELD_WINDOW_HELP} value={def.windowMinutes} min={5} max={10080} disabled={disabled} onChange={(n) => onChange({ ...def, windowMinutes: n })} />
					<NumberField label={m.DETECTION_FIELD_HISTORY} value={def.historyDays} min={1} max={30} disabled={disabled} onChange={(n) => onChange({ ...def, historyDays: n })} />
					<Field label={m.DETECTION_FIELD_SEASONALITY}>
						<select className={SELECT_CLASSES} value={def.seasonality} disabled={disabled} onChange={(e) => onChange({ ...def, seasonality: e.target.value as typeof def.seasonality })}>
							{SEASONALITIES.map((s) => (
								<option key={s} value={s}>
									{m.DETECTION_SEASONALITY_LABELS[s]}
								</option>
							))}
						</select>
					</Field>
					<Field label={m.DETECTION_FIELD_METHOD}>
						<select className={SELECT_CLASSES} value={def.method} disabled={disabled} onChange={(e) => onChange({ ...def, method: e.target.value as typeof def.method })}>
							{BASELINE_METHODS.map((x) => (
								<option key={x} value={x}>
									{m.DETECTION_METHOD_LABELS[x]}
								</option>
							))}
						</select>
					</Field>
					<NumberField label={def.method === "ratio" ? m.DETECTION_FIELD_RATIO : m.DETECTION_FIELD_ZSCORE} value={def.threshold} min={0.5} max={100} step={0.1} disabled={disabled} onChange={(n) => onChange({ ...def, threshold: n })} />
					<NumberField label={m.DETECTION_FIELD_MIN_VOLUME} help={m.DETECTION_FIELD_MIN_VOLUME_HELP} value={def.minVolume} min={0} step={0.01} disabled={disabled} onChange={(n) => onChange({ ...def, minVolume: n })} />
				</div>
			) : null}

			{def.kind === "first_seen" ? (
				<div className="grid gap-3 sm:grid-cols-4">
					<DimensionSelect label={m.DETECTION_FIELD_NEW_VALUE} value={def.field} dimensions={dims} disabled={disabled} onChange={(d) => d && onChange({ ...def, field: d })} />
					<DimensionSelect label={m.DETECTION_FIELD_NEW_FOR} value={def.groupBy} dimensions={dims.filter((d) => d !== def.field)} allowNone disabled={disabled} onChange={(d) => onChange({ ...def, groupBy: d })} />
					<NumberField label={m.DETECTION_FIELD_LOOKBACK} value={def.lookbackDays} min={1} max={90} disabled={disabled} onChange={(n) => onChange({ ...def, lookbackDays: n })} />
					<NumberField label={m.DETECTION_FIELD_WINDOW} help={m.DETECTION_FIELD_WINDOW_HELP} value={def.windowMinutes} min={5} max={10080} disabled={disabled} onChange={(n) => onChange({ ...def, windowMinutes: n })} />
				</div>
			) : null}

			{def.kind === "absence" ? (
				<div className="grid gap-3 sm:grid-cols-3">
					<DimensionSelect label={m.DETECTION_FIELD_GROUP_BY} value={def.groupBy} dimensions={dims} allowNone disabled={disabled} onChange={(d) => onChange({ ...def, groupBy: d })} />
					<NumberField label={m.DETECTION_FIELD_SILENT} value={def.silentMinutes} min={15} max={10080} disabled={disabled} onChange={(n) => onChange({ ...def, silentMinutes: n })} />
					<NumberField label={m.DETECTION_FIELD_EXPECTED} help={m.DETECTION_FIELD_EXPECTED_HELP} value={def.expectedDays} min={1} max={30} disabled={disabled} onChange={(n) => onChange({ ...def, expectedDays: n })} />
				</div>
			) : null}
		</div>
	);
}

// ---------------------------------------------------------------- preview

function PreviewPanel({ definition, ruleId, dirty }: { definition: DetectionDefinition; ruleId: string | null; dirty: boolean }) {
	const m = getMessage();
	const [range, setRange] = useState<PreviewRange>("24h");
	const [busy, setBusy] = useState(false);
	const [result, setResult] = useState<PreviewResult | null>(null);
	const [problem, setProblem] = useState("");

	const run = async () => {
		setBusy(true);
		setProblem("");
		try {
			// A saved, unchanged rule is previewed as stored; otherwise what is on screen.
			const body = ruleId && !dirty ? { ruleId, range } : { definition, range };
			setResult(await detectionApi<PreviewResult>("/api/rule-engine/detections/preview", { method: "POST", body: JSON.stringify(body) }));
		} catch (err) {
			setResult(null);
			setProblem(err instanceof Error ? err.message : m.DETECTION_PREVIEW_FAILED);
		} finally {
			setBusy(false);
		}
	};

	return (
		<Panel
			title={m.DETECTION_PREVIEW_TITLE}
			actions={
				<div className="flex items-center gap-2">
					<select aria-label={m.DETECTION_PREVIEW_RANGE} className={cn(SELECT_CLASSES, "h-8 w-28 text-xs")} value={range} onChange={(e) => setRange(e.target.value as PreviewRange)}>
						{(Object.keys(PREVIEW_RANGES) as PreviewRange[]).map((r) => (
							<option key={r} value={r}>
								{m.DETECTION_PREVIEW_RANGE_LABELS[r]}
							</option>
						))}
					</select>
					<Button size="sm" variant="outline" className="h-8" disabled={busy} onClick={run}>
						{busy ? m.DETECTION_PREVIEW_RUNNING : m.DETECTION_PREVIEW_RUN}
					</Button>
				</div>
			}
		>
			<p className="mb-3 text-xs text-stone-500 dark:text-stone-400">{m.DETECTION_PREVIEW_HELP}</p>
			{problem ? (
				<p role="alert" className="text-sm text-red-700 dark:text-red-400">
					{problem}
				</p>
			) : null}
			{busy ? <Loading /> : null}
			{!busy && result ? (
				<div className="space-y-2">
					{result.unavailable.length ? <p className="text-xs text-amber-700 dark:text-amber-400">{m.DETECTION_PREVIEW_UNAVAILABLE(result.unavailable.map(signalLabel).join(", "))}</p> : null}
					{result.matches.length === 0 ? (
						<Empty>{m.DETECTION_PREVIEW_NONE}</Empty>
					) : (
						<div className="overflow-x-auto">
							<p className="mb-2 text-xs text-stone-600 dark:text-stone-300">{m.DETECTION_PREVIEW_COUNT(result.matches.length, result.truncated)}</p>
							<table className={TABLE_CLASSES}>
								<thead>
									<tr>
										<th className={TH_CLASSES}>{m.DETECTION_PREVIEW_GROUP}</th>
										<th className={TH_CLASSES}>{m.DETECTION_PREVIEW_VALUE}</th>
										<th className={TH_CLASSES}>{m.DETECTION_PREVIEW_EVENTS}</th>
										<th className={TH_CLASSES}>{m.DETECTION_PREVIEW_WHEN}</th>
									</tr>
								</thead>
								<tbody>
									{result.matches.map((match, i) => (
										<tr key={`${match.groupKey}:${match.windowEnd}:${i}`} className={ROW_CLASSES}>
											<td className={`${TD_CLASSES} break-all`}>{matchGroup(match)}</td>
											<td className={`${TD_CLASSES} whitespace-nowrap`}>
												{Number(match.value.toFixed(3))}
												{match.baseline ? <span className="ml-1 text-xs text-stone-500 dark:text-stone-400">{m.DETECTION_PREVIEW_BASELINE(match.baseline.mean, match.baseline.score)}</span> : null}
											</td>
											<td className={TD_CLASSES}>{match.count}</td>
											<td className={`${TD_CLASSES} whitespace-nowrap text-xs`}>
												{when(match.firstAt)}
												{match.lastAt && match.lastAt !== match.firstAt ? ` → ${when(match.lastAt)}` : ""}
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					)}
				</div>
			) : null}
		</Panel>
	);
}

function VersionsPanel({ versions, ruleId, canRevert, onReverted }: { versions: DetectionVersionView[]; ruleId: string; canRevert: boolean; onReverted: () => void }) {
	const m = getMessage();
	// SHIELD: change control — revert to a version, with the comment the organisation asks for.
	const [control] = useChangeControl();
	const mode = commentModeOf(control);
	const [reverting, setReverting] = useState<number | null>(null);
	const [comment, setComment] = useState("");
	const [busy, setBusy] = useState(false);
	const latest = versions[0]?.version;
	const revert = async (version: number) => {
		setBusy(true);
		try {
			const { submitted } = await detectionChange(`/api/rule-engine/detections/${encodeURIComponent(ruleId)}/revert`, {
				method: "POST",
				body: JSON.stringify({ version, ...(comment.trim() ? { changeComment: comment.trim() } : {}) }),
			});
			toast.success(submitted ? m.CHANGE_SUBMITTED_TOAST : m.DETECTION_VERSION_REVERTED_TOAST, { id: "detections" });
			setReverting(null);
			setComment("");
			notifyChangeControl();
			onReverted();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.DETECTION_SAVE_FAILED, { id: "detections" });
		} finally {
			setBusy(false);
		}
	};
	return (
		<Panel title={m.DETECTION_VERSIONS_TITLE}>
			{versions.length === 0 ? (
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.DETECTION_VERSIONS_NONE}</p>
			) : (
				<ol className="space-y-2">
					{versions.map((v) => (
						<li key={v.version} className="space-y-2 text-sm">
							<div className="flex flex-wrap items-baseline justify-between gap-2">
								<span className="font-medium text-stone-800 dark:text-stone-200">
									{m.DETECTION_VERSION_LABEL(v.version)} · {m.DETECTION_CHANGE_LABELS[v.change] || v.change}
								</span>
								<span className="flex items-center gap-2 text-xs text-stone-500 dark:text-stone-400">
									{when(v.createdAt)}
									{v.changedBy ? ` · ${m.DETECTION_VERSION_BY(v.changedBy)}` : ""}
									{v.approvedBy ? ` · ${m.DETECTION_VERSION_APPROVED_BY(v.approvedBy)}` : ""}
									{canRevert && v.version !== latest ? (
										<Button size="sm" variant="outline" disabled={busy} onClick={() => setReverting(reverting === v.version ? null : v.version)}>
											{m.DETECTION_VERSION_REVERT}
										</Button>
									) : null}
								</span>
							</div>
							{v.comment ? <p className="text-xs text-stone-600 dark:text-stone-300">{v.comment}</p> : null}
							{reverting === v.version ? (
								<div className="space-y-2 rounded-md border border-stone-200 p-3 dark:border-stone-800">
									<ChangeCommentField mode={mode} value={comment} onChange={setComment} disabled={busy} />
									<div className="flex justify-end gap-2">
										<Button size="sm" variant="ghost" disabled={busy} onClick={() => setReverting(null)}>
											{m.CHANGE_CANCEL}
										</Button>
										<Button size="sm" disabled={busy || commentMissing(mode, comment)} onClick={() => revert(v.version)}>
											{m.DETECTION_VERSION_REVERT}
										</Button>
									</div>
								</div>
							) : null}
						</li>
					))}
				</ol>
			)}
		</Panel>
	);
}

// ---------------------------------------------------------------- the screen

export default function DetectionBuilder({ ruleId, initialKind }: { ruleId: string | null; initialKind: DetectionKind }) {
	const m = getMessage();
	const router = useRouter();
	const [list, reloadList] = useDetectionData<DetectionList>("/api/rule-engine/detections");
	const [detail, reloadDetail] = useDetectionData<{ rule: DetectionRuleView; versions: DetectionVersionView[] }>(ruleId ? `/api/rule-engine/detections/${encodeURIComponent(ruleId)}` : null);
	const [draft, setDraft] = useState<Draft>(() => newDraft(initialKind));
	const [saved, setSaved] = useState<string>("");
	const [busy, setBusy] = useState(false);
	const [problem, setProblem] = useState("");
	// SHIELD: change control — the comment a save carries, when asked for.
	const [control] = useChangeControl();
	const commentMode = commentModeOf(control);
	const [comment, setComment] = useState("");

	useEffect(() => {
		if (detail.state === "ready") {
			const next = draftOf(detail.data.rule);
			setDraft(next);
			setSaved(JSON.stringify(next));
		}
	}, [detail]);

	// SHIELD: once the saved rule is in, the suggested threshold or cooldown goes into the draft; nothing is saved until Save.
	const prefill = useSuggestionPrefill<{ rule?: { id: string; definition: DetectionDefinition; cooldownMinutes: number } }>();
	const filled = useRef(false);
	useEffect(() => {
		if (filled.current || prefill.state !== "ready" || detail.state !== "ready") return;
		const proposed = prefill.proposed.rule;
		if (!proposed || proposed.id !== ruleId) return;
		filled.current = true;
		setDraft((d) => ({ ...d, definition: proposed.definition, cooldownMinutes: proposed.cooldownMinutes }));
	}, [prefill, detail, ruleId]);

	const dirty = useMemo(() => JSON.stringify(draft) !== saved, [draft, saved]);

	if (list.state === "loading" || (ruleId && detail.state === "loading")) return <Loading />;
	if (list.state === "forbidden") return <Forbidden message={list.message} />;
	if (list.state === "error") return <Failed message={list.message} onRetry={reloadList} />;
	if (ruleId && detail.state === "forbidden") return <Forbidden message={detail.message} />;
	if (ruleId && detail.state === "error") return <Failed message={detail.message} onRetry={reloadDetail} />;

	const { signals, canManage, canContain } = list.data;
	const readOnly = !canManage;
	// SHIELD: agent containment — turning it on needs the kill switch's permission and a rule that names one gateway agent; turning it off never does.
	const containable = isContainable(draft.definition, new Set(signals.filter((s) => s.agentIdentity).map((s) => s.key)));
	const containBlocked = !canContain ? m.DETECTION_ACTION_CONTAIN_FORBIDDEN : !containable ? m.DETECTION_ACTION_CONTAIN_UNSUPPORTED : "";
	const rule = detail.state === "ready" ? detail.data.rule : null;
	const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));

	const save = async () => {
		setBusy(true);
		setProblem("");
		try {
			const body = JSON.stringify(comment.trim() ? { ...draft, changeComment: comment.trim() } : draft);
			// SHIELD: change control — with approval required the save waits for it.
			if (ruleId) {
				const { submitted } = await detectionChange<DetectionRuleView>(`/api/rule-engine/detections/${encodeURIComponent(ruleId)}`, { method: "PATCH", body });
				toast.success(submitted ? m.CHANGE_SUBMITTED_TOAST : m.DETECTION_SAVED_TOAST, { id: "detections" });
				setComment("");
				notifyChangeControl();
				reloadDetail();
			} else {
				const { data: created, submitted } = await detectionChange<DetectionRuleView>("/api/rule-engine/detections", { method: "POST", body });
				setComment("");
				notifyChangeControl();
				if (submitted || !created) {
					toast.success(m.CHANGE_SUBMITTED_TOAST, { id: "detections" });
					router.push("/rule-engine");
				} else {
					toast.success(m.DETECTION_CREATED_TOAST, { id: "detections" });
					router.replace(`/rule-engine/detections/${created.id}`);
				}
			}
		} catch (err) {
			const path = err instanceof DetectionApiError && err.detail?.path ? ` (${err.detail.path})` : "";
			setProblem(`${err instanceof Error ? err.message : m.DETECTION_SAVE_FAILED}${path}`);
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="space-y-4">
			<SuggestionBanner prefill={prefill} />
			<ChangeControlBanner />
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex items-center gap-2">
					<KindBadge kind={draft.definition.kind} />
					<span className="text-sm text-stone-600 dark:text-stone-300">{m.DETECTION_KIND_HELP[draft.definition.kind]}</span>
				</div>
				{rule ? (
					<span className="text-xs text-stone-500 dark:text-stone-400">
						{m.DETECTION_RUN_STATE(when(rule.lastRunAt), rule.lastMatchAt ? when(rule.lastMatchAt) : m.DETECTION_NEVER, rule.nextRunAt ? when(rule.nextRunAt) : m.DETECTION_NOT_SCHEDULED)}
					</span>
				) : null}
			</div>
			{readOnly ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.DETECTION_READ_ONLY}</p> : null}
			{rule?.lastError ? (
				<p role="alert" className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
					{m.DETECTION_LAST_ERROR(rule.lastError)}
				</p>
			) : null}

			<Panel title={m.DETECTION_SECTION_BASICS}>
				<div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
					<Field label={m.RULE_ENGINE_NAME}>
						<Input value={draft.name} maxLength={120} disabled={readOnly} onChange={(e) => set("name", e.target.value)} />
					</Field>
					<Field label={m.DETECTION_COLUMN_SEVERITY}>
						<select className={SELECT_CLASSES} value={draft.severity} disabled={readOnly} onChange={(e) => set("severity", e.target.value)}>
							{DETECTION_SEVERITIES.map((s) => (
								<option key={s} value={s}>
									{m.DETECTION_SEVERITY_LABELS[s]}
								</option>
							))}
						</select>
					</Field>
				</div>
				<div className="mt-3">
					<Field label={m.RULE_ENGINE_DESCRIPTION}>
						<Textarea value={draft.description} maxLength={1000} rows={2} disabled={readOnly} onChange={(e) => set("description", e.target.value)} />
					</Field>
				</div>
			</Panel>

			<Panel title={m.DETECTION_SECTION_DEFINITION}>
				<DefinitionEditor def={draft.definition} signals={signals} disabled={readOnly} onChange={(definition) => set("definition", definition)} />
			</Panel>

			<Panel title={m.DETECTION_SECTION_SCHEDULE}>
				<div className="grid gap-3 sm:grid-cols-3">
					<NumberField label={m.DETECTION_FIELD_SCHEDULE} help={m.DETECTION_FIELD_SCHEDULE_HELP} value={draft.scheduleMinutes} min={5} max={1440} disabled={readOnly} onChange={(n) => set("scheduleMinutes", n)} />
					<NumberField label={m.DETECTION_FIELD_COOLDOWN} help={m.DETECTION_FIELD_COOLDOWN_HELP} value={draft.cooldownMinutes} min={0} max={10080} disabled={readOnly} onChange={(n) => set("cooldownMinutes", n)} />
					<label className="flex items-center gap-2 self-end pb-2 text-sm text-stone-800 dark:text-stone-200">
						<Switch checked={draft.enabled} disabled={readOnly} onCheckedChange={(v) => set("enabled", v)} />
						{m.DETECTION_FIELD_ENABLED}
					</label>
				</div>
			</Panel>

			<Panel title={m.DETECTION_SECTION_ACTIONS}>
				<div className="space-y-3">
					<label className="flex items-start gap-2 text-sm text-stone-800 dark:text-stone-200">
						<Switch checked={draft.actions.alert} disabled={readOnly} onCheckedChange={(v) => set("actions", { ...draft.actions, alert: v })} />
						<span>
							{m.DETECTION_ACTION_ALERT}
							<span className="block text-xs text-stone-500 dark:text-stone-400">{m.DETECTION_ACTION_ALERT_HELP}</span>
						</span>
					</label>
					<div className="flex flex-wrap items-start gap-3">
						<label className="flex items-start gap-2 text-sm text-stone-800 dark:text-stone-200">
							<Switch checked={draft.actions.risk.enabled} disabled={readOnly} onCheckedChange={(v) => set("actions", { ...draft.actions, risk: { ...draft.actions.risk, enabled: v } })} />
							<span>
								{m.DETECTION_ACTION_RISK}
								<span className="block text-xs text-stone-500 dark:text-stone-400">{m.DETECTION_ACTION_RISK_HELP}</span>
							</span>
						</label>
						{draft.actions.risk.enabled ? (
							<select aria-label={m.DETECTION_ACTION_RISK_CATEGORY} className={cn(SELECT_CLASSES, "w-56")} value={draft.actions.risk.category} disabled={readOnly} onChange={(e) => set("actions", { ...draft.actions, risk: { enabled: true, category: e.target.value } })}>
								{RISK_CATEGORIES.map((c) => (
									<option key={c} value={c}>
										{m.RISK_CATEGORY_LABELS[c] || c}
									</option>
								))}
							</select>
						) : null}
					</div>
					<label className="flex items-start gap-2 text-sm text-stone-800 dark:text-stone-200">
						<Switch checked={draft.actions.investigate} disabled={readOnly} onCheckedChange={(v) => set("actions", { ...draft.actions, investigate: v })} />
						<span>
							{m.DETECTION_ACTION_INVESTIGATE}
							<span className="block text-xs text-stone-500 dark:text-stone-400">{m.DETECTION_ACTION_INVESTIGATE_HELP}</span>
						</span>
					</label>
					{/* SHIELD: security cases — each match opens (or adds to) a case to be worked. */}
					<label className="flex items-start gap-2 text-sm text-stone-800 dark:text-stone-200">
						<Switch
							checked={!!draft.actions.case}
							disabled={readOnly}
							onCheckedChange={(v) => {
								const { case: _drop, ...rest } = draft.actions;
								void _drop;
								set("actions", v ? { ...rest, case: true } : rest);
							}}
						/>
						<span>
							{m.DETECTION_ACTION_CASE}
							<span className="block text-xs text-stone-500 dark:text-stone-400">{m.DETECTION_ACTION_CASE_HELP}</span>
						</span>
					</label>
					{/* SHIELD: agent containment — each match pulls the matched gateway agent's kill switch. */}
					<label className="flex items-start gap-2 text-sm text-stone-800 dark:text-stone-200">
						<Switch
							checked={!!draft.actions.contain}
							disabled={readOnly || (!draft.actions.contain && !!containBlocked)}
							aria-describedby="detection-contain-help"
							onCheckedChange={(v) => {
								const { contain: _drop, ...rest } = draft.actions;
								void _drop;
								set("actions", v ? { ...rest, contain: true } : rest);
							}}
						/>
						<span>
							{m.DETECTION_ACTION_CONTAIN}
							<span id="detection-contain-help" className="block text-xs text-stone-500 dark:text-stone-400">
								{m.DETECTION_ACTION_CONTAIN_HELP}
							</span>
							{!readOnly && containBlocked ? <span className="block text-xs text-amber-700 dark:text-amber-400">{containBlocked}</span> : null}
						</span>
					</label>
				</div>
			</Panel>

			{problem ? (
				<p role="alert" className="text-sm text-red-700 dark:text-red-400">
					{problem}
				</p>
			) : null}
			{!readOnly && (!ruleId || dirty) ? <ChangeCommentField mode={commentMode} value={comment} onChange={setComment} disabled={busy} /> : null}
			{!readOnly ? (
				<div className="flex justify-end gap-2">
					<Button variant="outline" onClick={() => router.push("/rule-engine")}>
						{m.DETECTION_BACK}
					</Button>
					<Button disabled={busy || (!!ruleId && !dirty) || commentMissing(commentMode, comment)} onClick={save}>
						{busy ? m.DETECTION_SAVING : ruleId ? m.DETECTION_SAVE : m.DETECTION_CREATE}
					</Button>
				</div>
			) : null}

			<PreviewPanel definition={draft.definition} ruleId={ruleId} dirty={dirty} />
			{detail.state === "ready" && ruleId ? <VersionsPanel versions={detail.data.versions} ruleId={ruleId} canRevert={!readOnly} onReverted={reloadDetail} /> : null}
		</div>
	);
}
