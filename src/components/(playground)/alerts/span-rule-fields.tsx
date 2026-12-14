"use client";

/**
 * SHIELD: span rules — the conditions and group-by fields of the rule form.
 * A condition is a field (a built-in one, or a span attribute typed in), a
 * comparison and its values. The server checks every field again: prompts,
 * content and secrets are refused, personal attributes unless the deployment
 * allows them.
 */

import { useId, useState } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { SPAN_ATTRIBUTE_SUGGESTIONS } from "@/lib/alerts/span-rules/attributes";
import {
	SPAN_CONDITION_OPS,
	SPAN_HEALTH_METRICS,
	SPAN_NUMERIC_FIELDS,
	SPAN_RULE_LIMITS,
	SPAN_RULE_OPERATORS,
	SPAN_STRING_FIELDS,
	type SpanCondition,
} from "@/lib/alerts/span-rules/fields";
import { Field, SELECT_CLASSES } from "./parts";
import RuleClausesField from "./rule-clauses-field";

type Params = Record<string, unknown>;

const splitList = (text: string) =>
	text
		.split(",")
		.map((v) => v.trim())
		.filter(Boolean);

function conditionsOf(params: Params): SpanCondition[] {
	return Array.isArray(params.conditions) ? (params.conditions as SpanCondition[]) : [];
}

function ConditionRow({
	condition,
	listId,
	onChange,
	onRemove,
}: {
	condition: SpanCondition;
	listId: string;
	onChange: (c: SpanCondition) => void;
	onRemove: () => void;
}) {
	const m = getMessage();
	// The values as typed, so a trailing comma survives until the next value.
	const [text, setText] = useState((condition.values || []).join(", "));
	return (
		<div className="grid grid-cols-[minmax(0,1.3fr)_minmax(0,0.8fr)_minmax(0,1.3fr)_auto] items-end gap-2">
			<Field label={m.ALERTS_FIELD_CONDITION_FIELD}>
				<Input list={listId} value={condition.field} maxLength={128} onChange={(e) => onChange({ ...condition, field: e.target.value.trim() })} />
			</Field>
			<Field label={m.ALERTS_FIELD_CONDITION_OP}>
				<select
					className={SELECT_CLASSES}
					value={condition.op}
					onChange={(e) => onChange({ ...condition, op: e.target.value as SpanCondition["op"], values: e.target.value === "exists" ? [] : condition.values })}
				>
					{SPAN_CONDITION_OPS.map((op) => (
						<option key={op} value={op}>
							{m.ALERTS_CONDITION_OP_LABELS[op] || op}
						</option>
					))}
				</select>
			</Field>
			<Field label={m.ALERTS_FIELD_CONDITION_VALUES}>
				<Input
					value={condition.op === "exists" ? "" : text}
					disabled={condition.op === "exists"}
					maxLength={SPAN_RULE_LIMITS.maxValueLength * 4}
					onChange={(e) => {
						setText(e.target.value);
						onChange({ ...condition, values: splitList(e.target.value).slice(0, SPAN_RULE_LIMITS.maxConditionValues) });
					}}
				/>
			</Field>
			<Button type="button" size="sm" variant="ghost" onClick={onRemove} aria-label={m.ALERTS_CONDITION_REMOVE}>
				<X className="h-3.5 w-3.5" aria-hidden />
			</Button>
		</div>
	);
}

