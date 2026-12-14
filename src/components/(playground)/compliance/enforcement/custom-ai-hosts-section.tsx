"use client";

/**
 * SHIELD: custom AI hosts — Compliance → Policies → AI tools → Your AI sites.
 * AI sites the organisation adds to the browser extension's coverage: its own
 * AI portals and public AI sites the list above does not name. Each is
 * allowed, warned about or blocked when opened, and every one not blocked gets
 * prompt protection and upload checks. The list is one setting
 * (`customAiHosts`): an environment that overrides it replaces the whole list.
 *
 * Entries are checked here with the same rules the server applies on save
 * (custom-ai-hosts.ts), so a mistake is shown before saving; the server checks
 * again and refuses with 400 whatever is sent.
 */

import { useState } from "react";
import { Globe, Trash2 } from "lucide-react";
import { Label } from "@/components/ui/label";
import getMessage from "@/constants/messages";
import { AI_TOOL_ACTIONS, type AiToolAction } from "@/lib/platform/collector/ai-guard";
import {
	type CustomAiHost,
	MAX_CUSTOM_AI_HOSTS,
	baseOfCustomHost,
	normaliseCustomHost,
	storedCustomAiHosts,
} from "@/lib/platform/collector/custom-ai-hosts";
import { APPLIES, CELL_SELECT, HINT, OverrideMark, PolicyHelpText, SECTION } from "@/components/(playground)/compliance/enforcement/controls";
import { useEnforcementPolicy } from "@/components/(playground)/compliance/enforcement/state";

const KEY = "customAiHosts";

function actionLabel(action: string): string {
	const m = getMessage();
	return (
		({ allow: m.COLLECTOR_POLICY_AI_TOOL_ALLOW, warn: m.COLLECTOR_POLICY_AI_TOOL_WARN, block: m.COLLECTOR_POLICY_AI_TOOL_BLOCK } as Record<string, string>)[action] ||
		action
	);
}

