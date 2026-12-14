"use client";

/**
 * SHIELD: application logs — the fields of a windowed log rule (log_health):
 * what to count, the threshold and window, then filters and groups. A
 * condition is a built-in field (service, severity, environment, logger
 * name, message text) or a log attribute typed in. The server checks every
 * field again.
 */

import { useId, useState } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import {
	LOG_ATTRIBUTE_SUGGESTIONS,
	LOG_CONDITION_OPS,
	LOG_GROUP_FIELDS,
	LOG_HEALTH_METRICS,
	LOG_RULE_OPERATORS,
	LOG_STRING_FIELDS,
	type LogCondition,
} from "@/lib/alerts/log-rules/health";
import { SPAN_RULE_LIMITS } from "@/lib/alerts/span-rules/fields";
import { Field, SELECT_CLASSES } from "./parts";
// SHIELD: query actions — a rule made from the filter bar's query keeps its clauses.
import RuleClausesField from "./rule-clauses-field";

type Params = Record<string, unknown>;

const splitList = (text: string) =>
	text
		.split(",")
		.map((v) => v.trim())
		.filter(Boolean);

const opLabel = (op: string) => {
	const m = getMessage();
	return m.ALERTS_LOG_CONDITION_OP_LABELS[op] || m.ALERTS_CONDITION_OP_LABELS[op] || op;
};

export function ConditionRow({ condition, listId, onChange, onRemove }: { condition: LogCondition; listId: string; onChange: (c: LogCondition) => void; onRemove: () => void }) {
	const m = getMessage();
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
					onChange={(e) => onChange({ ...condition, op: e.target.value as LogCondition["op"], values: e.target.value === "exists" ? [] : condition.values })}
				>
					{LOG_CONDITION_OPS.map((op) => (
						<option key={op} value={op}>
							{opLabel(op)}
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

export default function LogHealthFields({ params, onChange }: { params: Params; onChange: (p: Params) => void }) {
	const m = getMessage();
	const listId = useId();
	const metric = String(params.metric || "error_log_rate");
	const isRate = metric === "error_log_rate";
	const conditions = Array.isArray(params.conditions) ? (params.conditions as LogCondition[]) : [];
	const [groupText, setGroupText] = useState(Array.isArray(params.groupBy) ? (params.groupBy as string[]).join(", ") : "");
	const [keys, setKeys] = useState(() => conditions.map((_, i) => i));
	const [nextKey, setNextKey] = useState(conditions.length);
	const setConditions = (next: LogCondition[]) => onChange({ ...params, conditions: next });

	return (
		<div className="space-y-3">
			<datalist id={listId}>
				{LOG_STRING_FIELDS.map((field) => (
					<option key={field} value={field} label={m.ALERTS_LOG_FIELD_LABELS[field]} />
				))}
				{LOG_ATTRIBUTE_SUGGESTIONS.map((field) => (
					<option key={field} value={field} />
				))}
			</datalist>
			<div className="grid grid-cols-3 gap-2">
				<Field label={m.ALERTS_FIELD_METRIC}>
					<select className={SELECT_CLASSES} value={metric} onChange={(e) => onChange({ ...params, metric: e.target.value })}>
						{LOG_HEALTH_METRICS.map((value) => (
							<option key={value} value={value}>
								{m.LOG_HEALTH_METRIC_LABELS[value] || value}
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
				<NumberInput
					params={params}
					name="threshold"
					label={m.ALERTS_FIELD_THRESHOLD}
					help={isRate ? m.ALERTS_FIELD_THRESHOLD_RATE_HELP : undefined}
					step={isRate ? "0.01" : "1"}
					max={isRate ? 1 : undefined}
					onChange={onChange}
				/>
			</div>
			<div className="grid grid-cols-2 gap-2">
				<NumberInput params={params} name="windowSec" label={m.ALERTS_FIELD_WINDOW_SECONDS} min={SPAN_RULE_LIMITS.minWindowSec} max={SPAN_RULE_LIMITS.maxWindowSec} onChange={onChange} />
				<NumberInput params={params} name="minSamples" label={m.ALERTS_LOG_FIELD_MIN_SAMPLES} max={SPAN_RULE_LIMITS.maxMinSamples} onChange={onChange} />
			</div>
			<RuleClausesField params={params} onChange={onChange} />
			<fieldset className="space-y-2 text-sm">
				<legend className="font-medium text-stone-800 dark:text-stone-200">{m.ALERTS_LOG_FIELD_FILTERS}</legend>
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.ALERTS_LOG_FIELD_ATTRIBUTE_HINT}</p>
				{conditions.length ? (
					conditions.map((condition, index) => (
						<ConditionRow
							key={keys[index] ?? index}
							condition={condition}
							listId={listId}
							onChange={(c) => setConditions(conditions.map((x, i) => (i === index ? c : x)))}
							onRemove={() => {
								setConditions(conditions.filter((_, i) => i !== index));
								setKeys(keys.filter((_, i) => i !== index));
							}}
						/>
					))
				) : (
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.ALERTS_CONDITIONS_NONE}</p>
				)}
				<Button
					type="button"
					size="sm"
					variant="outline"
					disabled={conditions.length >= SPAN_RULE_LIMITS.maxConditions}
					onClick={() => {
						setConditions([...conditions, { field: "severity", op: "gte", values: [] }]);
						setKeys([...keys, nextKey]);
						setNextKey(nextKey + 1);
					}}
				>
					<Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden />
					{m.ALERTS_CONDITION_ADD}
				</Button>
			</fieldset>
			<Field label={m.ALERTS_FIELD_GROUP_BY} help={m.ALERTS_LOG_FIELD_GROUP_BY_HELP}>
				<Input
					value={groupText}
					list={`${listId}-groups`}
					onChange={(e) => {
						setGroupText(e.target.value);
						onChange({ ...params, groupBy: splitList(e.target.value).slice(0, SPAN_RULE_LIMITS.maxGroupBy) });
					}}
				/>
			</Field>
			<datalist id={`${listId}-groups`}>
				{LOG_GROUP_FIELDS.map((field) => (
					<option key={field} value={field} label={m.ALERTS_LOG_FIELD_LABELS[field]} />
				))}
			</datalist>
		</div>
	);
}
