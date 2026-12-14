"use client";

/**
 * SHIELD: runtime protection (RASP) — one custom rule as a sentence: "when"
 * these conditions all match. It edits conditions only; the editor turns them
 * into the rule's expression (lib/security/rasp/rule-builder.ts).
 */

import { useState } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { RULE_BUILDER_FIELDS, RULE_BUILDER_OPS, blankCondition, type RuleBuilderField, type RuleBuilderOp, type RuleCondition } from "@/lib/security/rasp/rule-builder";
import { RASP_ATTACK_TYPES } from "@/lib/security/rasp/types";

const SELECT =
	"h-8 rounded-md border border-stone-200 bg-white px-2 text-sm text-stone-900 disabled:cursor-not-allowed disabled:opacity-60 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100";
const LABEL = "text-xs font-medium text-stone-700 dark:text-stone-300";
const HINT = "text-xs text-stone-500 dark:text-stone-400";
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

type TryRequest = { method: string; path: string; ip: string };

export default function RuleBuilder({
	idBase,
	conditions,
	disabled,
	onChange,
	onTry,
}: {
	idBase: string;
	conditions: RuleCondition[] | null;
	disabled: boolean;
	onChange: (conditions: RuleCondition[]) => void;
	onTry: (request: TryRequest) => void;
}) {
	const m = getMessage();
	const [probe, setProbe] = useState<TryRequest>({ method: "GET", path: "/admin/users", ip: "203.0.113.7" });
	if (!conditions) return <p className={HINT}>{m.RASP_RULES_TOO_COMPLEX}</p>;
	const rows = conditions.length ? conditions : [blankCondition()];
	const set = (index: number, next: RuleCondition) => onChange(rows.map((c, i) => (i === index ? next : c)));

	return (
		<div className="flex flex-col gap-2 rounded-md bg-stone-50 p-2 dark:bg-stone-950">
			{rows.map((c, index) => (
				<div key={index} className="flex flex-wrap items-center gap-1.5">
					<span className={`w-10 ${LABEL}`}>{index === 0 ? m.RASP_RULES_WHEN : m.RASP_RULES_AND}</span>
					<select
						aria-label={m.RASP_RULES_CONDITION_FIELD}
						className={SELECT}
						value={c.field}
						disabled={disabled}
						onChange={(e) => set(index, blankCondition(e.target.value as RuleBuilderField))}
					>
						{RULE_BUILDER_FIELDS.map((f) => (
							<option key={f} value={f}>
								{m.RASP_RULES_FIELD_LABELS[f]}
							</option>
						))}
					</select>
					{c.field === "header" || c.field === "query" ? (
						<Input
							aria-label={m.RASP_RULES_CONDITION_KEY}
							className="h-8 w-36"
							value={c.key ?? ""}
							disabled={disabled}
							placeholder={m.RASP_RULES_KEY_PLACEHOLDERS[c.field]}
							onChange={(e) => set(index, { ...c, key: e.target.value })}
						/>
					) : null}
					{RULE_BUILDER_OPS[c.field].length > 1 ? (
						<select aria-label={m.RASP_RULES_CONDITION_OP} className={SELECT} value={c.op} disabled={disabled} onChange={(e) => set(index, { ...c, op: e.target.value as RuleBuilderOp })}>
							{RULE_BUILDER_OPS[c.field].map((op) => (
								<option key={op} value={op}>
									{m.RASP_RULES_OP_LABELS[op]}
								</option>
							))}
						</select>
					) : (
						<span className="text-sm text-stone-700 dark:text-stone-300">{m.RASP_RULES_OP_LABELS[c.op]}</span>
					)}
					{c.field === "attack" ? (
						<select aria-label={m.RASP_RULES_CONDITION_VALUE} className={SELECT} value={c.value} disabled={disabled} onChange={(e) => set(index, { ...c, value: e.target.value })}>
							<option value="" />
							{RASP_ATTACK_TYPES.map((a) => (
								<option key={a} value={a}>
									{m.RASP_ATTACK_LABELS[a] ?? a}
								</option>
							))}
						</select>
					) : (
						<Input
							aria-label={m.RASP_RULES_CONDITION_VALUE}
							className="h-8 min-w-0 flex-1 font-mono text-xs"
							value={c.value}
							disabled={disabled}
							placeholder={m.RASP_RULES_VALUE_PLACEHOLDERS[c.field]}
							onChange={(e) => set(index, { ...c, value: e.target.value })}
						/>
					)}
					{rows.length > 1 ? (
						<Button size="sm" variant="ghost" disabled={disabled} aria-label={m.RASP_RULES_REMOVE_CONDITION} onClick={() => onChange(rows.filter((_, i) => i !== index))}>
							<X className="h-4 w-4" />
						</Button>
					) : null}
				</div>
			))}
			<div>
				<Button size="sm" variant="ghost" disabled={disabled} onClick={() => onChange([...rows, blankCondition()])}>
					<Plus className="mr-1 h-4 w-4" />
					{m.RASP_RULES_ADD_CONDITION}
				</Button>
			</div>
			<div className="flex flex-wrap items-end gap-1.5 border-t border-stone-200 pt-2 dark:border-stone-800">
				<label className={LABEL} htmlFor={`try-method-${idBase}`}>
					{m.RASP_RULES_TRY_METHOD}
					<select id={`try-method-${idBase}`} className={`mt-1 block ${SELECT}`} value={probe.method} onChange={(e) => setProbe({ ...probe, method: e.target.value })}>
						{METHODS.map((method) => (
							<option key={method}>{method}</option>
						))}
					</select>
				</label>
				<label className={LABEL} htmlFor={`try-path-${idBase}`}>
					{m.RASP_RULES_TRY_PATH}
					<Input id={`try-path-${idBase}`} className="mt-1 h-8 font-mono text-xs" value={probe.path} onChange={(e) => setProbe({ ...probe, path: e.target.value })} />
				</label>
				<label className={LABEL} htmlFor={`try-ip-${idBase}`}>
					{m.RASP_RULES_TRY_IP}
					<Input id={`try-ip-${idBase}`} className="mt-1 h-8 font-mono text-xs" value={probe.ip} onChange={(e) => setProbe({ ...probe, ip: e.target.value })} />
				</label>
				<Button size="sm" variant="outline" onClick={() => onTry(probe)}>
					{m.RASP_RULES_TRY}
				</Button>
				<span className={HINT}>{m.RASP_RULES_TRY_HINT}</span>
			</div>
		</div>
	);
}
