"use client";

/**
 * SHIELD: central policy — Compliance → Policies → AI tools. Which AI tools
 * people may use (allow, warn, block per vendor, with a default for the
 * rest), enforced by the browser extension and the AI proxy. The collector
 * still reports tools it cannot enforce on (shadow AI). Below it, what the
 * AI proxy does with a model outside the environment's approved list.
 * SHIELD: and what happens with a personal or another organisation's AI
 * account (company AI accounts only).
 */

import Link from "next/link";
import { COLLECTION_LINKS } from "@/lib/platform/collector/collection-links";
import { Bot, Contact, ShieldCheck } from "lucide-react";
import { Label } from "@/components/ui/label";
import getMessage from "@/constants/messages";
import { AI_TOOL_ACTIONS, AI_TOOLS_DEFAULT, AI_WEB_HOSTS, AI_WEB_VENDORS, type AiToolAction } from "@/lib/platform/collector/ai-guard";
import { aiToolKey } from "@/lib/platform/collector/enforcement-settings";
import { APPLIES, CELL_SELECT, EffectiveBadge, HINT, LevelSetting, OverrideMark, PolicyHelpText, ROW, SECTION } from "@/components/(playground)/compliance/enforcement/controls";
import { modeLabel, settingAnchor } from "@/lib/platform/collector/policy-overview";
import { useEnforcementPolicy } from "@/components/(playground)/compliance/enforcement/state";
// SHIELD: custom AI hosts — the organisation's own AI sites.
import CustomAiHostsSection from "@/components/(playground)/compliance/enforcement/custom-ai-hosts-section";

const INHERIT = "";

/** A tool action in the page's one vocabulary: an allowed tool is Off. */
function toolLabel(action: string): string {
	return modeLabel(action);
}

/** What applies to a tool: its own action, else the default, else allowed. */
function ToolEffective({ vendor }: { vendor: string }) {
	const { value } = useEnforcementPolicy();
	const fallback = value(aiToolKey(AI_TOOLS_DEFAULT)) ?? "allow";
	const current = vendor === AI_TOOLS_DEFAULT ? fallback : value(aiToolKey(vendor)) ?? fallback;
	return <EffectiveBadge mode={String(current)} />;
}

function ToolSelect({ vendor, label }: { vendor: string; label: string }) {
	const m = getMessage();
	const { scope, own, inherited, value, set, reset, isOverridden, canEdit, saving } = useEnforcementPolicy();
	const key = aiToolKey(vendor);
	const current = own(key);
	const defaultAction = String(value(aiToolKey(AI_TOOLS_DEFAULT)) ?? "allow");
	// What leaving this unset means: at an environment, the organisation's value
	// (or its default); at the organisation, the default ("allow" for the default itself).
	const fallback =
		scope === "environment" && inherited[key] !== undefined
			? m.CENTRAL_POLICY_INHERIT_ORGANISATION(toolLabel(String(inherited[key])))
			: vendor === AI_TOOLS_DEFAULT
				? m.CENTRAL_POLICY_INHERIT_FALLBACK(toolLabel("allow"))
				: m.CENTRAL_POLICY_INHERIT_FALLBACK(`${m.COLLECTOR_POLICY_AI_TOOLS_FOLLOW_DEFAULT}: ${toolLabel(defaultAction)}`);
	return (
		<select
			aria-label={label}
			data-setting={key}
			className={`${CELL_SELECT} max-w-[16rem] ${isOverridden(key) ? "ring-1 ring-amber-400 dark:ring-amber-600" : ""}`}
			disabled={!canEdit || saving}
			value={typeof current === "string" ? current : INHERIT}
			onChange={(e) => (e.target.value === INHERIT ? reset(key) : set(key, e.target.value as AiToolAction))}
		>
			<option value={INHERIT}>{fallback}</option>
			{AI_TOOL_ACTIONS.map((action) => (
				<option key={action} value={action}>
					{toolLabel(action)}
				</option>
			))}
		</select>
	);
}

function ApprovedModelsSection() {
	const m = getMessage();
	return (
		<section className={SECTION}>
			<div className="space-y-0.5">
				<Label className="flex items-center gap-2">
					<ShieldCheck className="size-3.5" aria-hidden />
					{m.CENTRAL_POLICY_APPROVED_MODELS_TITLE}
				</Label>
				<p className={HINT}>
					{m.CENTRAL_POLICY_APPROVED_MODELS_HINT}{" "}
					<Link href={COLLECTION_LINKS.approvedModels} className="text-sky-700 underline dark:text-sky-400">
						{m.CENTRAL_POLICY_APPROVED_MODELS_LIST_LINK}
					</Link>
				</p>
				<p className={APPLIES}>{m.CENTRAL_POLICY_APPROVED_MODELS_APPLIES}</p>
			</div>
			<LevelSetting
				settingKey="approvedModelsMode"
				label={m.CENTRAL_POLICY_APPROVED_MODELS_LABEL}
				hint={m.CENTRAL_POLICY_APPROVED_MODELS_LEVEL_HINT}
				help="approvedModelsMode"
			/>
		</section>
	);
}

