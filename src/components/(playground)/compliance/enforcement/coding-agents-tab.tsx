"use client";

/**
 * SHIELD: central policy — Compliance → Policies → Coding agents. What the
 * Shield360 hooks in coding agents enforce beyond sensitive data (which is on
 * the Sensitive data tab): secret files, what agents may edit, expensive
 * patterns, and prompt injection. Moved here from Settings → Collection.
 */

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import getMessage from "@/constants/messages";
import { AI_GUARD_KINDS } from "@/lib/platform/collector/ai-guard";
import { sensitiveAction } from "@/lib/platform/collector/enforcement-settings";
import type { EditRule } from "@/lib/platform/collector/policy-model";
import { APPLIES, HINT, LevelSetting, OverrideMark, PolicyHelpText, SECTION, ToggleSetting } from "@/components/(playground)/compliance/enforcement/controls";
import { settingAnchor } from "@/lib/platform/collector/policy-overview";
import { useEnforcementPolicy } from "@/components/(playground)/compliance/enforcement/state";
// SHIELD: sandbox policy — what OpenShell sandboxes may reach and read.
import SandboxSection from "@/components/(playground)/compliance/enforcement/sandbox-section";

const FIELD = "rounded-sm border border-stone-300 bg-white px-2 py-1 text-xs text-stone-900 disabled:opacity-60 dark:border-stone-700 dark:bg-stone-950 dark:text-stone-100";

/** The edit rules: which paths an agent may not change (or is warned about), and when. */
export function EditRulesEditor({ rules, onChange, disabled }: { rules: EditRule[]; onChange: (rules: EditRule[]) => void; disabled?: boolean }) {
	const m = getMessage();
	const update = (index: number, next: Partial<EditRule>) => onChange(rules.map((rule, i) => (i === index ? { ...rule, ...next } : rule)));
	return (
		<div id={settingAnchor("editRules")} className="scroll-mt-48">
			<div className="flex items-start justify-between gap-4">
				<div className="space-y-0.5">
					<div className="flex flex-wrap items-center gap-2">
						<Label>{m.COLLECTOR_POLICY_EDIT_RULES_LABEL}</Label>
						<OverrideMark settingKey="editRules" label={m.COLLECTOR_POLICY_EDIT_RULES_LABEL} />
					</div>
					<p className={HINT}>{m.COLLECTOR_POLICY_EDIT_RULES_HINT}</p>
					<PolicyHelpText id="editRules" />
				</div>
				<Button
					size="sm"
					variant="outline"
					disabled={disabled}
					onClick={() => onChange([...rules, { paths: [], action: "block", autoAcceptOnly: false, reason: "" }])}
				>
					{m.COLLECTOR_POLICY_EDIT_RULE_ADD}
				</Button>
			</div>
			{rules.length === 0 ? (
				<p className={`mt-2 ${HINT}`}>{m.COLLECTOR_POLICY_EDIT_NONE}</p>
			) : (
				<div className="mt-3 space-y-3">
					{rules.map((rule, index) => (
						<div key={index} className="grid gap-2 rounded-md border border-stone-200 p-3 dark:border-stone-800 sm:grid-cols-2">
							<div className="grid gap-1 sm:col-span-2">
								<Label htmlFor={`edit-rule-paths-${index}`}>{m.COLLECTOR_POLICY_EDIT_RULE_PATHS}</Label>
								<textarea
									id={`edit-rule-paths-${index}`}
									disabled={disabled}
									className={`min-h-[56px] font-mono ${FIELD}`}
									value={rule.paths.join("\n")}
									onChange={(e) => update(index, { paths: e.target.value.split(/\r?\n/).map((p) => p.trim()).filter(Boolean) })}
								/>
							</div>
							<div className="grid gap-1">
								<Label htmlFor={`edit-rule-action-${index}`}>{m.COLLECTOR_POLICY_EDIT_RULE_ACTION}</Label>
								<select
									id={`edit-rule-action-${index}`}
									disabled={disabled}
									className={FIELD}
									value={rule.action}
									onChange={(e) => update(index, { action: e.target.value as EditRule["action"] })}
								>
									<option value="block">{m.COLLECTOR_POLICY_EDIT_RULE_BLOCK}</option>
									<option value="warn">{m.COLLECTOR_POLICY_EDIT_RULE_WARN}</option>
								</select>
							</div>
							<div className="grid gap-1">
								<Label htmlFor={`edit-rule-scope-${index}`}>{m.COLLECTOR_POLICY_EDIT_RULE_SCOPE_ALL}</Label>
								<select
									id={`edit-rule-scope-${index}`}
									disabled={disabled}
									className={FIELD}
									value={rule.autoAcceptOnly ? "auto" : "all"}
									onChange={(e) => update(index, { autoAcceptOnly: e.target.value === "auto" })}
								>
									<option value="all">{m.COLLECTOR_POLICY_EDIT_RULE_SCOPE_ALL}</option>
									<option value="auto">{m.COLLECTOR_POLICY_EDIT_RULE_SCOPE_AUTO}</option>
								</select>
							</div>
							<div className="grid gap-1 sm:col-span-2">
								<Label htmlFor={`edit-rule-reason-${index}`}>{m.COLLECTOR_POLICY_EDIT_RULE_REASON}</Label>
								<input
									id={`edit-rule-reason-${index}`}
									disabled={disabled}
									className={FIELD}
									value={rule.reason}
									maxLength={200}
									onChange={(e) => update(index, { reason: e.target.value })}
								/>
							</div>
							<div className="flex justify-end sm:col-span-2">
								<Button size="sm" variant="ghost" disabled={disabled} onClick={() => onChange(rules.filter((_, i) => i !== index))}>
									{m.COLLECTOR_POLICY_EDIT_RULE_REMOVE}
								</Button>
							</div>
						</div>
					))}
				</div>
			)}
		</div>
	);
}

