"use client";

/**
 * SHIELD: AI in use on a computer or by a person, from running processes:
 * applications that reached an AI service (with the AI hostnames they
 * contacted) and applications with AI inference loaded on the device. See
 * lib/platform/collector/ai-signals.ts.
 */

import { useEffect } from "react";
import { Badge } from "@/components/ui/badge";
import IntermediateState from "@/components/(playground)/intermediate-state";
import type { Subject } from "@/components/(playground)/collector/subject-filter";
import getMessage from "@/constants/messages";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { formatDateTime } from "@/utils/date";

type AiSignals = {
	network: { app: string; process: string; provider: string; kind: string; hosts: string[]; byHostname: boolean; samples: number; lastSeen: string }[];
	onDevice: { app: string; process: string; runtimes: string[]; modelFormats: string[]; system: boolean; lastSeen: string }[];
};

const when = (value: string | null) => formatDateTime(value, undefined, "—");

function Heading({ title, hint }: { title: string; hint: string }) {
	return (
		<div className="mb-2">
			<h3 className="text-sm font-medium text-stone-900 dark:text-stone-100">{title}</h3>
			<p className="text-xs text-stone-500 dark:text-stone-400">{hint}</p>
		</div>
	);
}

export default function CollectorAiSignals({ subject }: { subject: Subject }) {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const signals = useFetchWrapper<AiSignals[]>();

	useEffect(() => {
		if (!filter.timeLimit.start || !filter.timeLimit.end || pingStatus !== "success") return;
		signals.fireRequest({
			body: JSON.stringify({ ...getFilterParamsForDashboard(filter), userName: subject.userName, hostName: subject.hostName }),
			requestType: "POST",
			url: "/api/visibility/ai-signals",
			responseDataKey: "data",
		});
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [filter, pingStatus, subject.userName, subject.hostName]);

	if (pingStatus === "pending" || (!signals.isFetched && signals.isLoading)) {
		return <IntermediateState type="loading" classNames="h-40" />;
	}
	if (signals.error) {
		return <p className="text-sm text-red-600 dark:text-red-400">{m.VISIBILITY_AI_SIGNALS_ERROR}</p>;
	}
	const data = Array.isArray(signals.data) ? signals.data[0] : undefined;
	const network = data?.network ?? [];
	const onDevice = data?.onDevice ?? [];

	return (
		<div className="flex flex-col gap-6">
			<div>
				<Heading title={m.VISIBILITY_AI_SIGNALS_NETWORK_TITLE} hint={m.VISIBILITY_AI_SIGNALS_NETWORK_HINT} />
				{network.length === 0 ? (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.VISIBILITY_AI_SIGNALS_NETWORK_EMPTY}</p>
				) : (
					<div className="overflow-x-auto">
						<table className="w-full text-left text-sm">
							<thead className="text-xs text-stone-500 dark:text-stone-400">
								<tr className="border-b border-stone-200 dark:border-stone-800">
									<th className="py-2 pr-3 font-medium">{m.VISIBILITY_AI_SIGNALS_APP}</th>
									<th className="py-2 pr-3 font-medium">{m.VISIBILITY_AI_SIGNALS_PROVIDER}</th>
									<th className="py-2 pr-3 font-medium">{m.VISIBILITY_AI_SIGNALS_HOSTS}</th>
									<th className="py-2 pr-3 font-medium">{m.VISIBILITY_AI_SIGNALS_LAST_SEEN}</th>
								</tr>
							</thead>
							<tbody className="text-stone-800 dark:text-stone-200">
								{network.map((row) => (
									<tr key={`${row.provider}-${row.process}-${row.app}`} className="border-b border-stone-100 last:border-0 dark:border-stone-800/60">
										<td className="py-2 pr-3">
											{row.app}
											{row.app !== row.process && <span className="ml-1 text-xs text-stone-500 dark:text-stone-400">({row.process})</span>}
										</td>
										<td className="py-2 pr-3">
											{row.provider}
											{row.kind && <span className="ml-1 text-xs text-stone-500 dark:text-stone-400">{m.VISIBILITY_AI_SIGNALS_KIND_LABELS[row.kind] || row.kind}</span>}
										</td>
										<td className="py-2 pr-3">
											{row.hosts.length ? (
												<span className="break-all font-mono text-xs">{row.hosts.join(", ")}</span>
											) : (
												<span className="text-xs text-stone-500 dark:text-stone-400">{m.VISIBILITY_AI_SIGNALS_BY_ADDRESS}</span>
											)}
										</td>
										<td className="whitespace-nowrap py-2 pr-3 tabular-nums">{when(row.lastSeen)}</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				)}
			</div>
			<div>
				<Heading title={m.VISIBILITY_AI_SIGNALS_ON_DEVICE_TITLE} hint={m.VISIBILITY_AI_SIGNALS_ON_DEVICE_HINT} />
				{onDevice.length === 0 ? (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.VISIBILITY_AI_SIGNALS_ON_DEVICE_EMPTY}</p>
				) : (
					<div className="overflow-x-auto">
						<table className="w-full text-left text-sm">
							<thead className="text-xs text-stone-500 dark:text-stone-400">
								<tr className="border-b border-stone-200 dark:border-stone-800">
									<th className="py-2 pr-3 font-medium">{m.VISIBILITY_AI_SIGNALS_APP}</th>
									<th className="py-2 pr-3 font-medium">{m.VISIBILITY_AI_SIGNALS_RUNTIMES}</th>
									<th className="py-2 pr-3 font-medium">{m.VISIBILITY_AI_SIGNALS_LAST_SEEN}</th>
								</tr>
							</thead>
							<tbody className="text-stone-800 dark:text-stone-200">
								{onDevice.map((row) => (
									<tr key={`${row.process}-${row.app}`} className="border-b border-stone-100 last:border-0 dark:border-stone-800/60">
										<td className="py-2 pr-3">
											{row.app}
											{row.system && (
												<Badge variant="outline" className="ml-2 font-normal">
													{m.VISIBILITY_AI_SIGNALS_OS_FEATURE}
												</Badge>
											)}
										</td>
										<td className="py-2 pr-3">
											<div className="flex flex-wrap gap-1">
												{row.runtimes.map((id) => (
													<Badge key={id} variant="secondary" className="font-normal">
														{m.VISIBILITY_AI_SIGNALS_RUNTIME_LABELS[id] || id}
													</Badge>
												))}
												{row.modelFormats.length > 0 && (
													<Badge variant="outline" className="font-normal">
														{m.VISIBILITY_AI_SIGNALS_LOCAL_MODEL(row.modelFormats.join(", "))}
													</Badge>
												)}
											</div>
										</td>
										<td className="whitespace-nowrap py-2 pr-3 tabular-nums">{when(row.lastSeen)}</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				)}
			</div>
		</div>
	);
}
