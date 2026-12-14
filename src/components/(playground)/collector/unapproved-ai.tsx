"use client";

/**
 * Visibility → Overview: AI use in the period that is outside the approved
 * list. Hidden while the check is off, so an organisation that has not made a
 * list sees nothing new.
 */

import { useEffect } from "react";
import { ShieldCheck } from "lucide-react";
import EntityLink from "@/components/(playground)/collector/entity-link";
import { Panel } from "@/components/(playground)/compliance/parts";
import getMessage from "@/constants/messages";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import type { UnapprovedReport } from "@/lib/platform/governance/approved-models";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import { formatDateTime } from "@/utils/date";
import { vendorName } from "@/lib/platform/governance/inventory/display";
import { usageToolLabel } from "@/components/(playground)/costs/tool-label";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

export default function UnapprovedAi() {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<UnapprovedReport>();

	useEffect(() => {
		if (!filter.timeLimit.start || !filter.timeLimit.end || pingStatus !== "success") return;
		fireRequest({
			body: JSON.stringify(getFilterParamsForDashboard(filter)),
			requestType: "POST",
			url: "/api/governance/approved-models/usage",
			responseDataKey: "data",
		});
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [filter, pingStatus]);

	// Loading quietly: this panel appears only for organisations with a list.
	if (pingStatus !== "success" || (!isFetched && isLoading)) return null;
	if (error) return <p className="text-sm text-red-600 dark:text-red-400">{m.UNAPPROVED_AI_LOAD_FAILED}</p>;

	const report = data as UnapprovedReport | undefined;
	if (!report?.enabled) return null;

	return (
		<Panel title={m.UNAPPROVED_AI_TITLE}>
			{report.items.length ? (
				<>
					<p className="mb-3 text-sm text-amber-800 dark:text-amber-300">
						{m.UNAPPROVED_AI_SUMMARY(report.summary.items, report.summary.people, report.summary.machines)}
					</p>
					<div className="overflow-x-auto">
						<table className="w-full text-left text-sm">
							<thead className="text-xs text-stone-500 dark:text-stone-400">
								<tr className="border-b border-stone-200 dark:border-stone-800">
									<th className="py-2 pr-3 font-medium">{m.UNAPPROVED_AI_COLUMN_WHAT}</th>
									<th className="py-2 pr-3 font-medium">{m.UNAPPROVED_AI_COLUMN_PROVIDER}</th>
									<th className="py-2 pr-3 font-medium">{m.UNAPPROVED_AI_COLUMN_MODEL}</th>
									<th className="py-2 pr-3 font-medium">{m.UNAPPROVED_AI_COLUMN_WHO}</th>
									<th className="py-2 pr-3 font-medium">{m.UNAPPROVED_AI_COLUMN_LAST_SEEN}</th>
								</tr>
							</thead>
							<tbody className="text-stone-800 dark:text-stone-200">
								{report.items.map((item) => (
									<tr
										key={`${item.kind}:${item.name}:${item.vendor}:${item.model}`}
										className="border-b border-stone-100 align-top last:border-0 dark:border-stone-800/60"
									>
										<td className="py-2 pr-3">
											{/* SHIELD: the product name ("GitHub Copilot"); the reported key stays in the tooltip. */}
											<div className="font-medium" title={item.name}>
												{usageToolLabel(item.name)}
											</div>
											<div className="text-xs text-stone-500 dark:text-stone-400">
												{item.kind === "network" ? m.UNAPPROVED_AI_NETWORK : item.kind === "guard" ? m.UNAPPROVED_AI_GUARD : m.UNAPPROVED_AI_REASON[item.reason]}
											</div>
										</td>
										<td className="py-2 pr-3">{vendorName(item.vendor)}</td>
										<td className="py-2 pr-3 font-mono text-xs">{item.model || "—"}</td>
										<td className="py-2 pr-3">
											<div className="flex flex-wrap gap-x-2">
												{item.people.map((p) => (
													<EntityLink key={p} kind="person" name={p} label={report.names?.[p]} />
												))}
											</div>
											<div className="text-xs text-stone-500 dark:text-stone-400">
												{item.machines.map((c, i) => (
													<span key={c}>
														{i ? ", " : ""}
														<EntityLink kind="computer" name={c} />
													</span>
												))}
											</div>
										</td>
										<td className="py-2 pr-3 text-xs tabular-nums text-stone-600 dark:text-stone-300">{formatDateTime(item.lastSeen)}</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				</>
			) : (
				<p className="flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-400">
					<ShieldCheck className="h-4 w-4" />
					{m.UNAPPROVED_AI_ALL_CLEAR}
				</p>
			)}
		</Panel>
	);
}
