"use client";

/**
 * SHIELD: central policy — the controls every enforcement tab uses. Each is
 * bound to one setting key; at the environment scope it says whether the value
 * is inherited from the organisation or overridden here, and offers a reset.
 */

import { RotateCcw } from "lucide-react";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import getMessage from "@/constants/messages";
import type { AgentGuardLevel } from "@/lib/platform/collector/policy-model";
import { useEnforcementPolicy } from "@/components/(playground)/compliance/enforcement/state";
// SHIELD: one Policies page — one mode vocabulary, the effective mode on each row, and what each policy does.
import { docsPageUrl } from "@/constants/documentation-links";
import { modeLabel, settingAnchor } from "@/lib/platform/collector/policy-overview";

export const POLICIES_DOCS_PAGE = "latest/shield360/policies";

/** The mode that applies, in the page's vocabulary: "Effective: Block". */
export function EffectiveBadge({ mode }: { mode: string | boolean | undefined }) {
	const m = getMessage();
	if (mode === undefined) return null;
	const key = typeof mode === "boolean" ? (mode ? "on" : "off") : mode;
	const tone =
		key === "block"
			? "bg-red-100 text-red-800 dark:bg-red-950/50 dark:text-red-300"
			: key === "warn" || key === "mask"
				? "bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300"
				: "bg-stone-100 text-stone-600 dark:bg-stone-800 dark:text-stone-300";
	return (
		<span data-effective={key} className={`rounded-sm px-1.5 py-0.5 text-[11px] font-medium ${tone}`}>
			{m.POLICIES_EFFECTIVE(modeLabel(key))}
		</span>
	);
}

/** What a policy does in one line, with what its modes mean, an example, false alarms, what people see, and a docs link. */
export function PolicyHelpText({ id }: { id: string }) {
	const m = getMessage();
	const help = m.POLICIES_HELP[id];
	if (!help) return null;
	return (
		<div className="space-y-1" data-policy-help={id}>
			<p className="text-xs text-stone-700 dark:text-stone-300">{help.does}</p>
			<details className="text-xs text-stone-600 dark:text-stone-400">
				<summary className="cursor-pointer select-none text-sky-700 hover:underline dark:text-sky-400">{m.POLICIES_DETAILS}</summary>
				<dl className="mt-1 grid gap-1 sm:grid-cols-[10rem_1fr]">
					<dt className="font-medium">{m.POLICIES_HELP_MODES}</dt>
					<dd>{help.modes}</dd>
					<dt className="font-medium">{m.POLICIES_HELP_EXAMPLE}</dt>
					<dd>{help.example}</dd>
					<dt className="font-medium">{m.POLICIES_HELP_FALSE_ALARMS}</dt>
					<dd>{help.falseAlarms}</dd>
					<dt className="font-medium">{m.POLICIES_HELP_DEVELOPER_SEES}</dt>
					<dd>{help.developerSees}</dd>
				</dl>
				<a href={docsPageUrl(POLICIES_DOCS_PAGE, help.anchor)} target="_blank" rel="noreferrer" className="mt-1 inline-block text-sky-700 underline dark:text-sky-400">
					{m.POLICIES_LEARN_MORE}
				</a>
			</details>
		</div>
	);
}

export const ROW = "flex items-start justify-between gap-4 border-t border-stone-200 pt-3 mt-3 dark:border-stone-700";
export const SECTION = "rounded-lg border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900";
export const HINT = "text-xs text-stone-500 dark:text-stone-400";
export const APPLIES = "text-xs font-medium text-stone-600 dark:text-stone-300";
export const CELL_SELECT =
	"w-full min-w-30 rounded-sm border border-stone-300 bg-white px-2 py-1 text-xs text-stone-900 disabled:cursor-not-allowed disabled:opacity-60 dark:border-stone-700 dark:bg-stone-950 dark:text-stone-100";

const PRESSED =
	"border-stone-900 bg-stone-100 text-stone-900 dark:border-stone-100 dark:bg-stone-800 dark:text-stone-100";
const UNPRESSED =
	"border-stone-200 text-stone-500 hover:bg-stone-50 dark:border-stone-700 dark:text-stone-400 dark:hover:bg-stone-800";

