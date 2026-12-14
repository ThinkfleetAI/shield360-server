"use client";

// SHIELD: unified explore — "Both": log lines and spans in one list, newest
// first, under one toolbar (the shared time range, search and filter bar),
// one facet sidebar (the log facets and the span facets, each filtering the
// same store), one histogram and one table. Each row says what it is: a span
// shows its name, duration and status; a log line its level and message.
// Selecting a row opens the side panel on its request: the trace waterfall
// beside every log line of the trace, then the raw record (attributes,
// resource).
//
// Reads go through /api/telemetry/explore (a page of each, merged by time,
// continued by keyset cursors) and /api/telemetry/explore/histogram. The
// facets are the explorers' own routes, sent the same filters.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import getMessage from "@/constants/messages";
import { useRootStore } from "@/store";
import { getFilterDetails, getUpdateAttributeKeys, getUpdateConfig, getUpdateFilter } from "@/selectors/filter";
import { getCurrentProjectEnvironment } from "@/selectors/project";
import { getPingStatus } from "@/selectors/database-config";
import { getDisplayTimeZone } from "@/utils/date";
import { prepareObservabilitySignalChange } from "@/helpers/client/observability";
import { useIsAgentScoped } from "@/components/(playground)/agents/agent-scope-provider";
import TracesFilter from "@/components/(playground)/filter/traces-filter";
import FilterBar from "@/components/(playground)/filter-bar/filter-bar";
import { FilterBarProvider, useFilterBar } from "@/components/(playground)/filter-bar/filter-bar-context";
import LogSearch, { LogTraceScope } from "@/components/(playground)/observability/log-search";
import { getSignalConfig } from "@/components/(playground)/observability/registry";
import { listRangeLabel } from "@/components/(playground)/observability/list-paging";
import LogFacets, { type FacetData } from "@/components/(playground)/logs/log-facets";
import TraceFacets, { type TraceFacetData } from "@/components/(playground)/traces/trace-facets";
import ChartFrame, { type ChartState } from "@/components/charts/chart-frame";
import { useNarrowToBucket } from "@/components/charts/narrow-bucket";
import DetailSidePanel from "@/components/(playground)/detail-panel/detail-side-panel";
import { logPanelTabs, spanPanelTabs, useSpanRecord } from "@/components/(playground)/detail-panel/record-panels";
import { useOwnPage } from "@/components/(playground)/workspaces/use-workspace-href";
import { logSeverityBadgeClass, logSeverityLevel } from "@/lib/platform/logs/severity";
import { ERROR_STATUS_CODES } from "@/lib/platform/traces/explore-filters";
import { EXPLORE_PAGE, type ExploreBucket, type ExploreRow } from "@/lib/platform/explore/merge";
import { requestPanelTab } from "./request-view";

export const EXPLORE_LIST_URL = "/api/telemetry/explore";
export const EXPLORE_HISTOGRAM_URL = "/api/telemetry/explore/histogram";
/** The URL parameter naming the open row: `log:<rowId>` or `span:<spanId>`. */
export const EXPLORE_SELECTED_PARAM = "selected";

const SERIES_COLORS = { logs: "#f59e0b", spans: "#0ea5e9" } as const;

async function postJson<T>(url: string, body: string, signal: AbortSignal): Promise<T> {
	const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body, signal });
	const json = await res.json().catch(() => ({}));
	if (!res.ok || json?.err) throw new Error(typeof json?.err === "string" ? json.err : getMessage().EXPLORE_FAILED);
	return json as T;
}

/** POSTs `body` to a panel route; aborts the previous call when it changes. */
function usePost<T>(url: string, body: string | null, pick: (json: any) => T): { state: ChartState; data: T | null; error: string | null; retry: () => void } {
	const [state, setState] = useState<{ state: ChartState; data: T | null; error: string | null }>({ state: "loading", data: null, error: null });
	const [nonce, setNonce] = useState(0);
	const pickRef = useRef(pick);
	pickRef.current = pick;
	useEffect(() => {
		if (body === null) return;
		const controller = new AbortController();
		setState((s) => ({ ...s, state: s.data ? s.state : "loading", error: null }));
		postJson<any>(url, body, controller.signal)
			.then((json) => setState({ state: "ready", data: pickRef.current(json), error: null }))
			.catch((err: unknown) => {
				if (controller.signal.aborted) return;
				setState({ state: "error", data: null, error: err instanceof Error ? err.message : String(err) });
			});
		return () => controller.abort();
	}, [url, body, nonce]);
	return { ...state, retry: useCallback(() => setNonce((n) => n + 1), []) };
}

