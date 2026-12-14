"use client";

// SHIELD: AI attack agents — a route's LLM tripwire and deter settings
// (lib/platform/edge/waf-settings.ts EdgeAIAgentsSettings,
// cli/internal/edge/agents.go), under the route's WAF controls.

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import getMessage from "@/constants/messages";
import { EDGE_AGENT_RETRY_AFTER, type EdgeAIAgentsSettings } from "@/lib/platform/edge/waf-settings";

const MUTED = "text-xs text-stone-500 dark:text-stone-400";
const SELECT = "flex h-9 w-full rounded-md border border-stone-200 bg-transparent px-3 text-sm dark:border-stone-800";

const triState = (v: boolean | null) => (v === null ? "" : v ? "on" : "off");
const fromTriState = (v: string) => (v === "" ? null : v === "on");
const EMPTY: EdgeAIAgentsSettings = { tripwire: null, deter: null, retryAfterSeconds: null, behaviorBlock: null };

/** A Retry-After Edge accepts, or null to keep the instance's own. */
export const validRetryAfter = (n: number | null) => n === null || (Number.isInteger(n) && n >= EDGE_AGENT_RETRY_AFTER.min && n <= EDGE_AGENT_RETRY_AFTER.max);

export default function EdgeAIAgentsControls({
	id,
	value,
	onChange,
	disabled,
}: {
	id: string;
	value: EdgeAIAgentsSettings | null;
	onChange: (v: EdgeAIAgentsSettings | null) => void;
	disabled: boolean;
}) {
	const m = getMessage();
	const a = value ?? EMPTY;
	const set = (patch: Partial<EdgeAIAgentsSettings>) => {
		const next = { ...a, ...patch };
		onChange(next.tripwire === null && next.deter === null && next.retryAfterSeconds === null && (next.behaviorBlock ?? null) === null ? null : next);
	};
	const badRetry = !validRetryAfter(a.retryAfterSeconds);

	return (
		<fieldset className="space-y-2 rounded-md border border-dashed border-stone-200 p-3 dark:border-stone-800">
			<legend className="px-1 text-xs font-medium text-stone-700 dark:text-stone-200">{m.EDGE_AI_AGENTS}</legend>
			<p className={MUTED}>{m.EDGE_AI_AGENTS_HINT}</p>
			<div className="grid gap-3 sm:grid-cols-2">
				<div className="space-y-1.5">
					<Label htmlFor={`${id}-agents-tripwire`}>{m.EDGE_AI_AGENTS_TRIPWIRE}</Label>
					<select id={`${id}-agents-tripwire`} className={SELECT} disabled={disabled} value={triState(a.tripwire)} onChange={(e) => set({ tripwire: fromTriState(e.target.value) })}>
						<option value="">{m.EDGE_WAF_FROM_FILE}</option>
						<option value="on">{m.EDGE_WAF_ON}</option>
						<option value="off">{m.EDGE_WAF_OFF}</option>
					</select>
					<p className={MUTED}>{m.EDGE_AI_AGENTS_TRIPWIRE_HINT}</p>
				</div>
				<div className="space-y-1.5">
					<Label htmlFor={`${id}-agents-deter`}>{m.EDGE_AI_AGENTS_DETER}</Label>
					<select id={`${id}-agents-deter`} className={SELECT} disabled={disabled} value={triState(a.deter)} onChange={(e) => set({ deter: fromTriState(e.target.value) })}>
						<option value="">{m.EDGE_WAF_FROM_FILE}</option>
						<option value="on">{m.EDGE_WAF_ON}</option>
						<option value="off">{m.EDGE_WAF_OFF}</option>
					</select>
					<p className={MUTED}>{m.EDGE_AI_AGENTS_DETER_HINT}</p>
				</div>
				{/* SHIELD: behavior marks refuse only with this on (Edge default off). */}
				<div className="space-y-1.5">
					<Label htmlFor={`${id}-agents-behavior-block`}>{m.EDGE_AI_AGENTS_BEHAVIOR_BLOCK}</Label>
					<select
						id={`${id}-agents-behavior-block`}
						className={SELECT}
						disabled={disabled}
						value={triState(a.behaviorBlock ?? null)}
						onChange={(e) => set({ behaviorBlock: fromTriState(e.target.value) })}
					>
						<option value="">{m.EDGE_WAF_FROM_FILE}</option>
						<option value="on">{m.EDGE_WAF_ON}</option>
						<option value="off">{m.EDGE_WAF_OFF}</option>
					</select>
					<p className={MUTED}>{m.EDGE_AI_AGENTS_BEHAVIOR_BLOCK_HINT}</p>
				</div>
				<div className="space-y-1.5">
					<Label htmlFor={`${id}-agents-retry`}>{m.EDGE_AI_AGENTS_RETRY_AFTER}</Label>
					<Input
						id={`${id}-agents-retry`}
						type="number"
						min={EDGE_AGENT_RETRY_AFTER.min}
						max={EDGE_AGENT_RETRY_AFTER.max}
						disabled={disabled || a.deter === false}
						placeholder={m.EDGE_AI_AGENTS_RETRY_AFTER_PLACEHOLDER}
						aria-invalid={badRetry}
						value={a.retryAfterSeconds ?? ""}
						onChange={(e) => {
							const n = Number(e.target.value);
							set({ retryAfterSeconds: e.target.value === "" || !Number.isFinite(n) ? null : n });
						}}
					/>
					{badRetry && <p className="text-xs text-red-600 dark:text-red-400">{m.EDGE_AI_AGENTS_RETRY_AFTER_INVALID}</p>}
				</div>
			</div>
		</fieldset>
	);
}
