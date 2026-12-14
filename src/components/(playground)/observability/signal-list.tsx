"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import TracesFilter from "@/components/(playground)/filter/traces-filter";
import { getDisplayTimeZone } from "@/utils/date";
import GroupBreadcrumb from "@/components/(playground)/request/group-breadcrumb";
import GroupedTable, {
	buildGroupValueFilter,
} from "@/components/(playground)/request/grouped-table";
import { getPingStatus } from "@/selectors/database-config";
import {
	getFilterDetails,
	getUpdateAttributeKeys,
	getUpdateConfig,
	getUpdateFilter,
} from "@/selectors/filter";
import { getVisibilityColumnsOfPage } from "@/selectors/page";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { toast } from "sonner";
import { ObservabilitySignalConfig } from "./registry";
import SignalSummary from "./signal-summary";
import SignalRecords from "./signal-records";
import GenerationHealthBar from "./generation-health-bar";
import AgentLoopBar from "./agent-loop-bar";
import { TraceDetailView } from "./trace-detail-page";
import { MetricDetailView } from "./metric-detail-page";
import LogSearch, { LogTraceScope } from "./log-search";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { Maximize2, X } from "lucide-react";
import getMessage from "@/constants/messages";
import { prepareObservabilitySignalChange } from "@/helpers/client/observability";
import { ResizeablePanel } from "@/components/ui/resizeable-panel";
import { useIsAgentScoped } from "@/components/(playground)/agents/agent-scope-provider";
import { getCurrentProjectEnvironment } from "@/selectors/project";
import { listCursorKey, listRangeLabel, offersBackgroundQuery, type ListCursor } from "./list-paging";
import { QueryJobsDrawer, useQueryJobs } from "./query-jobs";
// SHIELD: log stream — the Logs list scrolls as one stream (no pages).
import LogStreamList from "@/components/(playground)/logs/log-stream-list";
import LogsEmptyState from "./logs-empty-state";
// SHIELD: shared filter bar and detail side panel.
import FilterBar from "@/components/(playground)/filter-bar/filter-bar";
import { FilterBarProvider, useFilterBar } from "@/components/(playground)/filter-bar/filter-bar-context";
import { filterSignalFor } from "@/lib/platform/filter-query/model";
import DetailSidePanel from "@/components/(playground)/detail-panel/detail-side-panel";
import { logPanelTabs, spanPanelTabs, useSpanRecord } from "@/components/(playground)/detail-panel/record-panels";
import { requestPanelTab } from "@/components/(playground)/explore/request-view";
// SHIELD: query actions (create alert rule, add to dashboard) and span triage.
import QueryActionsHost from "@/components/(playground)/query-actions/query-actions-host";
import SpanTriageButton from "@/components/(playground)/triage/span-triage";
import { useOwnPage } from "@/components/(playground)/workspaces/use-workspace-href";

const DETAIL_SHEET_CONTENT_CLASS =
	"right-2 top-2 bottom-2 flex h-auto w-auto max-w-none flex-col gap-0 border-0 bg-transparent p-0 shadow-none focus-visible:outline-hidden sm:max-w-none";

function ResizableDetailSheet({
	children,
}: {
	children: ReactNode;
}) {
	const [maxWidth, setMaxWidth] = useState(1200);
	const [defaultWidth, setDefaultWidth] = useState(760);

	useEffect(() => {
		const updateBounds = () => {
			const viewportWidth = window.innerWidth;
			const nextMaxWidth = Math.max(420, viewportWidth - 32);
			setMaxWidth(nextMaxWidth);
			setDefaultWidth(Math.min(Math.max(viewportWidth * 0.68, 860), nextMaxWidth));
		};
		updateBounds();
		window.addEventListener("resize", updateBounds);
		return () => window.removeEventListener("resize", updateBounds);
	}, []);

	return (
		<ResizeablePanel
			defaultWidth={defaultWidth}
			minWidth={420}
			maxWidth={maxWidth}
			handlePosition="left"
			className="h-full max-w-[calc(100vw-1rem)] rounded-md bg-white shadow-2xl dark:bg-stone-950"
			handleClassName="opacity-100 border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900"
		>
			<div className="flex h-full min-h-0 flex-col overflow-hidden">
				{children}
			</div>
		</ResizeablePanel>
	);
}

