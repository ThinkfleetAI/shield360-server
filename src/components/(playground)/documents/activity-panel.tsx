"use client";

// What agents did with documents: searches, listings, reads and refusals,
// with how many sensitive values were redacted. Never file contents.

import { useEffect } from "react";
import { RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { formatDateTime } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import type { DocumentSourceRow } from "./types";

type Row = {
	id: string;
	agent_name: string;
	tool: string;
	outcome: string;
	error: string;
	duration_ms: number;
	redactions: number;
	resource_id: string;
	created_at: string;
};

const OUTCOME_STYLE: Record<string, string> = {
	ok: "border-emerald-300 text-emerald-700 dark:text-emerald-400",
	denied: "border-red-300 text-red-600",
	error: "border-amber-300 text-amber-700",
};

export default function DocumentsActivityPanel({ sources }: { sources: DocumentSourceRow[] }) {
	const m = getMessage();
	const activity = useFetchWrapper<Row[]>();
	const load = () => activity.fireRequest({ requestType: "GET", url: "/api/documents/activity", responseDataKey: "data" });
	useEffect(() => {
		load();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);
	const rows = Array.isArray(activity.data) ? activity.data : [];
	const sourceName = (id: string) => sources.find((s) => s.id === id)?.name || "";

	return (
		<div className="flex flex-col gap-3">
			<div className="flex items-center justify-between">
				<p className="text-sm text-stone-600 dark:text-stone-300">{m.DOCUMENTS_ACTIVITY_INTRO}</p>
				<Button size="sm" variant="ghost" className="h-8 gap-1" onClick={load}>
					<RefreshCw className="h-3.5 w-3.5" />
					{m.AGENT_ACCESS_REFRESH}
				</Button>
			</div>
			{rows.length === 0 ? (
				<p className="rounded-md border border-dashed border-stone-300 p-4 text-sm text-stone-500 dark:border-stone-700">{m.DOCUMENTS_NO_ACTIVITY}</p>
			) : (
				<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
					<table className="w-full text-xs">
						<thead>
							<tr className="border-b border-stone-200 text-left text-stone-500 dark:border-stone-800">
								<th className="px-3 py-2 font-medium">{m.AGENT_ACCESS_COL_WHEN}</th>
								<th className="px-3 py-2 font-medium">{m.AGENT_ACCESS_COL_AGENT}</th>
								<th className="px-3 py-2 font-medium">{m.AGENT_ACCESS_COL_TOOL}</th>
								<th className="px-3 py-2 font-medium">{m.DOCUMENTS_SOURCE}</th>
								<th className="px-3 py-2 font-medium">{m.AGENT_ACCESS_COL_OUTCOME}</th>
								<th className="px-3 py-2 text-right font-medium">{m.DOCUMENTS_COL_REDACTED}</th>
								<th className="px-3 py-2 text-right font-medium">{m.AGENT_ACCESS_COL_MS}</th>
							</tr>
						</thead>
						<tbody>
							{rows.map((row) => (
								<tr key={row.id} className="border-b border-stone-100 last:border-0 dark:border-stone-900">
									<td className="whitespace-nowrap px-3 py-1.5 text-stone-500">{formatDateTime(row.created_at)}</td>
									<td className="px-3 py-1.5">{row.agent_name}</td>
									<td className="px-3 py-1.5 font-mono">{row.tool}</td>
									<td className="px-3 py-1.5">{sourceName(row.resource_id) || <span className="text-stone-400">—</span>}</td>
									<td className="px-3 py-1.5">
										<Badge variant="outline" className={OUTCOME_STYLE[row.outcome] || ""} title={row.error || undefined}>
											{row.outcome}
										</Badge>
										{row.outcome !== "ok" && row.error && <span className="ml-2 text-stone-500">{row.error.slice(0, 80)}</span>}
									</td>
									<td className="px-3 py-1.5 text-right tabular-nums">{row.redactions > 0 ? row.redactions : <span className="text-stone-400">0</span>}</td>
									<td className="px-3 py-1.5 text-right tabular-nums text-stone-500">{row.duration_ms}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</div>
	);
}
