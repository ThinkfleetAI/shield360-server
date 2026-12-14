"use client";

/**
 * SHIELD: feature flags — what a scheduled step or an automation does to a
 * flag: serve a variation or a rollout by default, serve one variation to
 * everyone (its rules cleared), or switch the flag on or off. Presentation
 * only; the server checks the action against the flag again.
 */

import { SELECT_CLASSES } from "@/components/(playground)/alerts/parts";
import getMessage from "@/constants/messages";
import type { Serve } from "@/lib/platform/flags/engine";
import type { FlagAction, FlagView } from "@/lib/platform/flags/types";
import ServeEditor, { serveValid, type VariationOption } from "./serve-editor";

export const variationOptions = (flag: FlagView | null | undefined): VariationOption[] =>
	(flag?.variations ?? []).map((v) => ({ key: v.key, label: v.name ? `${v.name} (${v.key})` : `${v.key}: ${typeof v.value === "string" ? v.value : JSON.stringify(v.value)}` }));

export const defaultAction = (flag: FlagView | null | undefined): FlagAction => ({ kind: "serve", variation: flag?.variations[0]?.key ?? "" });

/** Whether the action can be sent for this flag. */
export function actionValid(action: FlagAction, flag: FlagView | null | undefined): boolean {
	const options = variationOptions(flag);
	if (action.kind === "on" || action.kind === "off") return true;
	if (action.kind === "serve") return options.some((o) => o.key === action.variation);
	return serveValid({ rollout: { weights: action.weights } }, options);
}

type Mode = "default" | "everyone" | "on" | "off";

const modeOf = (a: FlagAction): Mode => (a.kind === "on" || a.kind === "off" ? a.kind : a.kind === "serve" && a.everyone ? "everyone" : "default");

export default function ActionEditor({ value, flag, onChange, disabled, idPrefix }: { value: FlagAction; flag: FlagView | null | undefined; onChange: (a: FlagAction) => void; disabled?: boolean; idPrefix: string }) {
	const m = getMessage();
	const options = variationOptions(flag);
	const mode = modeOf(value);
	const serve: Serve = value.kind === "rollout" ? { rollout: { weights: value.weights } } : { variation: value.kind === "serve" ? value.variation : (options[0]?.key ?? "") };
	const setMode = (next: Mode) => {
		if (next === "on" || next === "off") onChange({ kind: next });
		else if (next === "everyone") onChange({ kind: "serve", variation: options[0]?.key ?? "", everyone: true });
		else onChange({ kind: "serve", variation: options[0]?.key ?? "" });
	};
	return (
		<div className="space-y-2">
			<select aria-label={m.FLAGS_ACTION_KIND} className={SELECT_CLASSES} value={mode} disabled={disabled || !flag} onChange={(e) => setMode(e.target.value as Mode)}>
				<option value="default">{m.FLAGS_ACTION_MODE_DEFAULT}</option>
				<option value="everyone">{m.FLAGS_ACTION_MODE_EVERYONE}</option>
				<option value="on">{m.FLAG_ACTION_ON}</option>
				<option value="off">{m.FLAG_ACTION_OFF}</option>
			</select>
			{mode === "default" ? (
				<ServeEditor
					idPrefix={idPrefix}
					value={serve}
					variations={options}
					disabled={disabled}
					onChange={(next) => onChange("rollout" in next && next.rollout ? { kind: "rollout", weights: next.rollout.weights } : { kind: "serve", variation: (next as { variation: string }).variation })}
				/>
			) : null}
			{mode === "everyone" ? (
				<select aria-label={m.FLAGS_ACTION_VARIATION} className={SELECT_CLASSES} value={value.kind === "serve" ? value.variation : ""} disabled={disabled} onChange={(e) => onChange({ kind: "serve", variation: e.target.value, everyone: true })}>
					{options.map((o) => (
						<option key={o.key} value={o.key}>
							{o.label}
						</option>
					))}
				</select>
			) : null}
		</div>
	);
}

/** A short text of an action, as the server writes it. */
export function actionText(action: FlagAction): string {
	const m = getMessage();
	if (action.kind === "on") return m.FLAG_ACTION_ON;
	if (action.kind === "off") return m.FLAG_ACTION_OFF;
	if (action.kind === "serve") return action.everyone ? m.FLAG_ACTION_SERVE_EVERYONE(action.variation) : m.FLAG_ACTION_SERVE(action.variation);
	return m.FLAG_ACTION_ROLLOUT(action.weights.map((w) => `${w.variation} ${w.weight / 1000}%`).join(", "));
}
