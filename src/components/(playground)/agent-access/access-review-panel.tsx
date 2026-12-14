"use client";

/**
 * Agent access → Agents: access each live agent holds and has not used. It
 * only reports; revoking an agent or narrowing a grant is done on the agent.
 */

import { useEffect } from "react";
import { ShieldCheck } from "lucide-react";
import { Panel } from "@/components/(playground)/compliance/parts";
import getMessage from "@/constants/messages";
import type { AccessFinding, LeastPrivilegeReport } from "@/lib/platform/agent-gateway/least-privilege";
import { formatDateTime } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

function describe(finding: AccessFinding): string {
	const issue = getMessage().AGENT_ACCESS_REVIEW_ISSUE;
	const resource = finding.resourceName || finding.resourceKind || "";
	switch (finding.issue) {
		case "idle-agent":
			return issue["idle-agent"]();
		case "unused-grant":
			return issue["unused-grant"](resource);
		case "unused-tools":
			return issue["unused-tools"](resource, finding.tools || []);
		case "all-tools":
			return issue["all-tools"](resource, finding.tools || []);
	}
}

export default function AccessReviewPanel() {
	const m = getMessage();
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<LeastPrivilegeReport>();

	useEffect(() => {
		fireRequest({ requestType: "GET", url: "/api/agent-access/least-privilege", responseDataKey: "data" });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	if (!isFetched && isLoading) return null;
	if (error) return <p className="text-sm text-red-600 dark:text-red-400">{m.AGENT_ACCESS_REVIEW_LOAD_FAILED}</p>;
	const report = data as LeastPrivilegeReport | undefined;
	// With no agents the panel below explains how to create one.
	if (!report?.agents) return null;

	return (
		<Panel title={m.AGENT_ACCESS_REVIEW_TITLE}>
			<p className="mb-3 text-sm text-stone-600 dark:text-stone-300">{m.AGENT_ACCESS_REVIEW_INTRO(report.lookbackDays)}</p>
			{report.findings.length ? (
				<div className="overflow-x-auto">
					<table className="w-full text-left text-sm">
						<thead className="text-xs text-stone-500 dark:text-stone-400">
							<tr className="border-b border-stone-200 dark:border-stone-800">
								<th className="py-2 pr-3 font-medium">{m.AGENT_ACCESS_REVIEW_COLUMN_AGENT}</th>
								<th className="py-2 pr-3 font-medium">{m.AGENT_ACCESS_REVIEW_COLUMN_FINDING}</th>
								<th className="py-2 pr-3 font-medium">{m.AGENT_ACCESS_REVIEW_COLUMN_LAST_USED}</th>
							</tr>
						</thead>
						<tbody className="text-stone-800 dark:text-stone-200">
							{report.findings.map((f) => (
								<tr
									key={`${f.agentId}:${f.grantId || ""}:${f.issue}`}
									className="border-b border-stone-100 align-top last:border-0 dark:border-stone-800/60"
								>
									<td className="py-2 pr-3 font-medium">{f.agentName}</td>
									<td className="py-2 pr-3 text-stone-600 dark:text-stone-300">{describe(f)}</td>
									<td className="py-2 pr-3 text-xs tabular-nums text-stone-600 dark:text-stone-300">
										{f.lastUsedAt ? formatDateTime(f.lastUsedAt) : m.AGENT_ACCESS_REVIEW_NEVER}
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			) : (
				<p className="flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-400">
					<ShieldCheck className="h-4 w-4" />
					{m.AGENT_ACCESS_REVIEW_ALL_CLEAR(report.agents, report.grants)}
				</p>
			)}
		</Panel>
	);
}
