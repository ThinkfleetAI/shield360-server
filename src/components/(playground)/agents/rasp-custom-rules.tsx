"use client";

/**
 * SHIELD: runtime protection (RASP) — the environment's custom rules on
 * RASP → Rules & setup (sdk/rasp/README.md "Custom rules"). Since the security
 * rules engine they are rules of the environment's rule set, changed only on
 * Security → Application security → Rules; this lists them read-only with a
 * link there. A "create a rule from a detection" link opens a draft rule on
 * the Rules page instead (nothing is saved until the person saves it there).
 */

import { useEffect } from "react";
import Link from "next/link";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel } from "@/components/(playground)/compliance/parts";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import type { RaspCustomRule } from "@/lib/security/rasp/custom-rules";
import { buildRuleExpression, conditionsFromLink, ruleDraftAction, type RuleDraftRequest } from "@/lib/security/rasp/rule-builder";
import { securityRulesHref } from "@/lib/security/rules/view";
import { getPingStatus } from "@/selectors/database-config";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

type RulesResponse = { rules: RaspCustomRule[]; updatedAt: string | null; canManage: boolean; managedBy?: string };

const HINT = "text-xs text-stone-500 dark:text-stone-400";
const LINK = "text-sm font-medium text-sky-700 underline-offset-2 hover:underline dark:text-sky-400";

/** The Rules page, for one app, with a draft expression rule when a detection asks for one. */
export const rulesPageHref = securityRulesHref;

export default function RaspCustomRules({ serviceName, ruleDraft }: { serviceName: string; apps?: string[]; ruleDraft?: RuleDraftRequest }) {
	const m = getMessage();
	const pingStatus = useRootStore(getPingStatus);
	const load = useFetchWrapper<RulesResponse>();

	const read = () => load.fireRequest({ url: "/api/app-security/rasp/rules", requestType: "GET", responseDataKey: "data" });
	useEffect(() => {
		if (pingStatus !== "success") return;
		void read();
		// fireRequest is stable per hook instance; the rules belong to the environment, so a project switch reloads them.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [pingStatus]);

	const conditions = ruleDraft ? conditionsFromLink(ruleDraft) : [];
	const draftHref = conditions.length ? rulesPageHref(serviceName, { expression: buildRuleExpression(conditions), action: ruleDraftAction(ruleDraft?.action) }) : null;

	if (pingStatus !== "success" || (!load.isFetched && load.isLoading)) return <IntermediateState type="loading" />;
	// SHIELD: Protection settings sub-tabs — the Custom rules tab says so, with a retry, when they cannot be read.
	if (load.error || !load.data) {
		return (
			<p role="alert" className="flex items-center gap-3 text-sm text-red-600 dark:text-red-400">
				{m.RASP_RULES_LOAD_FAILED}
				<Button size="sm" variant="outline" onClick={() => void read()}>
					{m.RASP_QUEUE_RETRY}
				</Button>
			</p>
		);
	}
	const rules = load.data?.rules ?? [];

	return (
		<Panel
			title={m.RASP_RULES_TITLE}
			actions={
				<Link href={rulesPageHref(serviceName)} className={LINK}>
					{m.SR_OPEN_RULES}
				</Link>
			}
		>
			<div className="flex flex-col gap-4">
				<p className={`max-w-3xl ${HINT}`}>{m.SR_READ_ONLY_RASP_RULES}</p>
				{draftHref ? (
					<p className="text-xs text-amber-700 dark:text-amber-400">
						{m.RASP_RULES_FROM_DETECTION_NOTE}{" "}
						<Link href={draftHref} className={LINK}>
							{m.SR_OPEN_RULES}
						</Link>
					</p>
				) : null}
				{rules.length === 0 ? (
					<p className="rounded-md border border-dashed border-stone-300 p-4 text-center text-sm text-stone-500 dark:border-stone-700 dark:text-stone-400">{m.RASP_RULES_EMPTY}</p>
				) : (
					<ol className="divide-y divide-stone-200 rounded-md border border-stone-200 dark:divide-stone-800 dark:border-stone-800">
						{rules.map((r) => (
							<li key={r.id} className="flex flex-col gap-1 p-3" aria-label={r.name || r.id}>
								<div className="flex flex-wrap items-center gap-2 text-sm">
									<span className="font-medium text-stone-900 dark:text-stone-100">{r.name}</span>
									<span className="rounded bg-stone-100 px-1.5 py-0.5 text-xs text-stone-700 dark:bg-stone-800 dark:text-stone-300">{m.RASP_RULE_ACTION_LABELS[r.action] ?? r.action}</span>
									<span className={HINT}>{r.enabled ? m.SR_FILTER_ON : m.SR_FILTER_OFF}</span>
									<span className={HINT}>{r.apps.length ? r.apps.join(", ") : m.RASP_RULES_EVERY_APP}</span>
								</div>
								<code className="font-mono text-xs break-all text-stone-700 dark:text-stone-300">{r.expression}</code>
							</li>
						))}
					</ol>
				)}
			</div>
		</Panel>
	);
}
