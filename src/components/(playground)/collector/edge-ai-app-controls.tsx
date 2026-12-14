"use client";

// SHIELD: AI app firewall — a route's checks on prompts people send to the
// app (lib/platform/edge/ai-app-settings.ts), under the route's WAF controls.

import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import getMessage from "@/constants/messages";
import { AI_APP_DEFAULT_FIELDS, emptyAIApp, isPromptField, MAX_AI_APP_PROMPT_CHARS, type EdgeAIAppSettings } from "@/lib/platform/edge/ai-app-settings";

const MUTED = "text-xs text-stone-500 dark:text-stone-400";
const SELECT = "flex h-9 w-full rounded-md border border-stone-200 bg-transparent px-3 text-sm dark:border-stone-800";

const triState = (v: boolean | null) => (v === null ? "" : v ? "on" : "off");
const fromTriState = (v: string) => (v === "" ? null : v === "on");

export default function EdgeAIAppControls({
	id,
	value,
	onChange,
	disabled,
}: {
	id: string;
	value: EdgeAIAppSettings | null;
	onChange: (v: EdgeAIAppSettings | null) => void;
	disabled: boolean;
}) {
	const m = getMessage();
	const a = value ?? emptyAIApp();
	const [fieldsText, setFieldsText] = useState(a.promptFields.join(", "));
	const fields = fieldsText
		.split(/[\s,]+/)
		.map((f) => f.trim())
		.filter(Boolean);
	const badField = fields.find((f) => !isPromptField(f));
	const set = (patch: Partial<EdgeAIAppSettings>) => onChange({ ...a, ...patch });
	const off = a.enabled === false;

	return (
		<fieldset className="space-y-2 rounded-md border border-dashed border-stone-200 p-3 dark:border-stone-800">
			<legend className="px-1 text-xs font-medium text-stone-700 dark:text-stone-200">{m.EDGE_AI_APP_TITLE}</legend>
			<p className={MUTED}>{m.EDGE_AI_APP_HINT}</p>
			<div className="grid gap-3 sm:grid-cols-3">
				<div className="space-y-1.5">
					<Label htmlFor={`${id}-ai-enabled`}>{m.EDGE_AI_APP_ENABLED}</Label>
					<select id={`${id}-ai-enabled`} className={SELECT} disabled={disabled} value={triState(a.enabled)} onChange={(e) => set({ enabled: fromTriState(e.target.value) })}>
						<option value="">{m.EDGE_WAF_FROM_FILE}</option>
						<option value="on">{m.EDGE_WAF_ON}</option>
						<option value="off">{m.EDGE_WAF_OFF}</option>
					</select>
				</div>
				<div className="space-y-1.5">
					<Label htmlFor={`${id}-ai-mode`}>{m.EDGE_WAF_MODE}</Label>
					<select
						id={`${id}-ai-mode`}
						className={SELECT}
						disabled={disabled || off}
						value={a.mode ?? ""}
						onChange={(e) => set({ mode: e.target.value === "" ? null : (e.target.value as "monitor" | "block") })}
					>
						<option value="">{m.EDGE_WAF_FROM_FILE}</option>
						<option value="monitor">{m.EDGE_WAF_MODES.monitor}</option>
						<option value="block">{m.EDGE_WAF_MODES.block}</option>
					</select>
				</div>
				<div className="space-y-1.5">
					<Label htmlFor={`${id}-ai-max`}>{m.EDGE_AI_APP_MAX_CHARS}</Label>
					<Input
						id={`${id}-ai-max`}
						type="number"
						min={0}
						max={MAX_AI_APP_PROMPT_CHARS}
						disabled={disabled || off}
						placeholder={m.EDGE_WAF_FROM_FILE}
						value={a.maxPromptChars ?? ""}
						onChange={(e) => {
							const n = Number(e.target.value);
							set({ maxPromptChars: e.target.value === "" || !Number.isInteger(n) || n < 0 ? null : Math.min(n, MAX_AI_APP_PROMPT_CHARS) });
						}}
					/>
				</div>
				<div className="space-y-1.5">
					<Label htmlFor={`${id}-ai-injection`}>{m.EDGE_AI_APP_INJECTION}</Label>
					<select id={`${id}-ai-injection`} className={SELECT} disabled={disabled || off} value={triState(a.injection)} onChange={(e) => set({ injection: fromTriState(e.target.value) })}>
						<option value="">{m.EDGE_WAF_FROM_FILE}</option>
						<option value="on">{m.EDGE_WAF_ON}</option>
						<option value="off">{m.EDGE_WAF_OFF}</option>
					</select>
				</div>
				<div className="space-y-1.5">
					<Label htmlFor={`${id}-ai-sensitive`}>{m.EDGE_AI_APP_SENSITIVE}</Label>
					<select
						id={`${id}-ai-sensitive`}
						className={SELECT}
						disabled={disabled || off}
						value={triState(a.sensitiveData)}
						onChange={(e) => set({ sensitiveData: fromTriState(e.target.value) })}
					>
						<option value="">{m.EDGE_WAF_FROM_FILE}</option>
						<option value="on">{m.EDGE_WAF_ON}</option>
						<option value="off">{m.EDGE_WAF_OFF}</option>
					</select>
				</div>
				<div className="space-y-1.5 sm:col-span-3">
					<Label htmlFor={`${id}-ai-fields`}>{m.EDGE_AI_APP_FIELDS}</Label>
					<Input
						id={`${id}-ai-fields`}
						className="font-mono text-xs"
						disabled={disabled || off}
						placeholder={AI_APP_DEFAULT_FIELDS.join(", ")}
						value={fieldsText}
						aria-invalid={badField ? true : undefined}
						onChange={(e) => {
							setFieldsText(e.target.value);
							const next = e.target.value
								.split(/[\s,]+/)
								.map((f) => f.trim())
								.filter(Boolean);
							if (next.every(isPromptField)) set({ promptFields: next });
						}}
					/>
					<p className={badField ? "text-xs text-red-600 dark:text-red-400" : MUTED}>{badField ? `${m.EDGE_AI_APP_FIELD_INVALID} ${badField}` : m.EDGE_AI_APP_FIELDS_HINT}</p>
				</div>
			</div>
		</fieldset>
	);
}