type SignalListProps = {
	config: ObservabilitySignalConfig;
	// runFilters is a per-render filter slice that callers pin onto the
	// list/summary requests (e.g. an agent-scoped sessions tab pins
	// `vendor`, the per-user page pins `user`). We forward them as-is
	// inside the POST body so the route handler picks them up without
	// the global filter store needing to know about coding-agent
	// concepts.
	runFilters?: Record<string, unknown>;
	// `toolbarExtraControls` are rendered immediately to the LEFT of
	// the filter (`SlidersHorizontal`) button. Coding-agent tabs use
	// this to inject a per-user picker into the same toolbar without
	// the inline filter bar above the table.
	toolbarExtraControls?: ReactNode;
};

/** SHIELD: shared filter bar — Logs, Traces/Spans/Exceptions and Metrics lists carry it. */
export default function ObservabilitySignalList(props: SignalListProps) {
	const signal = filterSignalFor(props.config.key);
	if (!signal) return <SignalListBody {...props} />;
	return (
		<FilterBarProvider signal={signal}>
			<SignalListBody {...props} />
		</FilterBarProvider>
	);
}

function SignalListBody({ config, runFilters, toolbarExtraControls }: SignalListProps) {
	const m = getMessage();
	const router = useRouter();
	// SHIELD: workspace isolation — a full-screen page opens only in the list's own workspace; elsewhere the side panel is the detail.
	const ownPage = useOwnPage();
	const pathname = usePathname();
	const searchParams = useSearchParams();
	const filter = useRootStore(getFilterDetails);
	const updateFilter = useRootStore(getUpdateFilter);
	const updateConfig = useRootStore(getUpdateConfig);
	const updateAttributeKeys = useRootStore(getUpdateAttributeKeys);
	const currentProjectEnvironment = useRootStore(getCurrentProjectEnvironment);
	const pingStatus = useRootStore(getPingStatus);
	// `serviceNames` is the agent-detail scope lock, owned exclusively by
	// AgentScopeProvider. When this list renders OUTSIDE that provider (the
	// global Telemetry page), a leftover lock must never scope the query.
	const isAgentScoped = useIsAgentScoped();
	const visibilityColumns = useRootStore((state) =>
		getVisibilityColumnsOfPage(state, config.visibilityPage)
	);
	const [previewSpanId, setPreviewSpanId] = useState<string | null>(null);
	const skipSelectedHydrationRef = useRef(false);
	const selectedParam = searchParams.get("selected");
	const selectedEnvironment = currentProjectEnvironment || undefined;
	const {
		data,
		fireRequest,
		reset,
		cancel: cancelList,
		isFetched,
		isLoading,
		isPending: isListPending,
		startedAt: listStartedAt,
		error: listError,
	} = useFetchWrapper();
	// SHIELD: where each page of a newest-first list starts, learned from the
	// page before it, so next/previous continue from a row instead of OFFSET.
	const cursorsRef = useRef(new Map<string, ListCursor>());
	const {
		data: summaryData,
		fireRequest: fireSummaryRequest,
		reset: resetSummary,
		isLoading: isSummaryLoading,
		error: summaryError,
	} = useFetchWrapper();

	useEffect(() => {
		// SHIELD: shared filter bar — read now, not at render: the URL's clauses
		// were applied by the filter row's own mount effect, which runs first.
		const carriedClauses = getFilterDetails(useRootStore.getState()).selectedConfig?.filterClauses;
		prepareObservabilitySignalChange(
			updateConfig,
			updateFilter,
			updateAttributeKeys,
			isAgentScoped
				? {
						serviceNames: filter.selectedConfig?.serviceNames,
						services: filter.selectedConfig?.services,
						environments: filter.selectedConfig?.environments,
						versionFilter: filter.selectedConfig?.versionFilter,
						// SHIELD: shared filter bar — carried across lists.
						filterClauses: carriedClauses,
					}
				: { filterClauses: carriedClauses }
		);
		// Only re-run when the signal changes. isAgentScoped / current scope
		// are read at that moment so we can preserve the agent lock.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [config.key]);

	const effectiveFilter = useMemo(() => {
		const base =
			filter.groupBy && filter.groupValue
				? {
						...filter,
						selectedConfig: buildGroupValueFilter(
							filter.groupBy,
							filter.groupValue,
							filter.selectedConfig
						),
					}
				: filter;
		// Pin caller-supplied filters under a stable key so route
		// handlers (and the cache key implicitly via JSON body) pick
		// them up. Stripping nullish entries keeps the cache key stable
		// when a caller toggles a filter on/off.
		if (runFilters && Object.keys(runFilters).length > 0) {
			const cleaned = Object.fromEntries(
				Object.entries(runFilters).filter(
					([, value]) => value !== undefined && value !== null && value !== ""
				)
			);
			if (Object.keys(cleaned).length > 0) {
				return { ...base, runFilters: cleaned };
			}
		}
		return base;
	}, [filter, runFilters]);

	const showFlatList =
		!config.supportGrouping || !filter.groupBy || !!filter.groupValue;

	const fetchData = useCallback(() => {
		const requestFilter = selectedEnvironment
			? { ...effectiveFilter, environment: selectedEnvironment }
			: effectiveFilter;
		const offset = Number(effectiveFilter.offset) || 0;
		const limit = Number(effectiveFilter.limit) || 0;
		const pageKey = listCursorKey(config.listUrl, requestFilter);
		const cursor = offset > 0 ? cursorsRef.current.get(`${pageKey}@${offset}`) : undefined;
		fireRequest({
			body: JSON.stringify(cursor ? { ...requestFilter, cursor } : requestFilter),
			requestType: "POST",
			url: config.listUrl,
			successCb: (response: any) => {
				const next = response?.nextCursor;
				if (next && limit > 0) cursorsRef.current.set(`${pageKey}@${offset + limit}`, next);
			},
			failureCb: (err?: string) => {
				// Cancelling is the reader's own choice; the list says so in place.
				if (err === m.QUERY_CANCELLED) return;
				toast.error(err || m.OBSERVABILITY_NO_SERVER_CONNECTION, {
					id: `observability-${config.key}`,
				});
			},
		});
	}, [config.key, config.listUrl, effectiveFilter, fireRequest, m.OBSERVABILITY_NO_SERVER_CONNECTION, m.QUERY_CANCELLED, selectedEnvironment]);

	const fetchSummary = useCallback(() => {
		const requestFilter = selectedEnvironment
			? { ...effectiveFilter, environment: selectedEnvironment }
			: effectiveFilter;
		fireSummaryRequest({
			// SHIELD: the chart's hours in the reader's zone, as the list below it shows times.
			body: JSON.stringify({ ...requestFilter, timezone: getDisplayTimeZone() }),
			requestType: "POST",
			url: config.summaryUrl,
		});
	}, [config.summaryUrl, effectiveFilter, fireSummaryRequest, selectedEnvironment]);

	useEffect(() => {
		reset();
		resetSummary();
		cursorsRef.current.clear();
	}, [reset, resetSummary, selectedEnvironment]);

	useEffect(() => {
		// Defensively strip a leaked agent scope before any request fires. On
		// the global Telemetry surface (`isAgentScoped === false`) a lingering
		// `serviceNames` lock — e.g. left in the shared store by the agent
		// Monitoring tab during a route transition — would otherwise collapse the
		// list to a single service. Clearing it re-runs this effect with an empty
		// scope, so the very first query already covers every service.
		if (
			!isAgentScoped &&
			Array.isArray(filter.selectedConfig?.serviceNames) &&
			filter.selectedConfig.serviceNames.length > 0
		) {
			updateFilter("selectedConfig.serviceNames", []);
			return;
		}
		if (
			effectiveFilter.filterReady &&
			effectiveFilter.timeLimit.start &&
			effectiveFilter.timeLimit.end &&
			// SHIELD: a failed ClickHouse ping still asks: the signal may be
			// bound to an external source, and when it is not the route's error
			// is the list's error state. Waiting for "success" left the hooks,
			// reset to loading on mount, on their skeletons for good.
			pingStatus !== "pending"
		) {
			fetchSummary();
			// SHIELD: log stream — the Logs list reads its own pages.
			if (showFlatList && config.key !== "logs") fetchData();
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [effectiveFilter, pingStatus, showFlatList, isAgentScoped, selectedEnvironment]);

	// SHIELD: log stream — the lines the stream holds, for the detail sheet.
	const [streamRows, setStreamRows] = useState<any[]>([]);
	const rows = useMemo(() => {
		if (config.key === "logs") return streamRows;
		const records = (data as any)?.records || [];
		return config.normalize ? records.map(config.normalize) : records;
	}, [config, data, streamRows]);
	const total = (data as any)?.total || 0;
	// SHIELD: a list error with nothing to show is the list's own error state
	// (SignalRecords), never "No traces found"; the banner covers the chart, and
	// the list only while older rows are still on screen.
	const telemetryError = summaryError || (rows.length > 0 ? listError : null);
	const rangeLabel = listRangeLabel(effectiveFilter.timeLimit);
	const isTraceSignal =
		config.key === "traces" ||
		config.key === "spans" ||
		config.key === "exceptions";
	// SHIELD: background queries — searches too large for the page to wait for.
	const [jobsOpen, setJobsOpen] = useState(false);
	const queryJobs = useQueryJobs(jobsOpen, isTraceSignal);
	const startQueryJob = queryJobs.start;
	const runInBackground = useCallback(() => {
		const requestFilter = selectedEnvironment
			? { ...effectiveFilter, environment: selectedEnvironment }
			: effectiveFilter;
		void startQueryJob({ ...requestFilter, signal: config.key });
	}, [config.key, effectiveFilter, selectedEnvironment, startQueryJob]);
	const listErrorText = listError ? String(listError) : null;
	const backgroundOffer =
		isTraceSignal && (isListPending || offersBackgroundQuery(listErrorText, m)) ? runInBackground : undefined;
	const isMetricSignal = config.key === "metrics";
	const isLogSignal = config.key === "logs";
	const streamFilter = useMemo(
		() => (selectedEnvironment ? { ...effectiveFilter, environment: selectedEnvironment } : effectiveFilter) as Record<string, unknown>,
		[effectiveFilter, selectedEnvironment]
	);
	// Coding-agent sessions render through the same TraceDetailView used
	// for trace/exception signals — Phase 2 of the coding-agents work
	// makes the session-root SpanId stable, so opening that SpanId in
	// the trace detail sheet shows the full session as one trace tree.
	const isSessionSignal = config.key === "sessions";

	const setSelectedInUrl = useCallback(
		(id: string | null, traceId?: string | null) => {
			const params = new URLSearchParams(searchParams.toString());
			if (id) {
				params.set("selected", id);
				if (traceId) {
					params.set("traceId", String(traceId));
				} else if (traceId === null) {
					params.delete("traceId");
				}
			} else {
				params.delete("selected");
				params.delete("traceId");
			}
			const query = params.toString();
			router.replace(`${pathname}${query ? `?${query}` : ""}`, {
				scroll: false,
			});
		},
		[pathname, router, searchParams]
	);

	const closePreview = useCallback(() => {
		skipSelectedHydrationRef.current = true;
		setPreviewSpanId(null);
		setSelectedInUrl(null);
	}, [setSelectedInUrl]);

	useEffect(() => {
		if (!selectedParam) {
			skipSelectedHydrationRef.current = false;
			setPreviewSpanId(null);
			return;
		}
		if (
			(isTraceSignal || isSessionSignal) &&
			!previewSpanId &&
			!skipSelectedHydrationRef.current
		) {
			setPreviewSpanId(selectedParam);
			return;
		}
		if (!isTraceSignal && !isSessionSignal) setPreviewSpanId(null);
	}, [isTraceSignal, isSessionSignal, previewSpanId, selectedParam]);

	useEffect(() => {
		if (!isTraceSignal || isLoading || !isFetched || !selectedParam) return;
		// An open sheet (`previewSpanId`) can point `?selected=` at a child
		// span in the hierarchy tree that is not a list row. Closing on
		// "not in this page" would dismiss the detail view on every tree
		// click. Keep the sheet; only drop a stale URL selection when
		// nothing is open.
		if (previewSpanId) return;
		const visible = rows.some(
			(row: any) => config.getRowId(row) === selectedParam
		);
		if (visible) return;
		skipSelectedHydrationRef.current = true;
		setPreviewSpanId(null);
		setSelectedInUrl(null);
	}, [
		config,
		isFetched,
		isLoading,
		isTraceSignal,
		previewSpanId,
		rows,
		selectedParam,
		setSelectedInUrl,
	]);

	const selectedMetricRow = useMemo(() => {
		if (!isMetricSignal || !selectedParam) return null;
		return (
			rows.find((row: any) => config.getRowId(row) === selectedParam) || null
		);
	}, [config, isMetricSignal, rows, selectedParam]);

	const selectedLogRow = useMemo(() => {
		if (!isLogSignal || !selectedParam) return null;
		return (
			rows.find((row: any) => config.getRowId(row) === selectedParam) || null
		);
	}, [config, isLogSignal, rows, selectedParam]);

	const openDetail = (row: any) => {
		if (isLoading && !isLogSignal) return;
		if (isTraceSignal) {
			skipSelectedHydrationRef.current = false;
			setPreviewSpanId(row.spanId);
			setSelectedInUrl(row.spanId, row.traceId || row.id || null);
			return;
		}
		if (isSessionSignal) {
			// TraceDetailView opens on a SpanId. Prefer the explicit
			// session-root SpanId (post-Phase-2 the CLI derives this
			// deterministically from the session id); fall back to the
			// chronologically-first child span; final fallback is the
			// session id itself, which the trace detail page handles
			// gracefully by surfacing an empty trace state.
			const safe = row && typeof row === "object" ? row : {};
			const targetSpanId =
				safe.session_root_span_id || safe.session_id || safe.trace_id || "";
			if (!targetSpanId) return;
			skipSelectedHydrationRef.current = false;
			setPreviewSpanId(targetSpanId);
			setSelectedInUrl(targetSpanId, safe.trace_id || safe.TraceId || null);
			return;
		}
		if (isMetricSignal) {
			setSelectedInUrl(config.getRowId(row));
			return;
		}
		if (isLogSignal) {
			setSelectedInUrl(config.getRowId(row));
			return;
		}
		const from = `${window.location.pathname}${window.location.search}`;
		const href = config.getDetailHref(row, from, ownPage);
		if (href) router.push(href);
	};

	const previewHref = useMemo(() => {
		const activeSpanId = selectedParam || previewSpanId;
		if (!activeSpanId) return "";
		const from = typeof window !== "undefined" ? `${window.location.pathname}${window.location.search}` : "";
		const row = rows.find((item: any) => item.spanId === activeSpanId);
		const params = new URLSearchParams();
		params.set("from", from);
		if (
			config.key === "traces" ||
			config.key === "spans" ||
			config.key === "exceptions"
		) {
			params.set("signal", config.key);
		}
		const traceId = row?.traceId || row?.id;
		if (traceId) params.set("traceId", String(traceId));
		return ownPage(`${config.key === "exceptions" ? "/telemetry/exceptions" : "/telemetry/traces"}/${activeSpanId}?${params.toString()}`) ?? "";
	}, [config.key, ownPage, previewSpanId, rows, selectedParam]);

	const metricPreviewHref = useMemo(() => {
		if (!selectedMetricRow) return "";
		const from = typeof window !== "undefined" ? `${window.location.pathname}${window.location.search}` : "";
		return config.getDetailHref(selectedMetricRow, from, ownPage) ?? "";
	}, [config, ownPage, selectedMetricRow]);

	const logPreviewHref = useMemo(() => {
		if (!selectedLogRow) return "";
		const from = typeof window !== "undefined" ? `${window.location.pathname}${window.location.search}` : "";
		return config.getDetailHref(selectedLogRow, from, ownPage) ?? "";
	}, [config, ownPage, selectedLogRow]);

	const updateTraceSelection = useCallback(
		(spanId: string) => {
			skipSelectedHydrationRef.current = false;
			setPreviewSpanId(spanId);
			setSelectedInUrl(spanId);
		},
		[setSelectedInUrl]
	);

	const updateActiveTraceSelection = useCallback(
		(spanId: string) => {
			// Drilling into a child span inside an open SESSION must not
			// rewrite the URL. A coding-agent session is one logical unit:
			// `?selected=` stays pinned to the session-root SpanId so (a)
			// the session row keeps its highlight and (b) the list subtree
			// doesn't re-render on every span click — that re-render was the
			// row "flicker". The active inner span is tracked entirely by
			// TraceDetailView's own `selectedSpanId` state, which is all the
			// detail panel + AI analysis tab consume; the URL only needs the
			// session-level entry point. Trace/exception signals keep writing
			// the active span so per-span deep-links there still work.
			if (isSessionSignal) return;
			setSelectedInUrl(spanId);
		},
		[isSessionSignal, setSelectedInUrl]
	);

	const updateTraceNavigationPage = useCallback(
		(offset: number) => {
			updateFilter("offset", offset);
		},
		[updateFilter]
	);

	// SHIELD: detail side panel — log lines, spans and traces open in the
	// shared panel; exceptions and coding sessions keep the trace sheet.
	const filterBar = useFilterBar();
	const usesSidePanel = config.key === "traces" || config.key === "spans";
	const panelSpanId = usesSidePanel ? previewSpanId : null;
	const panelRowIndex = useMemo(() => {
		if (isLogSignal && selectedLogRow) return rows.indexOf(selectedLogRow);
		if (panelSpanId) return rows.findIndex((row: any) => row.spanId === panelSpanId);
		return -1;
	}, [isLogSignal, panelSpanId, rows, selectedLogRow]);
	const panelTraceId = panelRowIndex >= 0 && panelSpanId ? (rows[panelRowIndex] as any)?.traceId || (rows[panelRowIndex] as any)?.id || null : null;
	const spanRecord = useSpanRecord(panelSpanId, panelTraceId);
	// The log stream shows the newest line on top (rows are oldest first), so "up" is the next index.
	const stepRow = (delta: number) => {
		const target = rows[panelRowIndex + (isLogSignal ? -delta : delta)];
		if (target) openDetail(target);
	};
	const hasRow = (delta: number) => panelRowIndex >= 0 && !!rows[panelRowIndex + (isLogSignal ? -delta : delta)];
	const panelTabs = useMemo(() => {
		// SHIELD: unified explore — the Request tab first: the trace's waterfall beside its logs.
		if (isLogSignal && selectedLogRow) return [requestPanelTab("log", selectedLogRow as Record<string, unknown>), ...logPanelTabs(selectedLogRow as Record<string, unknown>, ownPage)];
		if (spanRecord.record) return [requestPanelTab("span", spanRecord.record), ...spanPanelTabs(spanRecord.record)];
		const note = spanRecord.status === "error" ? m.DETAIL_PANEL_TRACE_FAILED : m.DETAIL_PANEL_TRACE_LOADING;
		return [{ id: "body", label: m.DETAIL_PANEL_TAB_BODY, content: <p role={spanRecord.status === "error" ? "alert" : "status"} className="py-3 text-xs text-stone-500">{note}</p> }];
	}, [isLogSignal, m, ownPage, selectedLogRow, spanRecord.record, spanRecord.status]);
	const panelOpen = (isLogSignal && !!selectedLogRow) || !!panelSpanId;
	const panelTitle = isLogSignal && selectedLogRow
		? String(selectedLogRow.Body || "").split("\n", 1)[0].slice(0, 160) || config.label
		: String((spanRecord.record as any)?.SpanName || (panelRowIndex >= 0 ? (rows[panelRowIndex] as any)?.spanName : "") || panelSpanId || "");

	return (
		<>
			<div className="mb-3 flex flex-col gap-2">
				<SignalSummary
					key={`summary-${config.key}`}
					onPickWindow={(w) => updateFilter("timeLimit.type", "CUSTOM", { start: w.start, end: w.end })}
					config={config}
					data={summaryData as any}
					isLoading={isSummaryLoading || pingStatus === "pending"}
					footer={
						config.key === "traces" ? (
							<div className="mt-2 flex min-w-0 flex-wrap items-stretch gap-y-1.5 border-t border-stone-200 pt-2 dark:border-stone-800 [&>*+*]:ml-3 [&>*+*]:border-l [&>*+*]:border-stone-200 [&>*+*]:pl-3 dark:[&>*+*]:border-stone-700">
								<GenerationHealthBar />
								<AgentLoopBar />
							</div>
						) : null
					}
				/>
			</div>
			<TracesFilter
				// SHIELD: log stream — no pager or page sort; the stream is in time order.
				total={showFlatList && !isLogSignal ? total : undefined}
				supportDynamicFilters
				includeOnlySorting={config.includeOnlySorting}
				customSortOptions={config.customSortOptions}
				pageName={config.pageName}
				columns={config.columns}
				configUrl={config.configUrl}
				attributeKeysUrl={config.attributeKeysUrl}
				customAttributeTypes={config.customAttributeTypes}
				filterStorageScope={config.key}
				showGroupBy={!!config.supportGrouping}
				showVisibilityColumns
				extraControls={
					isTraceSignal ? (
						<>
							<QueryJobsDrawer open={jobsOpen} onOpenChange={setJobsOpen} state={queryJobs} />
							{config.key === "traces" || config.key === "spans" ? (
								<SpanTriageButton filter={streamFilter} enabled={!!effectiveFilter.filterReady && !!effectiveFilter.timeLimit.start && !!effectiveFilter.timeLimit.end} />
							) : null}
							{toolbarExtraControls}
						</>
					) : isLogSignal ? (
						// SHIELD: application logs — body search, and the trace a link narrowed to.
						<>
							<LogTraceScope />
							<LogSearch />
							{toolbarExtraControls}
						</>
					) : (
						toolbarExtraControls
					)
				}
				signal={
					config.key === "metrics"
						? "metrics"
						: config.key === "logs"
							? "logs"
							: "traces"
				}
				sharedFilterBar={!!filterBar}
			/>
			{/* SHIELD: shared filter bar. */}
			{filterBar ? <FilterBar /> : null}
			{filterBar && (isLogSignal || usesSidePanel) ? <QueryActionsHost /> : null}

			{config.supportGrouping && filter.groupBy && (
				<GroupBreadcrumb
					groupBy={filter.groupBy}
					groupValue={filter.groupValue}
					rootLabel={`All ${config.label}`}
					updateFilter={updateFilter}
				/>
			)}

			{telemetryError && (
				<div role="alert" className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-200">
					{String(telemetryError)}
				</div>
			)}

			{config.supportGrouping && filter.groupBy && !filter.groupValue ? (
				<GroupedTable
					groupBy={filter.groupBy}
					apiUrl={config.groupedUrl}
				/>
			) : (
				<div className="flex min-h-0 flex-col gap-4">
					{isLogSignal ? (
						<LogStreamList
							listUrl={config.listUrl}
							filter={streamFilter}
							enabled={!!effectiveFilter.filterReady && !!effectiveFilter.timeLimit.start && !!effectiveFilter.timeLimit.end && pingStatus !== "pending"}
							selectedId={selectedParam}
							onOpen={openDetail}
							onRowsChange={setStreamRows}
							emptyText={<LogsEmptyState />}
						/>
					) : (
					<SignalRecords
						key={`records-${config.key}`}
						config={config}
						rows={rows}
						visibilityColumns={visibilityColumns}
						isFetched={isFetched || pingStatus !== "pending"}
						isLoading={isLoading || pingStatus === "pending"}
						isPending={isListPending}
						startedAt={listStartedAt}
						rangeLabel={rangeLabel}
						error={listError ? String(listError) : null}
						onCancel={cancelList}
						onRetry={fetchData}
						onRunInBackground={backgroundOffer}
						onOpen={openDetail}
						// For sessions, the row highlight tracks the OPEN session
						// (its root span id, held in `previewSpanId`), not the
						// live `?selected=` value. Drilling into a child span
						// (chat message, llm.turn, tool.call) rewrites `?selected=`
						// to that child's id, which would otherwise drop the
						// session row's highlight on every click — the flicker the
						// row exhibited. Trace/exception signals keep matching the
						// live selection.
						selectedId={
							isSessionSignal ? previewSpanId || selectedParam : selectedParam
						}
					/>
					)}
				</div>
			)}
			<DetailSidePanel
				open={panelOpen}
				title={panelTitle}
				subtitle={isLogSignal ? String(selectedLogRow?.ServiceName || "") : String((spanRecord.record as any)?.ServiceName || "")}
				tabs={panelTabs}
				fullPageHref={isLogSignal ? logPreviewHref : previewHref}
				onClose={closePreview}
				onPrevious={hasRow(-1) ? () => stepRow(-1) : null}
				onNext={hasRow(1) ? () => stepRow(1) : null}
				position={panelRowIndex >= 0 ? { index: isLogSignal ? rows.length - 1 - panelRowIndex : panelRowIndex, total: rows.length } : null}
				query={filterBar?.query}
				record={isLogSignal ? (selectedLogRow as Record<string, unknown> | undefined) : spanRecord.record || undefined}
			/>
			<Sheet
				modal={false}
				open={(isTraceSignal || isSessionSignal) && !usesSidePanel && !!previewSpanId}
				onOpenChange={(open) => !open && closePreview()}
			>
				<SheetContent
					side="right"
					className={DETAIL_SHEET_CONTENT_CLASS}
					displayOverlay={false}
					displayClose={false}
				>
					<ResizableDetailSheet>
						<div className="min-h-0 flex-1 overflow-hidden">
							{previewSpanId && (
								<TraceDetailView
									spanId={previewSpanId}
									type={config.key === "exceptions" ? "exceptions" : "traces"}
									variant="sheet"
									listUrl={
										config.key === "traces" ||
										config.key === "spans" ||
										config.key === "exceptions"
											? config.listUrl
											: undefined
									}
									onSpanChange={updateTraceSelection}
									onActiveSpanChange={updateActiveTraceSelection}
									onNavigationPageChange={updateTraceNavigationPage}
									navigationRows={rows}
									navigationOffset={filter.offset}
									navigationTotal={total}
									navigationFilter={effectiveFilter}
									extraActions={
										<>
											{previewHref ? (
												<Button variant="outline" size="sm" className="h-7 gap-1.5" onClick={() => router.push(previewHref)}>
													<Maximize2 className="h-3.5 w-3.5" />
													{m.OBSERVABILITY_FULL_SCREEN}
												</Button>
											) : null}
											<Button
												variant="outline"
												size="sm"
												className="h-7 w-7 p-0 border-stone-200 bg-white text-stone-600 hover:bg-stone-100 hover:text-stone-950 dark:border-stone-800 dark:bg-stone-950 dark:text-stone-300 dark:hover:bg-stone-800 dark:hover:text-stone-50"
												onClick={closePreview}
												title={m.OBSERVABILITY_CLOSE}
											>
												<X className="h-4 w-4" />
											</Button>
										</>
									}
								/>
							)}
						</div>
					</ResizableDetailSheet>
				</SheetContent>
			</Sheet>
			<Sheet
				modal={false}
				open={isMetricSignal && !!selectedMetricRow}
				onOpenChange={(open) => !open && closePreview()}
			>
				<SheetContent
					side="right"
					className={DETAIL_SHEET_CONTENT_CLASS}
					displayOverlay={false}
					displayClose={false}
				>
					<ResizableDetailSheet>
						<div className="min-h-0 flex-1 overflow-hidden">
							{selectedMetricRow && (
								<MetricDetailView
									name={selectedMetricRow.metricName}
									metricType={selectedMetricRow.metricType}
									serviceName={selectedMetricRow.serviceName}
									variant="sheet"
									extraActions={
										<div className="flex items-center gap-2">
											<Button
												variant="outline"
												size="sm"
												className="h-7 gap-1.5"
												onClick={() => router.push(metricPreviewHref)}
												disabled={!metricPreviewHref}
											>
												<Maximize2 className="h-3.5 w-3.5" />
												{m.OBSERVABILITY_FULL_SCREEN}
											</Button>
											<Button
												variant="outline"
												size="sm"
												className="h-7 w-7 p-0 border-stone-200 bg-white text-stone-600 hover:bg-stone-100 hover:text-stone-950 dark:border-stone-800 dark:bg-stone-950 dark:text-stone-300 dark:hover:bg-stone-800 dark:hover:text-stone-50"
												onClick={closePreview}
												title={m.OBSERVABILITY_CLOSE}
											>
												<X className="h-4 w-4" />
											</Button>
										</div>
									}
								/>
							)}
						</div>
					</ResizableDetailSheet>
				</SheetContent>
			</Sheet>
		</>
	);
}