type ListState = { status: "idle" | "loading" | "ready" | "error"; rows: ExploreRow[]; next: string | null; error: string | null; partial: ("logs" | "spans")[]; loadingMore: boolean };
const IDLE: ListState = { status: "idle", rows: [], next: null, error: null, partial: [], loadingMore: false };

/** The merged list: the first page when the filters change, older pages on request. */
export function useExploreList(body: string | null, pageSize = EXPLORE_PAGE) {
	const [list, setList] = useState<ListState>(IDLE);
	const [nonce, setNonce] = useState(0);
	const more = useRef<AbortController | null>(null);
	const read = useCallback(
		async (cursor: string | null, signal: AbortSignal) => {
			const page = await postJson<{ rows?: ExploreRow[]; nextCursor?: string | null; errors?: { logs?: string; spans?: string } }>(
				EXPLORE_LIST_URL,
				JSON.stringify({ ...JSON.parse(body || "{}"), source: "both", limit: pageSize, ...(cursor ? { cursor } : {}) }),
				signal
			);
			const partial = (["logs", "spans"] as const).filter((k) => !!page.errors?.[k]);
			return { rows: Array.isArray(page.rows) ? page.rows : [], next: page.nextCursor || null, partial };
		},
		[body, pageSize]
	);
	useEffect(() => {
		more.current?.abort();
		if (body === null) return;
		const controller = new AbortController();
		setList({ ...IDLE, status: "loading" });
		read(null, controller.signal)
			.then((page) => setList({ status: "ready", rows: page.rows, next: page.next, error: null, partial: page.partial, loadingMore: false }))
			.catch((err: unknown) => {
				if (!controller.signal.aborted) setList({ ...IDLE, status: "error", error: err instanceof Error ? err.message : String(err) });
			});
		return () => controller.abort();
	}, [body, read, nonce]);
	const loadOlder = useCallback(() => {
		if (!list.next || list.loadingMore) return;
		const controller = new AbortController();
		more.current = controller;
		const cursor = list.next;
		setList((l) => ({ ...l, loadingMore: true }));
		read(cursor, controller.signal)
			.then((page) =>
				setList((l) => {
					// A row already held (a page boundary inside one instant) is not shown twice.
					const held = new Set(l.rows.map((r) => `${r.kind}:${r.id}`));
					return { ...l, rows: [...l.rows, ...page.rows.filter((r) => !held.has(`${r.kind}:${r.id}`))], next: page.next, partial: page.partial, loadingMore: false };
				})
			)
			.catch((err: unknown) => {
				if (!controller.signal.aborted) setList((l) => ({ ...l, loadingMore: false, error: err instanceof Error ? err.message : String(err) }));
			});
	}, [list.next, list.loadingMore, read]);
	return { list, loadOlder, retry: useCallback(() => setNonce((n) => n + 1), []) };
}

const text = (v: unknown) => (v === null || v === undefined ? "" : String(v));

