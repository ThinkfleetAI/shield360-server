"use client";

// SHIELD: traces explorer — the traces list (ObservabilitySignalList, with its
// search, time range, chart, grouping and detail drawer) with a facet sidebar
// beside it. The facets read the list's own filters.

import { useEffect, useState } from "react";
import ObservabilitySignalList from "@/components/(playground)/observability/signal-list";
import { getSignalConfig } from "@/components/(playground)/observability/registry";
import { useIsAgentScoped } from "@/components/(playground)/agents/agent-scope-provider";
import getMessage from "@/constants/messages";
import { useRootStore } from "@/store";
import { getFilterDetails } from "@/selectors/filter";
import { getCurrentProjectEnvironment } from "@/selectors/project";
import TraceFacets, { type TraceFacetData } from "./trace-facets";

// SHIELD: unified explore — one row per request (`traces`, the default) or every span (`spans`).
export default function TraceExplorer({ signal = "traces" }: { signal?: "traces" | "spans" } = {}) {
	const filter = useRootStore(getFilterDetails);
	const environment = useRootStore(getCurrentProjectEnvironment) || undefined;
	const scopedToApp = useIsAgentScoped();
	const [data, setData] = useState<TraceFacetData | null>(null);
	const [loading, setLoading] = useState(true);

	const { offset: _o, limit: _l, sorting: _s, ...rest } = filter as typeof filter & { offset?: unknown; limit?: unknown; sorting?: unknown };
	const body = filter.filterReady === false ? null : JSON.stringify({ ...rest, ...(environment ? { environment } : {}) });

	useEffect(() => {
		if (body === null) return;
		const controller = new AbortController();
		setLoading(true);
		fetch("/api/telemetry/traces/facets", { method: "POST", headers: { "Content-Type": "application/json" }, body, signal: controller.signal })
			.then(async (res) => {
				const json = await res.json().catch(() => ({}));
				if (!res.ok || json?.err) throw new Error(typeof json?.err === "string" ? json.err : getMessage().OBSERVABILITY_NO_SERVER_CONNECTION);
				setData({ facets: json.facets || {}, duration: json.duration ?? null, unsupported: json.unsupported === true });
				setLoading(false);
			})
			.catch(() => {
				if (controller.signal.aborted) return;
				// The list still works without its facets.
				setData({ facets: {}, duration: null });
				setLoading(false);
			});
		return () => controller.abort();
	}, [body]);

	return (
		<div className="flex flex-col gap-3 lg:flex-row lg:items-start">
			<TraceFacets data={data} loading={loading} scopedToApp={scopedToApp} />
			<div className="min-w-0 flex-1">
				<ObservabilitySignalList config={getSignalConfig(signal)} />
			</div>
		</div>
	);
}
