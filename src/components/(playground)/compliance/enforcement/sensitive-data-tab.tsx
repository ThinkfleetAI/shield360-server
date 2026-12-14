"use client";

/**
 * SHIELD: central policy — Compliance → Policies → Sensitive data. What each
 * channel (browser extension, AI proxy, coding agents) does when a prompt,
 * file or tool call holds a kind of sensitive data: a default, per kind, and
 * per channel, the most specific winning. Plus the two settings every channel
 * shares: sending anyway with a reason, and failing closed.
 */

import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import { Label } from "@/components/ui/label";
import getMessage from "@/constants/messages";
import { AI_GUARD_ACTIONS, type AiGuardAction } from "@/lib/platform/collector/ai-guard";
import { type CustomDataKind, customKindCell, isCustomKindCell } from "@/lib/platform/collector/custom-data-kinds";
import {
	CHANNEL_ACTIONS,
	ENFORCEMENT_CHANNELS,
	SENSITIVE_LAYERS,
	type SensitiveCell,
	type SensitiveKind,
	type SensitiveLayer,
	anyBlock,
	cellFallback,
	channelDefault,
	customDataKindsOf,
	sensitiveAction,
	sensitiveKey,
	sensitiveKindsOf,
	sensitiveSource,
} from "@/lib/platform/collector/enforcement-settings";
import { CELL_SELECT, HINT, LevelSetting, PolicyHelpText, SECTION, ToggleSetting } from "@/components/(playground)/compliance/enforcement/controls";
import { modeLabel } from "@/lib/platform/collector/policy-overview";
import { useEnforcementPolicy } from "@/components/(playground)/compliance/enforcement/state";
// SHIELD: custom data kinds — the organisation's own rows of this table.
import CustomKindsSection from "@/components/(playground)/compliance/enforcement/custom-kinds-section";

const INHERIT = "";

/** A sensitive-data action in the page's one vocabulary: Off, Warn, Mask, Block. */
export function actionLabel(action: string): string {
	return modeLabel(action);
}

/** A kind's name: the built-in label, or the name the organisation gave its own kind. */
const kindLabel = (kind: string, custom: readonly CustomDataKind[] = []) =>
	(isCustomKindCell(kind) ? custom.find((k) => customKindCell(k.id) === kind)?.name : undefined) ||
	getMessage().COLLECTOR_POLICY_AI_KIND_LABELS[kind] ||
	kind;

/** One cell of the table: this scope's value for one layer and kind (or the layer's default). */
function Cell({ layer, cell }: { layer: SensitiveLayer; cell: SensitiveCell }) {
	const m = getMessage();
	const { scope, own, inherited, effective, isOverridden, set, reset, canEdit, saving } = useEnforcementPolicy();
	const key = sensitiveKey(layer, cell);
	const required = scope === "organisation" && layer === "all" && cell === "default";
	const current = own(key);
	const fallback = cellFallback(effective, layer, cell);
	const inheritLabel =
		scope === "environment" && inherited[key] !== undefined
			? m.CENTRAL_POLICY_INHERIT_ORGANISATION(actionLabel(String(inherited[key])))
			: m.CENTRAL_POLICY_INHERIT_FALLBACK(actionLabel(fallback));
	const applied =
		layer === "all" ? null : cell === "default" ? channelDefault(effective, layer) : sensitiveAction(effective, layer, cell as SensitiveKind);
	const label = `${cell === "default" ? m.CENTRAL_POLICY_ROW_DEFAULT : kindLabel(cell, customDataKindsOf(effective))} · ${layer === "all" ? m.CENTRAL_POLICY_COL_ALL : m.CENTRAL_POLICY_CHANNEL_LABELS[layer]}`;
	const overridden = isOverridden(key);
	return (
		<td className="py-1.5 pr-2 align-top">
			<select
				aria-label={label}
				data-setting={key}
				className={`${CELL_SELECT} ${overridden ? "ring-1 ring-amber-400 dark:ring-amber-600" : ""}`}
				disabled={!canEdit || saving}
				value={typeof current === "string" ? current : INHERIT}
				onChange={(e) => (e.target.value === INHERIT ? reset(key) : set(key, e.target.value as AiGuardAction))}
			>
				{required ? null : <option value={INHERIT}>{inheritLabel}</option>}
				{AI_GUARD_ACTIONS.map((action) => {
					const allowed = CHANNEL_ACTIONS[layer].includes(action);
					return (
						<option key={action} value={action} disabled={!allowed}>
							{allowed ? actionLabel(action) : m.CENTRAL_POLICY_MASK_UNAVAILABLE}
						</option>
					);
				})}
			</select>
			{applied ? <p className="mt-0.5 text-[11px] text-stone-500 dark:text-stone-400">{m.CENTRAL_POLICY_CELL_APPLIES(actionLabel(applied))}</p> : null}
		</td>
	);
}

