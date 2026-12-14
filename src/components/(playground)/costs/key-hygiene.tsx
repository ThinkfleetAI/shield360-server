"use client";

/**
 * Costs → API keys → keys to clean up.
 *
 * Live vendor keys that should probably be revoked. Unlike the spend above it,
 * this does not follow the page's time range: a key is stale measured from
 * today, whatever period is being looked at.
 */

import { useEffect } from "react";
import { ShieldCheck } from "lucide-react";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel } from "@/components/(playground)/compliance/parts";
import getMessage from "@/constants/messages";
import { keyDisplay } from "@/utils/key-hint";
import type { KeyHygiene as KeyHygieneReport, Severity } from "@/lib/platform/spend/key-hygiene";
import { getPingStatus } from "@/selectors/database-config";
import { useRootStore } from "@/store";
import { formatDateTime } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

const SEVERITY_TONE: Record<Severity, string> = {
	high: "bg-red-50 text-red-700 ring-red-600/20 dark:bg-red-500/10 dark:text-red-300 dark:ring-red-400/30",
	medium: "bg-amber-50 text-amber-800 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-400/30",
	low: "bg-stone-50 text-stone-600 ring-stone-500/20 dark:bg-stone-500/10 dark:text-stone-300 dark:ring-stone-400/30",
};

export default function KeyHygiene() {
	const m = getMessage();
	const pingStatus = useRootStore(getPingStatus);
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<KeyHygieneReport>();

	useEffect(() => {
		if (pingStatus !== "success") return;
		fireRequest({ body: "{}", requestType: "POST", url: "/api/costs/keys/hygiene", responseDataKey: "data" });
		// fireRequest is stable per hook instance; a project switch changes the ping state.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [pingStatus]);

	if (pingStatus !== "success" || (!isFetched && isLoading)) return <IntermediateState type="loading" />;
	if (error) return <p className="text-sm text-red-600 dark:text-red-400">{m.KEY_HYGIENE_LOAD_FAILED}</p>;

	const report = data as KeyHygieneReport | undefined;
	// With no keys listed the spend panel above already explains how to connect one.
	if (!report?.connected) return null;

	return (
		<Panel title={m.KEY_HYGIENE_TITLE}>
			<p className="mb-3 text-sm text-stone-600 dark:text-stone-300">{m.KEY_HYGIENE_INTRO(report.staleAfterDays)}</p>
			{report.items.length ? (
				<div className="overflow-x-auto">
					<table className="w-full text-left text-sm">
						<thead className="text-xs text-stone-500 dark:text-stone-400">
							<tr className="border-b border-stone-200 dark:border-stone-800">
								<th className="py-2 pr-3 font-medium">{m.KEY_HYGIENE_COLUMN_KEY}</th>
								<th className="py-2 pr-3 font-medium">{m.KEY_HYGIENE_COLUMN_OWNER}</th>
								<th className="py-2 pr-3 font-medium">{m.KEY_HYGIENE_COLUMN_LAST_USED}</th>
								<th className="py-2 pr-3 font-medium">{m.KEY_HYGIENE_COLUMN_WHY}</th>
							</tr>
						</thead>
						<tbody className="text-stone-800 dark:text-stone-200">
							{report.items.map((k) => (
								<tr key={`${k.source}:${k.keyId}`} className="border-b border-stone-100 align-top last:border-0 dark:border-stone-800/60">
									<td className="py-2 pr-3">
										<div className="font-medium">{keyDisplay(k).primary}</div>
										<div className="text-xs text-stone-500 dark:text-stone-400">
											{k.product}
											{k.project ? ` · ${k.project}` : ""}
										</div>
										{/* SHIELD: a short fingerprint; the vendor's key id is in the tooltip. Never characters of the key. */}
										<div className="text-xs text-stone-500 dark:text-stone-400" title={keyDisplay(k).title}>
											{keyDisplay(k).secondary}
										</div>
									</td>
									<td className="py-2 pr-3">
										{k.ownerEmail || k.ownerName || <span className="text-stone-500 dark:text-stone-400">{m.KEY_HYGIENE_NO_OWNER}</span>}
									</td>
									<td className="py-2 pr-3 text-xs tabular-nums text-stone-600 dark:text-stone-300">
										{k.lastActivity ? formatDateTime(k.lastActivity) : m.KEY_HYGIENE_NEVER}
									</td>
									<td className="py-2 pr-3">
										<span className={`mr-2 inline-flex rounded-sm px-1.5 py-0.5 text-xs font-medium ring-1 ring-inset ${SEVERITY_TONE[k.severity]}`}>
											{m.KEY_HYGIENE_SEVERITY[k.severity]}
										</span>
										<span className="text-xs text-stone-600 dark:text-stone-300">{k.issues.map((issue) => m.KEY_HYGIENE_ISSUE[issue]).join(" · ")}</span>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			) : (
				<p className="flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-400">
					<ShieldCheck className="h-4 w-4" />
					{m.KEY_HYGIENE_ALL_CLEAR(report.checked)}
				</p>
			)}
			{!report.directoryConnected ? <p className="mt-3 text-xs text-stone-500 dark:text-stone-400">{m.KEY_HYGIENE_NO_DIRECTORY}</p> : null}
		</Panel>
	);
}
