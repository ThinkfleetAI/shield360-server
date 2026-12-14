"use client";

// SHIELD: log explorer — the Logs tab of an app's page (and anywhere a log
// list is wanted): a facet sidebar on the left; on the right the volume by
// level, then the list or the patterns. Search, time range, the rows and the
// detail drawer are the logs signal list's own (ObservabilitySignalList), so
// links, paging and the detail view behave as everywhere else. Every panel
// sends the list's filters, so counts, chart and rows agree.
//
// SHIELD: log triage — patterns moved into the stream's own view toggle
// (Raw, Table, Groups, Patterns, Triage; log-modes.tsx), under the same
// filter and range.
//
// Live tail keeps the window at the last 15 minutes and refreshes the list
// every few seconds; the facets and chart, which scan more, refresh every 30
// seconds meanwhile. Turning it off puts the chosen range back.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Radio } from "lucide-react";
import getMessage from "@/constants/messages";
import ObservabilitySignalList from "@/components/(playground)/observability/signal-list";
import { getSignalConfig } from "@/components/(playground)/observability/registry";
import { listRangeLabel } from "@/components/(playground)/observability/list-paging";
import { useIsAgentScoped } from "@/components/(playground)/agents/agent-scope-provider";
import { useRootStore } from "@/store";
import { getFilterDetails, getUpdateFilter } from "@/selectors/filter";
import { getCurrentProjectEnvironment } from "@/selectors/project";
import { getDisplayTimeZone } from "@/utils/date";
import type { ChartState } from "@/components/charts/chart-frame";
import LogFacets, { type FacetData } from "./log-facets";
import LogVolumeChart, { type LevelBucket } from "./log-volume-chart";
import SavedViews from "./saved-views";
// SHIELD: log-based metrics.
import LogMetrics from "./log-metrics";
import ExplainLogs from "./explain-logs";

export const LIVE_TAIL_WINDOW_MS = 15 * 60 * 1000;
export const LIVE_TAIL_EVERY_MS = 3000;
export const LIVE_PANELS_EVERY_MS = 30_000;

type Panel<T> = { state: ChartState; data: T | null; error: string | null };

/** POSTs the list's filters to a panel route; aborts the previous call when they change. */
function usePanel<T>(url: string, body: string | null, pick: (json: any) => T): [Panel<T>, () => void] {
	const [panel, setPanel] = useState<Panel<T>>({ state: "loading", data: null, error: null });
	const [nonce, setNonce] = useState(0);
	const pickRef = useRef(pick);
	pickRef.current = pick;
	useEffect(() => {
		if (body === null) return;
		const controller = new AbortController();
		setPanel((p) => ({ ...p, state: p.data ? p.state : "loading", error: null }));
		fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body, signal: controller.signal })
			.then(async (res) => {
				const json = await res.json().catch(() => ({}));
				if (!res.ok || json?.err) throw new Error(typeof json?.err === "string" ? json.err : getMessage().OBSERVABILITY_NO_SERVER_CONNECTION);
				setPanel({ state: "ready", data: pickRef.current(json), error: null });
			})
			.catch((err: unknown) => {
				if (controller.signal.aborted) return;
				setPanel({ state: "error", data: null, error: err instanceof Error ? err.message : String(err) });
			});
		return () => controller.abort();
	}, [url, body, nonce]);
	return [panel, useCallback(() => setNonce((n) => n + 1), [])];
}