export default function CustomAiHostsSection() {
	const m = getMessage();
	const { value, set, canEdit, saving } = useEnforcementPolicy();
	const hosts: CustomAiHost[] = storedCustomAiHosts(value(KEY));
	const [draft, setDraft] = useState("");
	const [draftAction, setDraftAction] = useState<AiToolAction>("allow");
	const [error, setError] = useState<string | null>(null);
	const disabled = !canEdit || saving;
	const full = hosts.length >= MAX_CUSTOM_AI_HOSTS;

	const add = () => {
		const parsed = normaliseCustomHost(draft);
		if (!parsed.ok) {
			setError(m.CENTRAL_POLICY_INVALID_CUSTOM_HOST(draft.trim(), m.CUSTOM_AI_HOST_REASONS[parsed.reason]));
			return;
		}
		const base = baseOfCustomHost(parsed.host);
		if (hosts.some((entry) => baseOfCustomHost(entry.host) === base)) {
			setError(m.CENTRAL_POLICY_INVALID_CUSTOM_HOST(parsed.host, m.CUSTOM_AI_HOST_REASONS.duplicate));
			return;
		}
		if (full) {
			setError(m.CENTRAL_POLICY_INVALID_CUSTOM_HOST("", m.CUSTOM_AI_HOST_REASONS.too_many));
			return;
		}
		set(KEY, [...hosts, { host: parsed.host, action: draftAction }]);
		setDraft("");
		setError(null);
	};

	const update = (index: number, action: AiToolAction) => set(KEY, hosts.map((entry, i) => (i === index ? { ...entry, action } : entry)));
	const remove = (index: number) => set(KEY, hosts.filter((_, i) => i !== index));

	return (
		<section className={SECTION} aria-labelledby="custom-ai-hosts-title">
			<div className="space-y-0.5">
				<div className="flex flex-wrap items-center gap-2">
					<Label id="custom-ai-hosts-title" className="flex items-center gap-2">
						<Globe className="size-3.5" aria-hidden />
						{m.CUSTOM_AI_HOSTS_TITLE}
					</Label>
					<OverrideMark settingKey={KEY} label={m.CUSTOM_AI_HOSTS_TITLE} />
				</div>
				<p className={HINT}>{m.CUSTOM_AI_HOSTS_HINT}</p>
				<p className={APPLIES}>{m.CUSTOM_AI_HOSTS_APPLIES}</p>
				<PolicyHelpText id="customAiHosts" />
			</div>

			{hosts.length === 0 ? (
				<p className={`mt-3 ${HINT}`}>{m.CUSTOM_AI_HOSTS_EMPTY}</p>
			) : (
				<div className="mt-3 overflow-x-auto border-t border-stone-200 pt-3 dark:border-stone-700">
					<table className="w-full min-w-[420px] text-left text-xs">
						<thead className="text-stone-500 dark:text-stone-400">
							<tr>
								<th className="py-1 pr-3 font-medium">{m.CUSTOM_AI_HOSTS_COL_HOST}</th>
								<th className="py-1 pr-3 font-medium">{m.COLLECTOR_POLICY_AI_TOOLS_COL_ACTION}</th>
								<th className="py-1 font-medium">
									<span className="sr-only">{m.CUSTOM_AI_HOSTS_REMOVE_COLUMN}</span>
								</th>
							</tr>
						</thead>
						<tbody className="text-stone-800 dark:text-stone-200">
							{hosts.map((entry, index) => (
								<tr key={entry.host} className="border-t border-stone-100 dark:border-stone-800">
									<td className="py-1.5 pr-3 font-mono">{entry.host}</td>
									<td className="py-1.5 pr-3">
										<select
											aria-label={m.CUSTOM_AI_HOSTS_ACTION_FOR(entry.host)}
											className={`${CELL_SELECT} max-w-40`}
											disabled={disabled}
											value={entry.action}
											onChange={(e) => update(index, e.target.value as AiToolAction)}
										>
											{AI_TOOL_ACTIONS.map((action) => (
												<option key={action} value={action}>
													{actionLabel(action)}
												</option>
											))}
										</select>
									</td>
									<td className="py-1.5 text-right">
										<button
											type="button"
											disabled={disabled}
											onClick={() => remove(index)}
											aria-label={m.CUSTOM_AI_HOSTS_REMOVE(entry.host)}
											className="rounded-sm p-1 text-stone-500 hover:bg-stone-100 hover:text-stone-800 disabled:cursor-not-allowed disabled:opacity-50 dark:text-stone-400 dark:hover:bg-stone-800 dark:hover:text-stone-100"
										>
											<Trash2 className="size-3.5" aria-hidden />
										</button>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}

			<form
				className="mt-3 flex flex-wrap items-start gap-2 border-t border-stone-200 pt-3 dark:border-stone-700"
				onSubmit={(e) => {
					e.preventDefault();
					add();
				}}
			>
				<div className="min-w-56 flex-1">
					<label htmlFor="custom-ai-host-input" className="sr-only">
						{m.CUSTOM_AI_HOSTS_INPUT_LABEL}
					</label>
					<input
						id="custom-ai-host-input"
						type="text"
						inputMode="url"
						autoComplete="off"
						spellCheck={false}
						placeholder={m.CUSTOM_AI_HOSTS_PLACEHOLDER}
						value={draft}
						disabled={disabled || full}
						aria-invalid={error ? true : undefined}
						aria-describedby={error ? "custom-ai-host-error" : undefined}
						onChange={(e) => {
							setDraft(e.target.value);
							setError(null);
						}}
						className={`${CELL_SELECT} font-mono`}
					/>
				</div>
				<select
					aria-label={m.CUSTOM_AI_HOSTS_NEW_ACTION}
					className={`${CELL_SELECT} w-auto`}
					disabled={disabled || full}
					value={draftAction}
					onChange={(e) => setDraftAction(e.target.value as AiToolAction)}
				>
					{AI_TOOL_ACTIONS.map((action) => (
						<option key={action} value={action}>
							{actionLabel(action)}
						</option>
					))}
				</select>
				<button
					type="submit"
					disabled={disabled || full || !draft.trim()}
					className="rounded-md border border-stone-300 px-2.5 py-1 text-xs font-medium text-stone-800 hover:bg-stone-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-stone-700 dark:text-stone-100 dark:hover:bg-stone-800"
				>
					{m.CUSTOM_AI_HOSTS_ADD}
				</button>
			</form>
			{error ? (
				<p id="custom-ai-host-error" role="alert" className="mt-2 text-xs text-red-600 dark:text-red-400">
					{error}
				</p>
			) : null}
			{full ? <p className={`mt-2 ${HINT}`}>{m.CUSTOM_AI_HOSTS_FULL(MAX_CUSTOM_AI_HOSTS)}</p> : null}
			<p className={`mt-3 ${HINT}`}>{m.CUSTOM_AI_HOSTS_PERMISSION_NOTE}</p>
		</section>
	);
}
