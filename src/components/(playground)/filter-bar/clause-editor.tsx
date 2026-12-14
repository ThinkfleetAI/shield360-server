"use client";

// SHIELD: shared filter bar — building or editing one clause in three steps:
// a field (with how many records carry it), an operator, then values (with
// counts). Counts are read when a step opens; typing works without them.

import { useMemo, useState } from "react";
import { ArrowLeft, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import {
	FILTER_KEY_PATTERN,
	FILTER_OPS,
	MAX_FILTER_KEY,
	MAX_FILTER_VALUE,
	MAX_FILTER_VALUES,
	VALUELESS_OPS,
	type FilterClause,
	type FilterOp,
	type FilterScope,
	type FilterSignal,
} from "@/lib/platform/filter-query/model";
import { fieldLabel, opLabel } from "./labels";
import { useFieldKeys, useFieldValues, type CountState } from "./use-field-counts";

type Step = "field" | "op" | "values";
type Field = { scope: FilterScope; key: string };

/** Operators offered for a field: the message is searched, not matched. */
export function opsFor(field: Field): FilterOp[] {
	if (field.scope === "field" && field.key === "body") return ["contains", "not_contains"];
	if (field.scope === "field") return ["is", "is_not", "contains", "not_contains", "exists", "not_exists"];
	return [...FILTER_OPS];
}

function CountNote({ state }: { state: CountState<unknown> }) {
	const m = getMessage();
	if (state.status === "loading") return <p className="px-1 py-1 text-xs text-stone-500 dark:text-stone-400" role="status">{m.FILTER_BAR_LOADING}</p>;
	if (state.status === "error") return <p className="px-1 py-1 text-xs text-rose-700 dark:text-rose-300" role="alert">{m.FILTER_BAR_COUNTS_FAILED}</p>;
	if (state.status === "unsupported") return <p className="px-1 py-1 text-xs text-stone-500 dark:text-stone-400">{m.FILTER_BAR_COUNTS_UNSUPPORTED}</p>;
	if (state.status === "ready") return <p className="px-1 py-1 text-[11px] text-stone-400 dark:text-stone-500">{m.FILTER_BAR_COUNT_WINDOW(state.clamped)}</p>;
	return null;
}

const itemClass =
	"flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1 text-left text-xs text-stone-700 hover:bg-stone-100 focus-visible:bg-stone-100 focus-visible:outline-hidden dark:text-stone-200 dark:hover:bg-stone-800 dark:focus-visible:bg-stone-800";

export default function ClauseEditor({
	signal,
	countBody,
	initial,
	onDone,
	onCancel,
}: {
	signal: FilterSignal;
	countBody: () => Record<string, unknown>;
	/** The clause being edited; starts at its values. */
	initial?: FilterClause;
	onDone: (clause: FilterClause) => void;
	onCancel: () => void;
}) {
	const m = getMessage();
	const [step, setStep] = useState<Step>(initial ? (VALUELESS_OPS.includes(initial.op) ? "op" : "values") : "field");
	const [field, setField] = useState<Field | null>(initial ? { scope: initial.scope, key: initial.key } : null);
	const [op, setOp] = useState<FilterOp>(initial?.op || "is");
	const [values, setValues] = useState<string[]>(initial?.values || []);
	const [find, setFind] = useState("");

	const keys = useFieldKeys(signal, countBody, step === "field");
	const valueCounts = useFieldValues(signal, countBody, step === "values" && field ? field : null);

	const needle = find.trim().toLowerCase();
	const shownKeys = useMemo(
		() => keys.items.filter((k) => !needle || k.key.toLowerCase().includes(needle) || fieldLabel(k.scope, k.key).toLowerCase().includes(needle)).slice(0, 60),
		[keys.items, needle]
	);
	const typedKey = find.trim();
	const canTypeKey = typedKey.length > 0 && typedKey.length <= MAX_FILTER_KEY && FILTER_KEY_PATTERN.test(typedKey) && !keys.items.some((k) => k.scope !== "field" && k.key === typedKey);

	const chooseField = (next: Field) => {
		setField(next);
		const ops = opsFor(next);
		setOp(ops.includes(op) ? op : ops[0]);
		setValues([]);
		setFind("");
		setStep("op");
	};
	const chooseOp = (next: FilterOp) => {
		setOp(next);
		setFind("");
		if (VALUELESS_OPS.includes(next) && field) {
			onDone({ ...field, op: next, values: [] });
			return;
		}
		setStep("values");
	};
	const toggleValue = (value: string) =>
		setValues((list) => (list.includes(value) ? list.filter((v) => v !== value) : [...list, value].slice(0, MAX_FILTER_VALUES)));
	const typedValue = find.trim();
	const canTypeValue = typedValue.length > 0 && typedValue.length <= MAX_FILTER_VALUE && !values.includes(typedValue);
	const apply = () => {
		const list = canTypeValue && !values.length ? [typedValue] : values;
		if (field && list.length) onDone({ ...field, op, values: list });
	};

	const back = () => {
		setFind("");
		setStep(step === "values" ? "op" : "field");
	};

	return (
		<div className="flex w-full flex-col gap-2" data-testid="clause-editor">
			<div className="flex items-center gap-2 text-xs font-medium text-stone-600 dark:text-stone-300">
				{step !== "field" ? (
					<Button type="button" variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={back} aria-label={m.FILTER_BAR_BACK} title={m.FILTER_BAR_BACK}>
						<ArrowLeft className="h-3.5 w-3.5" aria-hidden />
					</Button>
				) : null}
				<span>{step === "field" ? m.FILTER_BAR_PICK_FIELD : step === "op" ? m.FILTER_BAR_PICK_OPERATOR : m.FILTER_BAR_PICK_VALUES}</span>
				{field && step !== "field" ? <span className="truncate font-mono text-stone-500 dark:text-stone-400">{fieldLabel(field.scope, field.key)}</span> : null}
			</div>

			{step === "field" ? (
				<>
					<input
						autoFocus
						value={find}
						onChange={(e) => setFind(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter" && canTypeKey) chooseField({ scope: "attribute", key: typedKey });
						}}
						placeholder={m.FILTER_BAR_FIND_FIELD}
						aria-label={m.FILTER_BAR_FIND_FIELD}
						maxLength={MAX_FILTER_KEY}
						className="h-8 w-full rounded-md border border-stone-200 bg-white px-2 text-xs text-stone-900 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-amber-500 dark:border-stone-700 dark:bg-stone-950 dark:text-stone-100"
					/>
					<CountNote state={keys} />
					<ul role="listbox" aria-label={m.FILTER_BAR_PICK_FIELD} className="max-h-64 overflow-y-auto">
						{shownKeys.map((k) => (
							<li key={`${k.scope}:${k.key}`}>
								<button type="button" role="option" aria-selected={false} className={itemClass} onClick={() => chooseField({ scope: k.scope, key: k.key })}>
									<span className="min-w-0 truncate">
										<span className="mr-1.5 text-[10px] uppercase tracking-wide text-stone-400">{m.FILTER_BAR_SCOPE_LABELS[k.scope]}</span>
										{fieldLabel(k.scope, k.key)}
									</span>
									{k.count !== null ? <span className="shrink-0 tabular-nums text-stone-400">{m.FILTER_BAR_COUNT(k.count)}</span> : null}
								</button>
							</li>
						))}
						{canTypeKey ? (
							<>
								<li>
									<button type="button" role="option" aria-selected={false} className={itemClass} onClick={() => chooseField({ scope: "attribute", key: typedKey })}>
										<span className="truncate">{m.FILTER_BAR_SCOPE_LABELS.attribute}: {m.FILTER_BAR_USE_VALUE(typedKey)}</span>
									</button>
								</li>
								<li>
									<button type="button" role="option" aria-selected={false} className={itemClass} onClick={() => chooseField({ scope: "resource", key: typedKey })}>
										<span className="truncate">{m.FILTER_BAR_SCOPE_LABELS.resource}: {m.FILTER_BAR_USE_VALUE(typedKey)}</span>
									</button>
								</li>
							</>
						) : null}
						{keys.status === "ready" && !shownKeys.length && !canTypeKey ? <li className="px-2 py-1 text-xs text-stone-500">{m.FILTER_BAR_NO_FIELDS}</li> : null}
					</ul>
				</>
			) : null}

			{step === "op" && field ? (
				<ul role="listbox" aria-label={m.FILTER_BAR_PICK_OPERATOR}>
					{opsFor(field).map((o) => (
						<li key={o}>
							<button type="button" role="option" aria-selected={o === op} className={itemClass} onClick={() => chooseOp(o)} autoFocus={o === op}>
								<span>{opLabel(o)}</span>
								{o === op ? <Check className="h-3.5 w-3.5" aria-hidden /> : null}
							</button>
						</li>
					))}
				</ul>
			) : null}

			{step === "values" && field ? (
				<>
					<input
						autoFocus
						value={find}
						onChange={(e) => setFind(e.target.value)}
						onKeyDown={(e) => {
							if (e.key !== "Enter") return;
							e.preventDefault();
							if (canTypeValue && values.length) {
								toggleValue(typedValue);
								setFind("");
							} else apply();
						}}
						placeholder={m.FILTER_BAR_FIND_VALUE}
						aria-label={m.FILTER_BAR_FIND_VALUE}
						maxLength={MAX_FILTER_VALUE}
						className="h-8 w-full rounded-md border border-stone-200 bg-white px-2 text-xs text-stone-900 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-amber-500 dark:border-stone-700 dark:bg-stone-950 dark:text-stone-100"
					/>
					<CountNote state={valueCounts} />
					<ul role="listbox" aria-multiselectable aria-label={m.FILTER_BAR_PICK_VALUES} className="max-h-64 overflow-y-auto">
						{canTypeValue ? (
							<li>
								<button type="button" role="option" aria-selected={false} className={itemClass} onClick={() => { toggleValue(typedValue); setFind(""); }}>
									<span className="truncate">{m.FILTER_BAR_USE_VALUE(typedValue)}</span>
								</button>
							</li>
						) : null}
						{[...values.filter((v) => !valueCounts.items.some((c) => c.value === v)).map((v) => ({ value: v, count: null as number | null })), ...valueCounts.items]
							.filter((v) => !needle || v.value.toLowerCase().includes(needle))
							.map((v) => (
								<li key={v.value}>
									<button type="button" role="option" aria-selected={values.includes(v.value)} className={itemClass} onClick={() => toggleValue(v.value)}>
										<span className="flex min-w-0 items-center gap-1.5">
											<span aria-hidden className={`inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-sm border ${values.includes(v.value) ? "border-stone-900 bg-stone-900 text-white dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900" : "border-stone-300 dark:border-stone-600"}`}>
												{values.includes(v.value) ? <Check className="h-2.5 w-2.5" /> : null}
											</span>
											<span className="truncate font-mono">{v.value}</span>
										</span>
										{v.count !== null ? <span className="shrink-0 tabular-nums text-stone-400">{m.FILTER_BAR_COUNT(v.count)}</span> : null}
									</button>
								</li>
							))}
						{valueCounts.status === "ready" && !valueCounts.items.length && !values.length && !canTypeValue ? (
							<li className="px-2 py-1 text-xs text-stone-500">{m.FILTER_BAR_NO_VALUES}</li>
						) : null}
					</ul>
					<div className="flex justify-end gap-2">
						<Button type="button" variant="ghost" size="sm" className="h-7 text-xs" onClick={onCancel}>
							{m.FILTER_BAR_CANCEL}
						</Button>
						<Button type="button" size="sm" className="h-7 text-xs" onClick={apply} disabled={!values.length && !canTypeValue}>
							{m.FILTER_BAR_APPLY}
						</Button>
					</div>
				</>
			) : null}
		</div>
	);
}
