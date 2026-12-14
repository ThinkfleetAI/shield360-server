"use client";

// The cost charts for applications instrumented with the Shield360 SDK.
//
// They read cost from LLM traces. Endpoint-collector and coding-agent data
// carries no per-span cost (that is priced in the spend report above), so on
// an install without instrumented applications every tile would read "No data
// to display" — a page of empty boxes that looks broken. Until some
// application reports cost in the range, this says so in one line and keeps
// the charts a click away.

import { ReactNode, useEffect, useState } from "react";
import { ChevronDown, ChevronRight, Info } from "lucide-react";
import getMessage from "@/constants/messages";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

/**
 * `superseded`: the spend report above has data. It already counts these
 * applications' LLM spend with every other source, while these older charts
 * count applications only (their "Total AI cost", request count and the
 * platform's own lines disagree with it), so they stay folded away until
 * asked for.
 */
export default function SdkCostSections({ children, superseded = false }: { children: ReactNode; superseded?: boolean }) {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const probe = useFetchWrapper<{ cost?: number | string }[]>();
	const [forced, setForced] = useState(false);

	useEffect(() => {
		if (!filter.timeLimit.start || !filter.timeLimit.end || pingStatus !== "success") return;
		probe.fireRequest({
			body: JSON.stringify(getFilterParamsForDashboard(filter)),
			requestType: "POST",
			url: "/api/metrics/llm/cost/time",
			responseDataKey: "data",
		});
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [filter, pingStatus]);

	const rows = Array.isArray(probe.data) ? probe.data : [];
	const hasCost = rows.some((row) => Number(row.cost) > 0);
	// Until the probe answers, and whenever there is cost, show the charts as
	// they always were.
	if (forced) return <>{children}</>;
	if (!superseded && (!probe.isFetched || hasCost)) return <>{children}</>;

	return (
		<section className="flex flex-col gap-2 rounded-md border border-dashed border-stone-300 p-4 text-sm dark:border-stone-700">
			<div className="flex items-start gap-2 text-stone-600 dark:text-stone-300">
				<Info className="mt-0.5 h-4 w-4 shrink-0" />
				<div>
					<p className="font-medium text-stone-900 dark:text-stone-100">{superseded ? m.COSTS_SDK_SUPERSEDED_TITLE : m.COSTS_SDK_EMPTY_TITLE}</p>
					<p className="text-xs text-stone-500 dark:text-stone-400">{superseded ? m.COSTS_SDK_SUPERSEDED_BODY : m.COSTS_SDK_EMPTY_BODY}</p>
				</div>
			</div>
			<button
				type="button"
				onClick={() => setForced(true)}
				className="inline-flex w-fit items-center gap-1 text-xs text-stone-600 underline-offset-2 hover:underline dark:text-stone-300"
			>
				{forced ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
				{m.COSTS_SDK_SHOW_ANYWAY}
			</button>
		</section>
	);
}
