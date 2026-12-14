"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import type { DecisionRow } from "@/lib/platform/agent-authorization/log";
import type { Person } from "@/lib/platform/agent-authorization/overview";
import { MUTED, OutcomeChip, ROW, TABLE, TD, TH, THEAD, callAuthz, personName, when } from "./shared";

// SHIELD: agent authorization — the decision log, with "why?" for each entry:
// what the reason means, what would allow it, and how it is decided now.

type Explanation = { meaning: string; fix: string; now: { outcome: string; message: string } | null };

function Why({ id }: { id: string }) {
	const m = getMessage();
	const [open, setOpen] = useState(false);
	const [data, setData] = useState<Explanation | null>(null);
	const [error, setError] = useState<string | null>(null);
	const load = async () => {
		setOpen(!open);
		if (data || open) return;
		try {
			setData(await callAuthz<Explanation>(`/api/agent-authorization/decisions/${id}`));
		} catch (e) {
			setError((e as Error).message);
		}
	};
	return (
		<div className="flex flex-col gap-1">
			<Button size="sm" variant="ghost" className="h-6 px-1 text-xs" onClick={load} aria-expanded={open}>
				{m.AGENT_AUTHZ_WHY}
			</Button>
			{open && (
				<div className="max-w-sm rounded-sm border border-stone-200 p-2 text-xs dark:border-stone-800" role="region" aria-label={m.AGENT_AUTHZ_WHY_TITLE}>
					{error && <p className="text-red-700 dark:text-red-300">{error}</p>}
					{!data && !error && <p className={MUTED}>{m.AGENT_AUTHZ_LOADING}</p>}
					{data && (
						<>
							<p className="text-stone-800 dark:text-stone-100">{data.meaning}</p>
							{data.fix && (
								<p className="mt-1 text-stone-600 dark:text-stone-300">
									{m.AGENT_AUTHZ_SIM_FIX}: {data.fix}
								</p>
							)}
							{data.now && <p className={`mt-1 ${MUTED}`}>{m.AGENT_AUTHZ_WHY_NOW(m.AGENT_AUTHZ_OUTCOME_LABELS[data.now.outcome] ?? data.now.outcome)}</p>}
						</>
					)}
				</div>
			)}
		</div>
	);
}

export default function DecisionLog({ decisions, people, showAgent }: { decisions: DecisionRow[]; people: Record<string, Person>; showAgent?: boolean }) {
	const m = getMessage();
	if (!decisions.length) return <p className={MUTED}>{m.AGENT_AUTHZ_DECISIONS_EMPTY}</p>;
	return (
		<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
			<table className={TABLE}>
				<thead className={THEAD}>
					<tr>
						<th className={TH}>{m.AGENT_AUTHZ_COL_WHEN}</th>
						{showAgent && <th className={TH}>{m.AGENT_AUTHZ_COL_AGENT}</th>}
						<th className={TH}>{m.AGENT_AUTHZ_COL_POINT}</th>
						<th className={TH}>{m.AGENT_AUTHZ_COL_TARGET}</th>
						<th className={TH}>{m.AGENT_AUTHZ_COL_OUTCOME}</th>
						<th className={TH}>{m.AGENT_AUTHZ_COL_FOR}</th>
						<th className={TH}>{m.AGENT_AUTHZ_COL_POLICY}</th>
						<th className={TH} />
					</tr>
				</thead>
				<tbody>
					{decisions.map((d) => (
						<tr key={d.id} className={ROW}>
							<td className={`${TD} whitespace-nowrap`}>{when(d.createdAt)}</td>
							{showAgent && <td className={TD}>{d.agentName}</td>}
							<td className={TD}>{m.AGENT_AUTHZ_POINT_LABELS[d.point] ?? d.point}</td>
							<td className={TD}>
								<span className="font-mono">{d.target}</span>
								<div className={MUTED}>
									{m.AGENT_AUTHZ_DIMENSION_LABELS[d.dimension] ?? d.dimension}
									{d.action ? ` · ${m.AGENT_AUTHZ_ACTION_LABELS[d.action] ?? d.action}` : ""}
								</div>
							</td>
							<td className={TD}>
								<OutcomeChip outcome={d.outcome} />
								<div className={`mt-1 max-w-xs ${MUTED}`}>{m.AGENT_AUTHZ_REASONS[d.reason] ?? d.reason}</div>
							</td>
							<td className={TD}>
								{d.onBehalfOfUserId ? personName(people, d.onBehalfOfUserId) : d.onBehalfOfRef ? m.AGENT_AUTHZ_UNKNOWN_PERSON : "—"}
								{d.delegationChain?.length ? <div className={MUTED}>{m.AGENT_DELEGATION_VIA(d.delegationChain.join(" → "))}</div> : null}
							</td>
							<td className={`${TD} font-mono`}>{d.policyVersion}</td>
							<td className={TD}>{d.outcome !== "allow" && <Why id={d.id} />}</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}
