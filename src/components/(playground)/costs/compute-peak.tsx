"use client";

/**
 * SHIELD: Costs → Compute — "What runs at the peak" for one workload whose
 * memory spikes: its highest-memory minutes and the requests running then,
 * against how often its pods serve them the rest of the time
 * (lib/platform/compute-cost/peak.ts). Read when asked, one workload at a time.
 */

import { useEffect, useState } from "react";
import IntermediateState from "@/components/(playground)/intermediate-state";
import getMessage from "@/constants/messages";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import type { PeakReport } from "@/lib/platform/compute-cost/peak";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";

const TH = "px-2 py-1.5 text-left font-medium";
const TH_NUM = "px-2 py-1.5 text-right font-medium";
const TD = "px-2 py-1";
const TD_NUM = "px-2 py-1 text-right tabular-nums";

function gib(value: number | null): string {
	if (value === null) return "—";
	const mib = value / 1024 ** 2;
	return mib < 1024 ? `${Math.max(1, Math.round(mib))}Mi` : `${Math.round((mib / 1024) * 10) / 10}Gi`;
}

const pct = (v: number) => `${Math.round(v * 1000) / 10}%`;

export default function ComputePeak({ pods }: { pods: string[] }) {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const [report, setReport] = useState<PeakReport | null>(null);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let live = true;
		(async () => {
			try {
				const response = await fetch("/api/costs/compute/peak", {
					method: "POST",
					cache: "no-store",
					headers: getRequestHeaders({ "Content-Type": "application/json" }),
					body: JSON.stringify({ ...getFilterParamsForDashboard(filter), pods }),
				});
				const body = (await response.json().catch(() => ({}))) as { data?: PeakReport; err?: string };
				if (!live) return;
				if (!response.ok || !body.data) setError(body.err || m.COMPUTE_COSTS_PEAK_FAILED);
				else setReport(body.data);
			} catch {
				if (live) setError(m.COMPUTE_COSTS_PEAK_FAILED);
			}
		})();
		return () => {
			live = false;
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [pods.join(","), filter.timeLimit.start, filter.timeLimit.end]);

	if (error) return <p className="text-xs text-red-700 dark:text-red-300">{error}</p>;
	if (!report)
		return (
			<div className="flex items-center gap-2 text-xs text-stone-500 dark:text-stone-400">
				<IntermediateState type="loading" classNames="w-auto p-0" />
				<span>{m.COMPUTE_COSTS_PEAK_LOADING}</span>
			</div>
		);

	const peak = report.peaks[0]?.memoryBytes ?? null;
	return (
		<div className="flex flex-col gap-2 text-xs">
			<p className="max-w-4xl text-stone-600 dark:text-stone-300">{m.COMPUTE_COSTS_PEAK_INTRO(gib(peak), gib(report.typicalBytes))}</p>
			{report.peaks.length ? (
				<p className="text-stone-500 dark:text-stone-400">
					{m.COMPUTE_COSTS_PEAK_WHEN}:{" "}
					{report.peaks
						.slice(0, 3)
						.map((p) => `${new Date(p.at).toLocaleString("en-US")} (${p.pod}, ${gib(p.memoryBytes)})`)
						.join(" · ")}
				</p>
			) : null}
			{report.noTraces ? (
				<p className="text-stone-500 dark:text-stone-400">{m.COMPUTE_COSTS_PEAK_NO_TRACES}</p>
			) : !report.suspects.length ? (
				<p className="text-stone-500 dark:text-stone-400">{m.COMPUTE_COSTS_PEAK_NONE}</p>
			) : (
				<>
					<table className="w-full max-w-4xl">
						<thead className="border-b border-stone-200 text-stone-500 dark:border-stone-800 dark:text-stone-400">
							<tr>
								<th className={TH}>{m.COMPUTE_COSTS_PEAK_COL_REQUEST}</th>
								<th className={TH_NUM}>{m.COMPUTE_COSTS_PEAK_COL_AT_PEAK}</th>
								<th className={TH_NUM}>{m.COMPUTE_COSTS_PEAK_COL_PEAK_SHARE}</th>
								<th className={TH_NUM}>{m.COMPUTE_COSTS_PEAK_COL_USUAL_SHARE}</th>
								<th className={TH_NUM}>{m.COMPUTE_COSTS_PEAK_COL_LIFT}</th>
							</tr>
						</thead>
						<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
							{report.suspects.map((s) => (
								<tr key={`${s.app}\u0000${s.request}`}>
									<td className={`${TD} max-w-[24rem] truncate`} title={`${s.app} · ${s.request}`}>
										<span className="font-mono">{s.request}</span>
										{s.app ? <span className="text-stone-500 dark:text-stone-400"> · {s.app}</span> : null}
									</td>
									<td className={TD_NUM}>{s.atPeak.toLocaleString("en-US")}</td>
									<td className={TD_NUM}>{pct(s.peakShare)}</td>
									<td className={TD_NUM}>{pct(s.usualShare)}</td>
									<td className={`${TD_NUM} font-medium`}>{s.lift === null ? m.COMPUTE_COSTS_PEAK_ONLY_AT_PEAK : m.COMPUTE_COSTS_PEAK_LIFT(String(s.lift))}</td>
								</tr>
							))}
						</tbody>
					</table>
					<p className="max-w-4xl text-stone-500 dark:text-stone-400">{m.COMPUTE_COSTS_PEAK_ADVICE}</p>
				</>
			)}
		</div>
	);
}