/** Inherited or overridden, with a reset, at the environment scope. Nothing at the organisation scope. */
export function OverrideMark({ settingKey, label }: { settingKey: string; label: string }) {
	const m = getMessage();
	const { scope, isOverridden, reset, canEdit, saving } = useEnforcementPolicy();
	if (scope !== "environment") return null;
	if (!isOverridden(settingKey)) {
		return <span className="text-[11px] text-stone-400 dark:text-stone-500">{m.CENTRAL_POLICY_INHERITED}</span>;
	}
	return (
		<span className="inline-flex items-center gap-1">
			<span className="rounded-sm bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
				{m.CENTRAL_POLICY_OVERRIDDEN}
			</span>
			<button
				type="button"
				disabled={!canEdit || saving}
				onClick={() => reset(settingKey)}
				aria-label={m.CENTRAL_POLICY_RESET_FIELD(label)}
				title={m.CENTRAL_POLICY_RESET}
				className="rounded-sm p-0.5 text-stone-500 hover:bg-stone-100 hover:text-stone-800 disabled:cursor-not-allowed disabled:opacity-50 dark:text-stone-400 dark:hover:bg-stone-800 dark:hover:text-stone-100"
			>
				<RotateCcw className="size-3" aria-hidden />
			</button>
		</span>
	);
}

export function LevelButtons<T extends string>({
	value,
	options,
	onChange,
	label,
	disabled,
}: {
	value: T | undefined;
	options: { value: T; label: string }[];
	onChange: (value: T) => void;
	label: string;
	disabled?: boolean;
}) {
	return (
		<div className="flex shrink-0 gap-1" role="group" aria-label={label}>
			{options.map((option) => (
				<button
					key={option.value}
					type="button"
					disabled={disabled}
					aria-pressed={value === option.value}
					onClick={() => onChange(option.value)}
					className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${value === option.value ? PRESSED : UNPRESSED}`}
				>
					{option.label}
				</button>
			))}
		</div>
	);
}

export function levelOptions(): { value: AgentGuardLevel; label: string }[] {
	return (["off", "warn", "block"] as const).map((value) => ({ value, label: modeLabel(value) }));
}

/** An off | warn | block setting. */
export function LevelSetting({
	settingKey,
	label,
	hint,
	applies,
	first,
	fallback,
	help,
}: {
	settingKey: string;
	label: string;
	hint: string;
	applies?: string;
	first?: boolean;
	/** What an optional setting nobody has set reads as. */
	fallback?: AgentGuardLevel;
	/** The POLICIES_HELP entry explaining it. */
	help?: string;
}) {
	const { value, set, canEdit, saving } = useEnforcementPolicy();
	const current = (value(settingKey) as AgentGuardLevel | undefined) ?? fallback;
	return (
		<div id={settingAnchor(settingKey)} className={first ? "flex scroll-mt-48 items-start justify-between gap-4" : `${ROW} scroll-mt-48`}>
			<div className="space-y-0.5">
				<div className="flex flex-wrap items-center gap-2">
					<Label>{label}</Label>
					<EffectiveBadge mode={current} />
					<OverrideMark settingKey={settingKey} label={label} />
				</div>
				<p className={HINT}>{hint}</p>
				{applies ? <p className={APPLIES}>{applies}</p> : null}
				{help ? <PolicyHelpText id={help} /> : null}
			</div>
			<LevelButtons
				label={label}
				value={current}
				options={levelOptions()}
				onChange={(next) => set(settingKey, next)}
				disabled={!canEdit || saving}
			/>
		</div>
	);
}

/** An on/off setting. */
export function ToggleSetting({
	settingKey,
	id,
	label,
	hint,
	applies,
	unavailableHint,
	first,
	fallback,
	help,
}: {
	settingKey: string;
	id: string;
	label: string;
	hint: string;
	applies?: string;
	/** Shown, and the switch left as it is, when the setting has no effect with the rest of the policy. */
	unavailableHint?: string | null;
	first?: boolean;
	/** What an optional setting nobody has set reads as. */
	fallback?: boolean;
	/** The POLICIES_HELP entry explaining it. */
	help?: string;
}) {
	const { value, set, canEdit, saving } = useEnforcementPolicy();
	const current = value(settingKey) ?? fallback;
	return (
		<div id={settingAnchor(settingKey)} className={first ? "flex scroll-mt-48 items-start justify-between gap-4" : `${ROW} scroll-mt-48`}>
			<div className="space-y-0.5">
				<div className="flex flex-wrap items-center gap-2">
					<Label htmlFor={id} className={unavailableHint ? "text-stone-400 dark:text-stone-500" : undefined}>
						{label}
					</Label>
					<EffectiveBadge mode={typeof current === "boolean" ? current : undefined} />
					<OverrideMark settingKey={settingKey} label={label} />
				</div>
				<p className={HINT}>{hint}</p>
				{applies ? <p className={APPLIES}>{applies}</p> : null}
				{unavailableHint ? <p className="text-xs text-stone-400 dark:text-stone-500">{unavailableHint}</p> : null}
				{help ? <PolicyHelpText id={help} /> : null}
			</div>
			<Switch id={id} disabled={!canEdit || saving} checked={current === true} onCheckedChange={(checked) => set(settingKey, checked)} />
		</div>
	);
}