function Preview() {
	const m = getMessage();
	const { effective } = useEnforcementPolicy();
	const [chosen, setKind] = useState<SensitiveKind>("payment_card");
	const kinds = sensitiveKindsOf(effective);
	const custom = customDataKindsOf(effective);
	// A custom kind removed while it was chosen previews the default choice again.
	const kind = kinds.includes(chosen) ? chosen : "payment_card";
	const outcome = (channel: (typeof ENFORCEMENT_CHANNELS)[number]) => m.CENTRAL_POLICY_OUTCOME[sensitiveAction(effective, channel, kind)];
	return (
		<div className="mt-3 flex flex-wrap items-center gap-2 rounded-md bg-stone-50 p-3 text-xs text-stone-700 dark:bg-stone-950 dark:text-stone-300">
			<span className="font-medium">{m.CENTRAL_POLICY_PREVIEW_LABEL}</span>
			<select
				aria-label={m.CENTRAL_POLICY_PREVIEW_KIND}
				className="rounded-sm border border-stone-300 bg-white px-1.5 py-0.5 text-xs dark:border-stone-700 dark:bg-stone-900"
				value={kind}
				onChange={(e) => setKind(e.target.value as SensitiveKind)}
			>
				{kinds.map((k) => (
					<option key={k} value={k}>
						{kindLabel(k, custom)}
					</option>
				))}
			</select>
			<span data-testid="sensitive-preview">{m.CENTRAL_POLICY_PREVIEW(kindLabel(kind, custom), outcome("browser"), outcome("proxy"), outcome("coding_agents"))}</span>
		</div>
	);
}