export default function CodingAgentsTab() {
	const m = getMessage();
	const { value, set, effective, canEdit, saving } = useEnforcementPolicy();
	const guarding = AI_GUARD_KINDS.some((kind) => sensitiveAction(effective, "coding_agents", kind) !== "off");
	const gatewayOff = value("gatewayInjectionMode") === "off";
	const rules = Array.isArray(value("editRules")) ? (value("editRules") as EditRule[]) : [];
	return (
		<div className="space-y-4">
			<section className={SECTION}>
				<div className="space-y-0.5">
					<Label>{m.CENTRAL_POLICY_CODING_TITLE}</Label>
					<p className={HINT}>{m.CENTRAL_POLICY_CODING_HINT}</p>
					<p className={APPLIES}>{m.CENTRAL_POLICY_CODING_APPLIES}</p>
					<PolicyHelpText id="codingAgents" />
				</div>
				<ToggleSetting
					settingKey="agentGuardFiles"
					id="policy-agent-files"
					label={m.COLLECTOR_POLICY_AGENT_GUARD_FILES_LABEL}
					hint={m.COLLECTOR_POLICY_AGENT_GUARD_FILES_HINT}
					unavailableHint={guarding ? null : m.CENTRAL_POLICY_CODING_FILES_DISABLED_HINT}
					help="agentGuardFiles"
				/>
			</section>

			<section className={SECTION}>
				<div className="space-y-0.5">
					<Label>{m.COLLECTOR_POLICY_EDITS_TITLE}</Label>
					<p className={HINT}>{m.COLLECTOR_POLICY_EDITS_HINT}</p>
				</div>
				<LevelSetting settingKey="editCostPatterns" label={m.COLLECTOR_POLICY_EDIT_COST_LABEL} hint={m.COLLECTOR_POLICY_EDIT_COST_HINT} help="editCostPatterns" />
				<div className="mt-3 border-t border-stone-200 pt-3 dark:border-stone-700">
					<EditRulesEditor rules={rules} onChange={(next) => set("editRules", next)} disabled={!canEdit || saving} />
				</div>
			</section>

			<section className={SECTION}>
				<div className="space-y-0.5">
					<Label>{m.COLLECTOR_POLICY_INJECTION_TITLE}</Label>
					<p className={HINT}>{m.COLLECTOR_POLICY_INJECTION_HINT}</p>
					<p className={APPLIES}>{m.CENTRAL_POLICY_INJECTION_APPLIES}</p>
				</div>
				<LevelSetting settingKey="injectionMode" label={m.COLLECTOR_POLICY_INJECTION_AGENTS_LABEL} hint={m.COLLECTOR_POLICY_INJECTION_AGENTS_HINT} help="injectionMode" />
				<LevelSetting
					settingKey="gatewayInjectionMode"
					label={m.COLLECTOR_POLICY_INJECTION_GATEWAY_LABEL}
					hint={m.COLLECTOR_POLICY_INJECTION_GATEWAY_HINT}
					help="gatewayInjectionMode"
				/>
				<ToggleSetting
					settingKey="injectionLlmCheck"
					id="policy-injection-llm"
					label={m.COLLECTOR_POLICY_INJECTION_LLM_LABEL}
					hint={m.COLLECTOR_POLICY_INJECTION_LLM_HINT}
					unavailableHint={gatewayOff ? m.COLLECTOR_POLICY_INJECTION_LLM_DISABLED_HINT : null}
					help="injectionLlmCheck"
				/>
			</section>

			<SandboxSection />
		</div>
	);
}