export default function LogExplorer() {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const updateFilter = useRootStore(getUpdateFilter);
	const environment = useRootStore(getCurrentProjectEnvironment) || undefined;
	const scopedToApp = useIsAgentScoped();
	const [live, setLive] = useState(false);
	const [panelTick, setPanelTick] = useState(0);
	const savedRange = useRef<typeof filter.timeLimit | null>(null);

	// Live tail: a sliding 15-minute window, moved every few seconds.
	useEffect(() => {
		if (!live) return;
		const slide = () => {
			const end = new Date();
			updateFilter("timeLimit", { type: "CUSTOM", start: new Date(end.getTime() - LIVE_TAIL_WINDOW_MS), end });
		};
		slide();
		const list = setInterval(slide, LIVE_TAIL_EVERY_MS);
		const panels = setInterval(() => setPanelTick((t) => t + 1), LIVE_PANELS_EVERY_MS);
		return () => {
			clearInterval(list);
			clearInterval(panels);
		};
	}, [live, updateFilter]);

	const toggleLive = () => {
		if (!live) {
			savedRange.current = filter.timeLimit;
			setLive(true);
			return;
		}
		setLive(false);
		const saved = savedRange.current;
		savedRange.current = null;
		if (saved?.type && saved.type !== "CUSTOM") updateFilter("timeLimit.type", saved.type);
		else if (saved) updateFilter("timeLimit", saved);
	};

	// The panels' body: the list's filters, minus paging and sorting. While
	// live, the window is set per panel tick instead, so the chart and facets
	// do not rescan on every slide of the list.
	const { offset: _offset, limit: _limit, sorting: _sorting, timeLimit, ...rest } = filter as typeof filter & { offset?: unknown; limit?: unknown; sorting?: unknown };
	const filtersKey = JSON.stringify(rest);
	const rangeKey = live ? `live:${panelTick}` : JSON.stringify(timeLimit);
	const liveBody = useMemo(() => {
		if (filter.filterReady === false) return null;
		const end = new Date();
		const window = live ? { type: "CUSTOM", start: new Date(end.getTime() - LIVE_TAIL_WINDOW_MS), end } : timeLimit;
		return JSON.stringify({ ...JSON.parse(filtersKey), timeLimit: window, ...(environment ? { environment } : {}), timezone: getDisplayTimeZone() });
		// The keys stand for the filters and the window.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [filtersKey, rangeKey, environment]);

	const [facets, retryFacets] = usePanel<FacetData>("/api/telemetry/logs/facets", liveBody, (json) => ({
		facets: json.facets || {},
		fields: json.fields || {},
		unsupported: json.unsupported === true,
	}));
	const [levels, retryLevels] = usePanel<LevelBucket[]>("/api/telemetry/logs/levels", liveBody, (json) => (Array.isArray(json.rows) ? json.rows : []));

	const period = live ? m.LOG_EXPLORER_LIVE_ON : listRangeLabel(filter.timeLimit);
	const scope = scopedToApp ? m.LOG_EXPLORER_SCOPE_APP : m.LOG_EXPLORER_SCOPE_ALL;

	const controls = (
		<div className="flex items-center gap-2">
			<ExplainLogs body={liveBody} />
			<SavedViews />
			<LogMetrics />
			<button
				type="button"
				aria-pressed={live}
				onClick={toggleLive}
				title={live ? m.LOG_EXPLORER_LIVE_ON : m.LOG_EXPLORER_LIVE}
				className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium ${
					live
						? "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200"
						: "border-stone-200 text-stone-600 hover:bg-stone-100 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
				}`}
			>
				{live ? <span aria-hidden className="h-2 w-2 rounded-full bg-emerald-500 motion-safe:animate-pulse" /> : <Radio className="h-3.5 w-3.5" aria-hidden />}
				{m.LOG_EXPLORER_LIVE}
			</button>
		</div>
	);

	return (
		<div className="flex flex-col gap-3 lg:flex-row lg:items-start">
			<LogFacets data={facets.data} loading={facets.state === "loading"} scopedToApp={scopedToApp} />
			<div className="flex min-w-0 flex-1 flex-col gap-3">
				<LogVolumeChart
					rows={levels.data || []}
					state={levels.state}
					error={levels.error}
					onRetry={() => {
						retryLevels();
						retryFacets();
					}}
					period={period}
					scope={scope}
				/>
				<ObservabilitySignalList config={getSignalConfig("logs")} toolbarExtraControls={controls} />
			</div>
			<span className="sr-only" aria-live="polite">
				{live ? m.LOG_EXPLORER_LIVE_ON : ""}
			</span>
		</div>
	);
}
