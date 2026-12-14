"use client";

// SHIELD: model testing — the form fields the registers share, described by
// name and kind; labels come from MODEL_TESTING_FIELD_LABELS and option
// labels from MODEL_TESTING_OPTION_LABELS.

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";

export type FieldKind = "text" | "textarea" | "day" | "select" | "multi" | "bool" | "number" | "findings";
export type FieldDef = { name: string; kind: FieldKind; options?: readonly string[]; required?: boolean; optional?: boolean; hint?: string; wide?: boolean };
export type FindingOption = { id: string; title: string; status: string };
export type Values = Record<string, unknown>;

export const SELECT_CLASS =
	"h-9 w-full rounded-md border border-stone-200 bg-white px-2 text-sm text-stone-900 dark:border-stone-700 dark:bg-stone-950 dark:text-stone-100 disabled:opacity-60";

export const optionLabel = (field: string, value: string) => getMessage().MODEL_TESTING_OPTION_LABELS[field]?.[value] || value;
export const fieldLabel = (field: string) => getMessage().MODEL_TESTING_FIELD_LABELS[field] || field;

export function Field({ def, value, onChange, disabled, findings }: { def: FieldDef; value: unknown; onChange: (value: unknown) => void; disabled?: boolean; findings?: FindingOption[] }) {
	const m = getMessage();
	const id = `mt-${def.name}`;
	const label = (
		<Label htmlFor={id} className="text-xs font-medium text-stone-600 dark:text-stone-300">
			{fieldLabel(def.name)}
			{def.required ? <span className="text-red-600 dark:text-red-400"> *</span> : null}
		</Label>
	);
	const hint = def.hint ? <p className="text-xs text-stone-500 dark:text-stone-400">{def.hint}</p> : null;
	let control: React.ReactNode;
	switch (def.kind) {
		case "text":
			control = <Input id={id} value={(value as string) ?? ""} disabled={disabled} onChange={(e) => onChange(e.target.value)} />;
			break;
		case "textarea":
			control = <Textarea id={id} rows={3} value={(value as string) ?? ""} disabled={disabled} onChange={(e) => onChange(e.target.value)} />;
			break;
		case "day":
			control = <Input id={id} type="date" value={(value as string) ?? ""} disabled={disabled} onChange={(e) => onChange(e.target.value || (def.optional ? null : ""))} />;
			break;
		case "number":
			control = (
				<Input id={id} type="number" step="0.01" min={0} value={value === null || value === undefined ? "" : String(value)} disabled={disabled} onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))} />
			);
			break;
		case "select":
			control = (
				<select id={id} className={SELECT_CLASS} value={(value as string) ?? ""} disabled={disabled} onChange={(e) => onChange(e.target.value || null)}>
					<option value="">{m.MODEL_TESTING_CHOOSE}</option>
					{(def.options ?? []).map((o) => (
						<option key={o} value={o}>
							{optionLabel(def.name, o)}
						</option>
					))}
				</select>
			);
			break;
		case "bool":
			return (
				<label className="flex items-center gap-2 text-sm text-stone-700 dark:text-stone-200">
					<input id={id} type="checkbox" className="h-4 w-4" checked={!!value} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
					{fieldLabel(def.name)}
				</label>
			);
		case "multi": {
			const chosen = new Set((value as string[]) ?? []);
			control = (
				<div className="flex flex-wrap gap-x-4 gap-y-1.5" id={id}>
					{(def.options ?? []).map((o) => (
						<label key={o} className="flex items-center gap-1.5 text-sm text-stone-700 dark:text-stone-200">
							<input
								type="checkbox"
								className="h-4 w-4"
								checked={chosen.has(o)}
								disabled={disabled}
								onChange={(e) => {
									const next = new Set(chosen);
									if (e.target.checked) next.add(o);
									else next.delete(o);
									onChange((def.options ?? []).filter((x) => next.has(x)));
								}}
							/>
							{optionLabel(def.name, o)}
						</label>
					))}
				</div>
			);
			break;
		}
		case "findings": {
			const chosen = (value as string[]) ?? [];
			control = findings?.length ? (
				<select
					id={id}
					multiple
					className={`${SELECT_CLASS} h-24`}
					value={chosen}
					disabled={disabled}
					onChange={(e) => onChange(Array.from(e.target.selectedOptions).map((o) => o.value))}
				>
					{findings.map((f) => (
						<option key={f.id} value={f.id}>
							{f.title} · {m.MODEL_TESTING_FINDING_STATUS(f.status)}
						</option>
					))}
				</select>
			) : (
				<p className="text-xs text-stone-500 dark:text-stone-400">{chosen.length ? m.MODEL_TESTING_FINDINGS_LINKED(chosen.length) : m.MODEL_TESTING_NO_FINDINGS}</p>
			);
			break;
		}
	}
	return (
		<div className={`flex flex-col gap-1 ${def.wide || def.kind === "textarea" || def.kind === "multi" ? "md:col-span-2" : ""}`}>
			{label}
			{control}
			{hint}
		</div>
	);
}

export function FieldGrid({ defs, values, onChange, disabled, findings }: { defs: FieldDef[]; values: Values; onChange: (name: string, value: unknown) => void; disabled?: boolean; findings?: FindingOption[] }) {
	return (
		<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
			{defs.map((d) => (
				<Field key={d.name} def={d} value={values[d.name]} onChange={(v) => onChange(d.name, v)} disabled={disabled} findings={findings} />
			))}
		</div>
	);
}

export const BADGE = "inline-flex items-center rounded-sm border px-1.5 py-0.5 text-xs font-medium";
export const TONES = {
	good: "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-300",
	warn: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300",
	bad: "border-red-200 bg-red-50 text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300",
	neutral: "border-stone-200 bg-stone-50 text-stone-700 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300",
} as const;

export function Badge({ tone, children }: { tone: keyof typeof TONES; children: React.ReactNode }) {
	return <span className={`${BADGE} ${TONES[tone]}`}>{children}</span>;
}

export const TABLE = "w-full text-left text-sm";
export const TH = "py-2 pr-3 text-xs font-medium text-stone-500 dark:text-stone-400";
export const TD = "py-2 pr-3 align-top text-stone-800 dark:text-stone-200";
export const ROW = "border-t border-stone-100 dark:border-stone-800";