function displayTime(time: string): string {
	const at = Date.parse(`${time.slice(0, 10)}T${time.slice(11, 23)}Z`);
	if (!Number.isFinite(at)) return time;
	try {
		return new Intl.DateTimeFormat(undefined, { timeZone: getDisplayTimeZone(), month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", fractionalSecondDigits: 3 }).format(at);
	} catch {
		return new Date(at).toISOString();
	}
}

export function isErrorSpan(record: Record<string, unknown>): boolean {
	return ERROR_STATUS_CODES.includes(text(record.StatusCode));
}

function RowDetail({ row }: { row: ExploreRow }) {
	const m = getMessage();
	const r = row.record;
	if (row.kind === "log") {
		const level = logSeverityLevel(r.SeverityText, r.SeverityNumber);
		return (
			<span className="flex min-w-0 items-center gap-2">
				<span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${logSeverityBadgeClass(level)}`}>{text(r.SeverityText) || level}</span>
				<span className="truncate font-mono text-xs text-stone-800 dark:text-stone-200" title={text(r.Body)}>
					{text(r.Body).split("\n", 1)[0]}
				</span>
			</span>
		);
	}
	const error = isErrorSpan(r);
	const ms = Number(r.Duration || 0) / 1e6;
	return (
		<span className="flex min-w-0 items-center gap-2">
			<span
				className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
					error ? "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-200" : "bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200"
				}`}
			>
				{error ? m.EXPLORE_SPAN_STATUS.error : m.EXPLORE_SPAN_STATUS.ok}
			</span>
			<span className="truncate font-mono text-xs text-stone-800 dark:text-stone-200" title={text(r.SpanName)}>
				{text(r.SpanName)}
			</span>
			<span className="shrink-0 text-xs tabular-nums text-stone-500 dark:text-stone-400">{Number.isFinite(ms) ? m.EXPLORE_DURATION(ms) : ""}</span>
		</span>
	);
}

export function ExploreTable({
	rows,
	selectedKey,
	onOpen,
}: {
	rows: ExploreRow[];
	selectedKey: string | null;
	onOpen: (row: ExploreRow) => void;
}) {
	const m = getMessage();
	return (
		<table className="w-full table-fixed text-left text-xs" aria-label={m.EXPLORE_TABLE_LABEL}>
			<thead className="sticky top-0 bg-white text-stone-500 dark:bg-stone-950 dark:text-stone-400">
				<tr>
					<th className="w-36 py-1.5 pr-2 font-medium">{m.OBSERVABILITY_TIME}</th>
					<th className="w-14 py-1.5 pr-2 font-medium">{m.EXPLORE_COL_KIND}</th>
					<th className="hidden w-36 py-1.5 pr-2 font-medium sm:table-cell">{m.EXPLORE_COL_SERVICE}</th>
					<th className="py-1.5 font-medium">{m.EXPLORE_COL_WHAT}</th>
				</tr>
			</thead>
			<tbody>
				{rows.map((row) => {
					const key = `${row.kind}:${row.id}`;
					const selected = key === selectedKey;
					return (
						<tr
							key={key}
							tabIndex={0}
							aria-selected={selected}
							data-kind={row.kind}
							onClick={() => onOpen(row)}
							onKeyDown={(e) => {
								if (e.key === "Enter" || e.key === " ") {
									e.preventDefault();
									onOpen(row);
								}
							}}
							className={`cursor-pointer border-t border-stone-100 hover:bg-stone-50 focus:outline-hidden focus-visible:bg-stone-100 dark:border-stone-800 dark:hover:bg-stone-900 dark:focus-visible:bg-stone-800 ${
								selected ? "bg-sky-50 dark:bg-sky-950/40" : ""
							}`}
						>
							<td className="truncate py-1.5 pr-2 font-mono text-stone-600 dark:text-stone-300">{displayTime(row.time)}</td>
							<td className="py-1.5 pr-2">
								<span
									className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
										row.kind === "log"
											? "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
											: "border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-200"
									}`}
								>
									{m.EXPLORE_KIND_NAMES[row.kind]}
								</span>
							</td>
							<td className="hidden truncate py-1.5 pr-2 text-stone-600 dark:text-stone-300 sm:table-cell" title={text(row.record.ServiceName)}>
								{text(row.record.ServiceName)}
							</td>
							<td className="min-w-0 py-1.5">
								<RowDetail row={row} />
							</td>
						</tr>
					);
				})}
			</tbody>
		</table>
	);
}

function ExploreHistogram({ buckets, state, error, onRetry, period, scope }: { buckets: ExploreBucket[]; state: ChartState; error: string | null; onRetry: () => void; period: string; scope: string }) {
	const m = getMessage();
	const narrowToBucket = useNarrowToBucket();
	const data = buckets.map((b) => ({ label: b.label, logs: b.logs, spans: b.spans }));
	const effective: ChartState = state === "ready" && !data.some((b) => b.logs || b.spans) ? "empty" : state;
	return (
		<ChartFrame
			title={m.EXPLORE_VOLUME_TITLE}
			measure={m.EXPLORE_VOLUME_MEASURE}
			period={period}
			scope={scope}
			state={effective}
			error={error}
			onRetry={onRetry}
			empty={m.EXPLORE_EMPTY}
			table={
				<div className="max-h-48 overflow-auto">
					<table className="w-full text-xs">
						<thead>
							<tr className="text-left text-stone-500 dark:text-stone-400">
								<th className="py-1 pr-2 font-medium">{m.OBSERVABILITY_TIME}</th>
								<th className="py-1 pr-2 text-right font-medium">{m.EXPLORE_VOLUME_SERIES.logs}</th>
								<th className="py-1 pr-2 text-right font-medium">{m.EXPLORE_VOLUME_SERIES.spans}</th>
							</tr>
						</thead>
						<tbody>
							{data.map((b) => (
								<tr key={b.label} className="border-t border-stone-100 dark:border-stone-800">
									<td className="py-1 pr-2 font-mono">{b.label}</td>
									<td className="py-1 pr-2 text-right tabular-nums">{b.logs}</td>
									<td className="py-1 pr-2 text-right tabular-nums">{b.spans}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			}
		>
			<div className="h-28 w-full">
				<ResponsiveContainer width="100%" height="100%">
					<BarChart data={data} margin={{ top: 4, right: 4, bottom: 0, left: -16 }} barCategoryGap={1} className="cursor-pointer" onClick={narrowToBucket(data.map((b) => String(b.label)))}>
						<CartesianGrid vertical={false} strokeDasharray="3 3" className="stroke-stone-200 dark:stroke-stone-800" />
						<XAxis dataKey="label" tick={{ fontSize: 10 }} tickLine={false} axisLine={false} minTickGap={24} />
						<YAxis tick={{ fontSize: 10 }} tickLine={false} axisLine={false} allowDecimals={false} width={40} />
						<Tooltip cursor={{ fillOpacity: 0.08 }} contentStyle={{ fontSize: 12 }} />
						<Bar dataKey="spans" name={m.EXPLORE_VOLUME_SERIES.spans} stackId="kinds" fill={SERIES_COLORS.spans} isAnimationActive={false} />
						<Bar dataKey="logs" name={m.EXPLORE_VOLUME_SERIES.logs} stackId="kinds" fill={SERIES_COLORS.logs} isAnimationActive={false} />
					</BarChart>
				</ResponsiveContainer>
			</div>
		</ChartFrame>
	);
}

/** Parse `log:<id>` / `span:<id>`. */
export function parseSelected(value: string | null): { kind: "log" | "span"; id: string } | null {
	if (!value) return null;
	const at = value.indexOf(":");
	const kind = value.slice(0, at);
	const id = value.slice(at + 1);
	return at > 0 && id && (kind === "log" || kind === "span") ? { kind, id } : null;
}

function ExploreBothBody() {
	const m = getMessage();
	const router = useRouter();
	const pathname = usePathname();
	const searchParams = useSearchParams();
	const ownPage = useOwnPage();
	const filterBar = useFilterBar();
	const filter = useRootStore(getFilterDetails);
	const updateFilter = useRootStore(getUpdateFilter);
	const updateConfig = useRootStore(getUpdateConfig);
	const updateAttributeKeys = useRootStore(getUpdateAttributeKeys);
	const environment = useRootStore(getCurrentProjectEnvironment) || undefined;
	const pingStatus = useRootStore(getPingStatus);
	const scopedToApp = useIsAgentScoped();
	const logsConfig = getSignalConfig("logs");

	// As each explorer does when it opens: a fresh filter, the bar's clauses (and an app's scope) carried.
	useEffect(() => {
		const current = getFilterDetails(useRootStore.getState()).selectedConfig;
		prepareObservabilitySignalChange(
			updateConfig,
			updateFilter,
			updateAttributeKeys,
			scopedToApp
				? { serviceNames: current?.serviceNames, services: current?.services, environments: current?.environments, versionFilter: current?.versionFilter, filterClauses: current?.filterClauses }
				: { filterClauses: current?.filterClauses }
		);
		// Errors matter most here: spans of both statuses, as the span facet shows them.
		updateFilter("selectedConfig", { statuses: ["ok", "error"] });
		// Once, when "Both" opens.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	// A leftover app lock never scopes the list outside an app's page.
	useEffect(() => {
		if (!scopedToApp && Array.isArray(filter.selectedConfig?.serviceNames) && filter.selectedConfig.serviceNames.length) updateFilter("selectedConfig.serviceNames", []);
	}, [filter.selectedConfig?.serviceNames, scopedToApp, updateFilter]);

	const { offset: _o, limit: _l, sorting: _s, groupBy: _g, groupValue: _gv, ...rest } = filter as typeof filter & Record<string, unknown>;
	const ready = filter.filterReady !== false && !!filter.timeLimit.start && !!filter.timeLimit.end && pingStatus !== "pending";
	const restKey = JSON.stringify(rest);
	const body = useMemo(() => {
		if (!ready) return null;
		const parsed = JSON.parse(restKey);
		return JSON.stringify({ timeLimit: parsed.timeLimit, selectedConfig: parsed.selectedConfig || {}, ...(environment ? { environment } : {}), timezone: getDisplayTimeZone() });
	}, [ready, restKey, environment]);

	const histogram = usePost<{ buckets: ExploreBucket[] }>(EXPLORE_HISTOGRAM_URL, body ? JSON.stringify({ ...JSON.parse(body), source: "both" }) : null, (json) => ({ buckets: Array.isArray(json.buckets) ? json.buckets : [] }));
	const logFacets = usePost<FacetData>("/api/telemetry/logs/facets", body, (json) => ({ facets: json.facets || {}, fields: json.fields || {}, unsupported: json.unsupported === true }));
	const traceFacets = usePost<TraceFacetData>("/api/telemetry/traces/facets", body, (json) => ({ facets: json.facets || {}, duration: json.duration ?? null, unsupported: json.unsupported === true }));
	const { list, loadOlder, retry } = useExploreList(body);

	const selected = parseSelected(searchParams.get(EXPLORE_SELECTED_PARAM));
	const selectedKey = selected ? `${selected.kind}:${selected.id}` : null;
	const index = selected ? list.rows.findIndex((r) => r.kind === selected.kind && r.id === selected.id) : -1;
	const row = index >= 0 ? list.rows[index] : null;
	const setSelected = useCallback(
		(next: ExploreRow | null) => {
			const params = new URLSearchParams(searchParams.toString());
			if (next) params.set(EXPLORE_SELECTED_PARAM, `${next.kind}:${next.id}`);
			else params.delete(EXPLORE_SELECTED_PARAM);
			params.delete("traceId");
			const query = params.toString();
			router.replace(`${pathname}${query ? `?${query}` : ""}`, { scroll: false });
		},
		[pathname, router, searchParams]
	);
	const spanRecord = useSpanRecord(row?.kind === "span" ? row.id : null, row?.kind === "span" ? text(row.record.TraceId) || null : null);
	const tabs = useMemo(() => {
		if (!row) return [];
		if (row.kind === "log") return [requestPanelTab("log", row.record), ...logPanelTabs(row.record, ownPage)];
		const record = spanRecord.record || row.record;
		return [requestPanelTab("span", record), ...spanPanelTabs(record)];
	}, [ownPage, row, spanRecord.record]);
	const title = row ? (row.kind === "log" ? text(row.record.Body).split("\n", 1)[0].slice(0, 160) : text(row.record.SpanName)) : "";

	const period = listRangeLabel(filter.timeLimit);
	const scope = scopedToApp ? m.LOG_EXPLORER_SCOPE_APP : m.LOG_EXPLORER_SCOPE_ALL;

	return (
		<>
			<TracesFilter
				supportDynamicFilters
				showGroupBy={false}
				showVisibilityColumns={false}
				pageName={logsConfig.pageName}
				columns={logsConfig.columns}
				configUrl={logsConfig.configUrl}
				attributeKeysUrl={logsConfig.attributeKeysUrl}
				customAttributeTypes={logsConfig.customAttributeTypes}
				filterStorageScope="explore-both"
				signal="logs"
				sharedFilterBar={!!filterBar}
				extraControls={
					<>
						<LogTraceScope />
						<span title={m.EXPLORE_SEARCH_HINT}>
							<LogSearch />
						</span>
					</>
				}
			/>
			{filterBar ? <FilterBar /> : null}
			<div className="flex flex-col gap-3 lg:flex-row lg:items-start">
				<div className="flex w-full shrink-0 flex-col gap-3 lg:w-60">
					<section aria-label={m.EXPLORE_FACETS_LOGS}>
						<h2 className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-300">{m.EXPLORE_FACETS_LOGS}</h2>
						<LogFacets data={logFacets.data} loading={logFacets.state === "loading"} scopedToApp={scopedToApp} />
					</section>
					<section aria-label={m.EXPLORE_FACETS_SPANS}>
						<h2 className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-sky-700 dark:text-sky-300">{m.EXPLORE_FACETS_SPANS}</h2>
						<TraceFacets data={traceFacets.data} loading={traceFacets.state === "loading"} scopedToApp={scopedToApp} />
					</section>
				</div>
				<div className="flex min-w-0 flex-1 flex-col gap-3">
					<ExploreHistogram buckets={histogram.data?.buckets || []} state={histogram.state} error={histogram.error} onRetry={histogram.retry} period={period} scope={scope} />
					{list.partial.map((source) => (
						<p key={source} role="status" className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
							{m.EXPLORE_PARTIAL[source]}
						</p>
					))}
					{list.status === "error" ? (
						<div role="alert" className="flex items-center justify-between gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-200">
							<span>{list.error || m.EXPLORE_FAILED}</span>
							<button type="button" onClick={retry} className="text-xs font-medium underline">
								{m.EXPLORE_RETRY}
							</button>
						</div>
					) : list.status === "loading" || list.status === "idle" ? (
						<p role="status" className="py-6 text-center text-sm text-stone-500 dark:text-stone-400">
							{m.EXPLORE_LOADING}
						</p>
					) : !list.rows.length ? (
						<p className="rounded-md border border-dashed border-stone-300 py-6 text-center text-sm text-stone-500 dark:border-stone-700 dark:text-stone-400">{m.EXPLORE_EMPTY}</p>
					) : (
						<div className="rounded-md border border-stone-200 dark:border-stone-800">
							<div className="max-h-[65vh] overflow-auto px-2">
								<ExploreTable rows={list.rows} selectedKey={selectedKey} onOpen={setSelected} />
							</div>
							<div className="flex items-center justify-center border-t border-stone-200 py-2 dark:border-stone-800">
								{list.next ? (
									<button
										type="button"
										onClick={loadOlder}
										disabled={list.loadingMore}
										className="rounded-md border border-stone-200 px-3 py-1 text-xs font-medium text-stone-700 hover:bg-stone-100 disabled:opacity-50 dark:border-stone-700 dark:text-stone-200 dark:hover:bg-stone-800"
									>
										{list.loadingMore ? m.EXPLORE_LOADING : m.EXPLORE_LOAD_OLDER}
									</button>
								) : (
									<span className="text-xs text-stone-500 dark:text-stone-400">{m.EXPLORE_END}</span>
								)}
							</div>
						</div>
					)}
				</div>
			</div>
			<DetailSidePanel
				open={!!row}
				title={title}
				subtitle={row ? text(row.record.ServiceName) : ""}
				tabs={tabs}
				onClose={() => setSelected(null)}
				onPrevious={index > 0 ? () => setSelected(list.rows[index - 1]) : null}
				onNext={index >= 0 && index < list.rows.length - 1 ? () => setSelected(list.rows[index + 1]) : null}
				position={index >= 0 ? { index, total: list.rows.length } : null}
				query={filterBar?.query}
				record={row?.record}
			/>
		</>
	);
}

export default function ExploreBoth() {
	return (
		<FilterBarProvider signal="logs">
			<ExploreBothBody />
		</FilterBarProvider>
	);
}