/** Conditions (all must match) and the group-by list, for span rule types. */
export default function SpanRuleFields({ params, onChange, conditionsLabel }: { params: Params; onChange: (p: Params) => void; conditionsLabel?: string }) {
	const m = getMessage();
	const listId = useId();
	const conditions = conditionsOf(params);
	const [groupText, setGroupText] = useState(Array.isArray(params.groupBy) ? (params.groupBy as string[]).join(", ") : "");
	// Keys keep each row's typed text when another row is removed.
	const [keys, setKeys] = useState(() => conditions.map((_, i) => i));
	const [nextKey, setNextKey] = useState(conditions.length);

	const setConditions = (next: SpanCondition[]) => onChange({ ...params, conditions: next });
	const add = () => {
		setConditions([...conditions, { field: "model", op: "eq", values: [] }]);
		setKeys([...keys, nextKey]);
		setNextKey(nextKey + 1);
	};
	const remove = (index: number) => {
		setConditions(conditions.filter((_, i) => i !== index));
		setKeys(keys.filter((_, i) => i !== index));
	};

	return (
		<div className="space-y-3">
			<datalist id={listId}>
				{[...SPAN_STRING_FIELDS, ...SPAN_NUMERIC_FIELDS].map((field) => (
					<option key={field} value={field} label={m.ALERTS_SPAN_FIELD_LABELS[field]} />
				))}
				{SPAN_ATTRIBUTE_SUGGESTIONS.map((field) => (
					<option key={field} value={field} />
				))}
			</datalist>
			<fieldset className="space-y-2 text-sm">
				<legend className="font-medium text-stone-800 dark:text-stone-200">{conditionsLabel || m.ALERTS_FIELD_CONDITIONS}</legend>
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.ALERTS_FIELD_ATTRIBUTE_HINT}</p>
				{conditions.length ? (
					conditions.map((condition, index) => (
						<ConditionRow
							key={keys[index] ?? index}
							condition={condition}
							listId={listId}
							onChange={(c) => setConditions(conditions.map((x, i) => (i === index ? c : x)))}
							onRemove={() => remove(index)}
						/>
					))
				) : (
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.ALERTS_CONDITIONS_NONE}</p>
				)}
				<Button type="button" size="sm" variant="outline" onClick={add} disabled={conditions.length >= SPAN_RULE_LIMITS.maxConditions}>
					<Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden />
					{m.ALERTS_CONDITION_ADD}
				</Button>
			</fieldset>
			<Field label={m.ALERTS_FIELD_GROUP_BY} help={m.ALERTS_FIELD_GROUP_BY_HELP}>
				<Input
					value={groupText}
					list={listId}
					onChange={(e) => {
						setGroupText(e.target.value);
						onChange({ ...params, groupBy: splitList(e.target.value).slice(0, SPAN_RULE_LIMITS.maxGroupBy) });
					}}
				/>
			</Field>
		</div>
	);
}

/** A number input bound to one param; empty stays empty until saved, so the server says what is wrong. */
function NumberInput({ params, name, label, help, onChange, step = "1", min = 0, max }: { params: Params; name: string; label: string; help?: string; onChange: (p: Params) => void; step?: string; min?: number; max?: number }) {
	return (
		<Field label={label} help={help}>
			<Input
				type="number"
				min={min}
				max={max}
				step={step}
				value={String(params[name] ?? "")}
				onChange={(e) => onChange({ ...params, [name]: e.target.value === "" ? "" : Number(e.target.value) })}
			/>
		</Field>
	);
}

/** SHIELD: windowed span-health rules: what to measure, the threshold and window, then filters and groups. */
export function SpanHealthFields({ params, onChange }: { params: Params; onChange: (p: Params) => void }) {
	const m = getMessage();
	const metric = String(params.metric || "error_rate");
	return (
		<div className="space-y-3">
			<div className="grid grid-cols-3 gap-2">
				<Field label={m.ALERTS_FIELD_METRIC}>
					<select className={SELECT_CLASSES} value={metric} onChange={(e) => onChange({ ...params, metric: e.target.value })}>
						{SPAN_HEALTH_METRICS.map((value) => (
							<option key={value} value={value}>
								{m.SPAN_HEALTH_METRIC_LABELS[value] || value}
							</option>
						))}
					</select>
				</Field>
				<Field label={m.ALERTS_FIELD_OPERATOR}>
					<select className={SELECT_CLASSES} value={String(params.operator || "gt")} onChange={(e) => onChange({ ...params, operator: e.target.value })}>
						{SPAN_RULE_OPERATORS.map((op) => (
							<option key={op} value={op}>
								{m.ALERTS_CONDITION_OP_LABELS[op] || op}
							</option>
						))}
					</select>
				</Field>
				<NumberInput
					params={params}
					name="threshold"
					label={m.ALERTS_FIELD_THRESHOLD}
					help={metric === "error_rate" ? m.ALERTS_FIELD_THRESHOLD_RATE_HELP : undefined}
					step={metric === "error_rate" ? "0.01" : metric === "cost" ? "0.01" : "1"}
					max={metric === "error_rate" ? 1 : undefined}
					onChange={onChange}
				/>
			</div>
			<div className="grid grid-cols-2 gap-2">
				<NumberInput params={params} name="windowSec" label={m.ALERTS_FIELD_WINDOW_SECONDS} min={SPAN_RULE_LIMITS.minWindowSec} max={SPAN_RULE_LIMITS.maxWindowSec} onChange={onChange} />
				<NumberInput params={params} name="minSamples" label={m.ALERTS_FIELD_MIN_SAMPLES} max={SPAN_RULE_LIMITS.maxMinSamples} onChange={onChange} />
			</div>
			{/* SHIELD: query actions — a rule made from the filter bar's query keeps its clauses. */}
			<RuleClausesField params={params} onChange={onChange} />
			<SpanRuleFields params={params} onChange={onChange} conditionsLabel={m.ALERTS_FIELD_FILTERS} />
		</div>
	);
}