export default function SensitiveDataTab() {
	const m = getMessage();
	const { effective } = useEnforcementPolicy();
	const kinds = sensitiveKindsOf(effective);
	const custom = customDataKindsOf(effective);
	// Coding agents cannot mask: say so where they inherit a mask (and block).
	const codingInheritsMask = kinds.some((kind) => {
		const source = sensitiveSource(effective, "coding_agents", kind);
		return source.layer === "all" && effective[sensitiveKey("all", source.cell)] === "mask";
	});
	// Sending anyway only means something where the outcome can be a warning.
	const canWarn = ENFORCEMENT_CHANNELS.some(
		(channel) => channel !== "coding_agents" && kinds.some((kind) => sensitiveAction(effective, channel, kind) === "warn")
	);
	return (
		<div className="space-y-4">
			<section className={SECTION}>
				<div className="space-y-0.5">
					<Label className="flex items-center gap-2">
						<ShieldCheck className="size-3.5" aria-hidden />
						{m.CENTRAL_POLICY_SENSITIVE_TITLE}
					</Label>
					<p className={HINT}>{m.CENTRAL_POLICY_SENSITIVE_HINT}</p>
					<PolicyHelpText id="sensitiveData" />
				</div>
				<div className="mt-3 overflow-x-auto border-t border-stone-200 pt-3 dark:border-stone-700">
					<table className="w-full min-w-[640px] text-left text-xs">
						<thead className="text-stone-500 dark:text-stone-400">
							<tr>
								<th className="py-1 pr-3 align-bottom font-medium">{m.CENTRAL_POLICY_COL_KIND}</th>
								{SENSITIVE_LAYERS.map((layer) => (
									<th key={layer} className="py-1 pr-2 align-bottom font-medium">
										<span className="block text-stone-700 dark:text-stone-200">
											{layer === "all" ? m.CENTRAL_POLICY_COL_ALL : m.CENTRAL_POLICY_CHANNEL_LABELS[layer]}
										</span>
										<span className="block text-[11px] font-normal">{m.CENTRAL_POLICY_CHANNEL_APPLIES[layer]}</span>
									</th>
								))}
							</tr>
						</thead>
						<tbody className="text-stone-800 dark:text-stone-200">
							{(["default", ...kinds] as SensitiveCell[]).map((cell) => (
								<tr key={cell} className="border-t border-stone-100 dark:border-stone-800">
									<td className={`py-1.5 pr-3 align-top ${cell === "default" ? "font-medium" : ""}`}>
										{cell === "default" ? m.CENTRAL_POLICY_ROW_DEFAULT : kindLabel(cell, custom)}
										{isCustomKindCell(cell) ? (
											<span className="ml-1.5 rounded-sm bg-sky-100 px-1 py-px text-[10px] font-medium text-sky-800 dark:bg-sky-900/50 dark:text-sky-200">
												{m.CUSTOM_KINDS_ROW_BADGE}
											</span>
										) : null}
									</td>
									{SENSITIVE_LAYERS.map((layer) => (
										<Cell key={layer} layer={layer} cell={cell} />
									))}
								</tr>
							))}
						</tbody>
					</table>
				</div>
				{codingInheritsMask ? <p className={`mt-2 ${HINT}`}>{m.CENTRAL_POLICY_MASK_AS_BLOCK}</p> : null}
				<Preview />
			</section>

			<CustomKindsSection />

			<section className={SECTION}>
				<Label>{m.CENTRAL_POLICY_COMMON_TITLE}</Label>
				<ToggleSetting
					settingKey="aiWarnOverride"
					id="policy-warn-override"
					label={m.COLLECTOR_POLICY_AI_WARN_OVERRIDE_LABEL}
					hint={m.COLLECTOR_POLICY_AI_WARN_OVERRIDE_HINT}
					applies={m.PROXY_APPLIES_TO(m.PROXY_APPLIES_TO_EXTENSION_PROXY)}
					unavailableHint={canWarn ? null : m.COLLECTOR_POLICY_AI_WARN_OVERRIDE_DISABLED_HINT}
					help="aiWarnOverride"
				/>
				<ToggleSetting
					settingKey="guardFailClosed"
					id="policy-fail-closed"
					label={m.COLLECTOR_POLICY_GUARD_FAIL_CLOSED_LABEL}
					hint={m.COLLECTOR_POLICY_GUARD_FAIL_CLOSED_HINT}
					applies={m.PROXY_APPLIES_TO(m.PROXY_APPLIES_TO_FAIL_CLOSED)}
					unavailableHint={anyBlock(effective) ? null : m.CENTRAL_POLICY_FAIL_CLOSED_DISABLED_HINT}
					help="guardFailClosed"
				/>
			</section>

			{/* SHIELD: file uploads — files people upload to AI sites in the browser. */}
			<section className={SECTION}>
				<Label>{m.FILE_UPLOADS_TITLE}</Label>
				<p className={HINT}>{m.FILE_UPLOADS_HINT}</p>
				<ToggleSetting
					settingKey="fileUploadScan"
					id="policy-file-upload-scan"
					label={m.FILE_UPLOADS_SCAN_LABEL}
					hint={m.FILE_UPLOADS_SCAN_HINT}
					applies={m.FILE_UPLOADS_APPLIES}
					fallback={true}
					help="fileUploadScan"
				/>
				<LevelSetting
					settingKey="fileUploadUninspectable"
					label={m.FILE_UPLOADS_UNINSPECTABLE_LABEL}
					hint={m.FILE_UPLOADS_UNINSPECTABLE_HINT}
					applies={m.FILE_UPLOADS_APPLIES}
					fallback="off"
					help="fileUploadUninspectable"
				/>
			</section>
		</div>
	);
}
