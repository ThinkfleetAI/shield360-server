"use client";

import { useState, type ReactNode } from "react";
import getMessage from "@/constants/messages";
import type { Rule, RuleConditionGroup } from "@/types/rule-engine";
import { formatDateTime } from "@/utils/date";
import DetailSheet, { DetailFacts, DetailSection, DetailTrigger, useDetailRead } from "../detail-sheet";

// SHIELD: workspace detail drawers — a rule (Security's page) named in
// Engineering (a prompt's or a context's rules, an evaluation type's, a
// trace's governance): its name opens this read-only panel in place.

type RuleDetail = Rule & { condition_groups?: RuleConditionGroup[] };

export function RuleDetailSheet({ ruleId, name, open, onOpenChange }: { ruleId: string; name?: string; open: boolean; onOpenChange: (open: boolean) => void }) {
	const m = getMessage();
	const [read, retry] = useDetailRead<RuleDetail>(open ? `/api/rule-engine/rules/${encodeURIComponent(ruleId)}` : null);
	const title = read.state === "ready" ? read.data.name : name || ruleId;
	return (
		<DetailSheet open={open} onOpenChange={onOpenChange} title={title} description={m.WORKSPACE_DETAIL_RULE_DESCRIPTION} read={read} onRetry={retry} testId="rule-detail-sheet">
			{(rule) => (
				<>
					<DetailFacts
						rows={[
							{ label: m.WORKSPACE_DETAIL_STATUS, value: rule.status },
							{ label: m.WORKSPACE_DETAIL_DESCRIPTION, value: rule.description },
							{ label: m.WORKSPACE_DETAIL_RULE_MATCH, value: m.WORKSPACE_DETAIL_RULE_MATCH_VALUE(rule.group_operator) },
							{ label: m.WORKSPACE_DETAIL_UPDATED, value: rule.updated_at ? formatDateTime(rule.updated_at) : "" },
						]}
					/>
					<DetailSection title={m.WORKSPACE_DETAIL_RULE_CONDITIONS}>
						{rule.condition_groups?.length ? (
							<ol className="flex flex-col gap-3">
								{rule.condition_groups.map((group, i) => (
									<li key={group.id} className="rounded-md border border-stone-200 p-2 dark:border-stone-800">
										<p className="mb-1 text-xs text-tertiary">{m.WORKSPACE_DETAIL_RULE_GROUP(i + 1, group.condition_operator)}</p>
										<ul className="flex flex-col gap-1 font-mono text-xs text-text-primary">
											{(group.conditions || []).map((c) => (
												<li key={c.id} className="break-words">
													{c.field} {c.operator} {c.value}
												</li>
											))}
										</ul>
									</li>
								))}
							</ol>
						) : (
							<p className="text-sm text-tertiary">{m.WORKSPACE_DETAIL_NONE}</p>
						)}
					</DetailSection>
				</>
			)}
		</DetailSheet>
	);
}

/** A rule's name that opens its panel. */
export default function RuleDetailLink({ ruleId, name, className, children }: { ruleId: string; name?: string; className?: string; children?: ReactNode }) {
	const [open, setOpen] = useState(false);
	const label = name || ruleId;
	return (
		<>
			<DetailTrigger onOpen={() => setOpen(true)} className={className} title={getMessage().WORKSPACE_DETAIL_RULE_OPEN(label)}>
				{children ?? label}
			</DetailTrigger>
			<RuleDetailSheet ruleId={ruleId} name={name} open={open} onOpenChange={setOpen} />
		</>
	);
}