/** SHIELD: company AI accounts only — personal and other organisations' AI accounts. */
function CompanyAccountsSection() {
	const m = getMessage();
	return (
		<section className={SECTION}>
			<div className="space-y-0.5">
				<Label className="flex items-center gap-2">
					<Contact className="size-3.5" aria-hidden />
					{m.AI_ACCOUNT_ENFORCEMENT_TITLE}
				</Label>
				<p className={HINT}>
					{m.AI_ACCOUNT_ENFORCEMENT_HINT}{" "}
					<Link href={AI_ACCOUNT_SETTINGS_PATH} className="text-sky-700 underline dark:text-sky-400">
						{m.AI_ACCOUNT_ENFORCEMENT_SETTINGS_LINK}
					</Link>
				</p>
			</div>
			<LevelSetting
				settingKey="personalAiAccounts"
				label={m.AI_ACCOUNT_ENFORCEMENT_LABEL}
				hint={m.AI_ACCOUNT_ENFORCEMENT_LEVEL_HINT}
				applies={m.AI_ACCOUNT_ENFORCEMENT_APPLIES}
				fallback="off"
				help="personalAiAccounts"
			/>
		</section>
	);
}

const AI_ACCOUNT_SETTINGS_PATH = "/settings/ai-accounts";

export default function AiToolsTab() {
	return (
		<div className="space-y-4">
			<AiToolsSection />
			<CustomAiHostsSection />
			<CompanyAccountsSection />
			<ApprovedModelsSection />
		</div>
	);
}

function AiToolsSection() {
	const m = getMessage();
	return (
		<section className={SECTION}>
			<div className="space-y-0.5">
				<Label className="flex items-center gap-2">
					<Bot className="size-3.5" aria-hidden />
					{m.CENTRAL_POLICY_AI_TOOLS_TITLE}
				</Label>
				<p className={HINT}>{m.CENTRAL_POLICY_AI_TOOLS_HINT}</p>
				<p className={APPLIES}>{m.CENTRAL_POLICY_AI_TOOLS_APPLIES}</p>
				<PolicyHelpText id="aiTools" />
			</div>

			<div id={settingAnchor(aiToolKey(AI_TOOLS_DEFAULT))} className={`${ROW} scroll-mt-48`}>
				<div className="space-y-0.5">
					<div className="flex flex-wrap items-center gap-2">
						<Label>{m.COLLECTOR_POLICY_AI_TOOLS_DEFAULT_LABEL}</Label>
						<ToolEffective vendor={AI_TOOLS_DEFAULT} />
						<OverrideMark settingKey={aiToolKey(AI_TOOLS_DEFAULT)} label={m.COLLECTOR_POLICY_AI_TOOLS_DEFAULT_LABEL} />
					</div>
					<p className={HINT}>{m.COLLECTOR_POLICY_AI_TOOLS_DEFAULT_HINT}</p>
				</div>
				<ToolSelect vendor={AI_TOOLS_DEFAULT} label={m.COLLECTOR_POLICY_AI_TOOLS_DEFAULT_LABEL} />
			</div>

			{AI_WEB_VENDORS.length === 0 ? (
				<p className={`mt-3 ${HINT}`}>{m.COLLECTOR_POLICY_AI_TOOLS_EMPTY}</p>
			) : (
				<div className="mt-3 overflow-x-auto border-t border-stone-200 pt-3 dark:border-stone-700">
					<table className="w-full min-w-[520px] text-left text-xs">
						<thead className="text-stone-500 dark:text-stone-400">
							<tr>
								<th className="py-1 pr-3 font-medium">{m.COLLECTOR_POLICY_AI_TOOLS_COL_TOOL}</th>
								<th className="py-1 pr-3 font-medium">{m.COLLECTOR_POLICY_AI_TOOLS_COL_SITES}</th>
								<th className="py-1 font-medium">{m.COLLECTOR_POLICY_AI_TOOLS_COL_ACTION}</th>
							</tr>
						</thead>
						<tbody className="text-stone-800 dark:text-stone-200">
							{AI_WEB_VENDORS.map((vendor) => {
								const label = m.COLLECTOR_POLICY_AI_VENDOR_LABELS[vendor] || vendor;
								return (
									<tr key={vendor} id={settingAnchor(aiToolKey(vendor))} className="scroll-mt-48 border-t border-stone-100 dark:border-stone-800">
										<td className="py-1.5 pr-3 font-medium">
											<span className="mr-2">{label}</span>
											<ToolEffective vendor={vendor} />
										</td>
										<td className="py-1.5 pr-3 font-mono text-stone-500 dark:text-stone-400">{AI_WEB_HOSTS[vendor].join(", ")}</td>
										<td className="py-1.5">
											<ToolSelect vendor={vendor} label={label} />
										</td>
									</tr>
								);
							})}
						</tbody>
					</table>
				</div>
			)}
			<p className={`mt-3 ${HINT}`}>{m.CENTRAL_POLICY_AI_TOOLS_SHADOW_NOTE}</p>
		</section>
	);
}
