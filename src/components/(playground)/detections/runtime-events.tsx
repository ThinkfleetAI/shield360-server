"use client";

/**
 * SHIELD: runtime events — a tab of Security → Detections: what the web
 * application firewall in Shield360 Edge (OWASP Coraza with the Core Rule
 * Set) and Tetragon (eBPF runtime security) caught. Counts over time by
 * decision or action, filters, and a side panel per event with the rule,
 * action, host or pod and process, and the way to the request's trace or the
 * workload's logs. Presentation only: the route decides who may read them.
 */

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { RefreshCw } from "lucide-react";
import ChartFrame, { type ChartState } from "@/components/charts/chart-frame";
import { Empty, Loading, MUTED, when } from "@/components/(playground)/command/command-parts";
import { Button } from "@/components/ui/button";
import { CompactFilters, FILTER_SELECT_CLASSES, FilterChip, MoreFilters, MoreFiltersField } from "@/components/common/compact-filters";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import getMessage from "@/constants/messages";
import { WAF_RASP_TABS, WAF_RULES_PATH, wafRaspTabLink } from "@/lib/security/waf-rasp-links";
import { appTracesHref } from "@/lib/platform/spend/app-cost-shared";
import {
	EDGE_CATEGORIES,
	RUNTIME_EVENT_SOURCES,
	TETRAGON_ENFORCING_ACTIONS,
	WAF_DECISIONS,
	isRuntimeEventSource,
	runtimeTraceHref,
	tetragonLogsHref,
	type RuntimeEventSource,
	type RuntimeEventsAnswer,
	type TetragonEventRow,
	type WafEventRow,
} from "@/lib/security/runtime-events/shared";
import { cn } from "@/lib/utils";
import { isoOfClickHouse, isSecurityEventId, securityEventHref } from "@/lib/security/event-replay/shared";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
import { DETECTION_WINDOWS, type DetectionWindow } from "./use-detections";
import EdgeTraffic from "./edge-traffic";
import EdgeInstances from "./edge-instances";
import EdgeLive from "./edge-live";
import { EdgeInsightsGrid, EdgeKpis, EdgePanel, EdgeTable, ExportButton, useRuleCatalog, type EdgeFilter } from "./edge-report";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";
// SHIELD: faceted list sidebar — counts beside the Edge events list.
import EdgeFacets from "./edge-facets";

const SEGMENT = "px-3 py-1 text-xs font-medium transition-colors first:rounded-l last:rounded-r focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-stone-950 dark:focus-visible:ring-stone-300";
const SEGMENT_ON = "bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900";
const SEGMENT_OFF = "text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800";
const BADGE = "inline-flex whitespace-nowrap rounded-sm border px-1.5 py-0.5 text-[11px] font-medium";
const TONE = {
	rose: "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300",
	amber: "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-300",
	emerald: "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300",
	stone: "border-stone-200 bg-stone-50 text-stone-600 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300",
};
const KEY_COLORS = ["#f43f5e", "#f59e0b", "#38bdf8", "#a78bfa", "#34d399", "#a8a29e"];
const WAF_COLORS: Record<string, string> = { monitored: "#f43f5e", blocked: "#10b981", failed: "#f59e0b" };

// SHIELD: security drill-down — srule: one rules-engine rule's events (the route builds its condition).
// SHIELD: security drill-down — kind: one client kind (human, verified_agent, …); country: one ISO country code.
// SHIELD: network events — name: a DNS or server name; inside: one inside address.
const WAF_FILTERS = ["category", "decision", "attack", "route", "app", "host", "client", "rule", "path", "instance", "srule", "kind", "country", "name", "inside"] as const;
// SHIELD: Shield360 Edge's views.
const EDGE_VIEWS = ["events", "traffic", "instances", "live"] as const;
type EdgeView = (typeof EDGE_VIEWS)[number];
const TETRAGON_FILTERS = ["policy", "action", "namespace", "pod", "binary", "node"] as const;
type FilterKey = (typeof WAF_FILTERS)[number] | (typeof TETRAGON_FILTERS)[number];
type Filters = Partial<Record<FilterKey, string>>;

type Load = { state: "idle" | "loading" | "ok" | "denied" | "locked" | "error"; data: RuntimeEventsAnswer | null; error?: string };

function wafTone(decision: string): string {
	return decision === "monitored" ? TONE.rose : decision === "blocked" ? TONE.emerald : TONE.amber;
}

function actionTone(action: string): string {
	return TETRAGON_ENFORCING_ACTIONS.has(action) ? TONE.emerald : TONE.amber;
}

/** Buckets pivoted for a stacked bar: one row per time, one key per decision or action. */
export function pivotSeries(series: { at: string; key: string; count: number }[]): { keys: string[]; rows: Record<string, string | number>[] } {
	const keys: string[] = [];
	const byAt = new Map<string, Record<string, string | number>>();
	for (const b of series) {
		if (!keys.includes(b.key)) keys.push(b.key);
		const row = byAt.get(b.at) ?? { at: b.at };
		row[b.key] = (Number(row[b.key]) || 0) + b.count;
		byAt.set(b.at, row);
	}
	return { keys, rows: Array.from(byAt.values()).sort((a, b) => String(a.at).localeCompare(String(b.at))) };
}

/** SHIELD: security drill-down — an exact time range (?from=&to=), at most 30 days; null when absent or malformed. */
export type ExactRange = { from: string; to: string };
const MAX_RANGE_MS = 30 * 86_400_000;
export function parseRange(params: URLSearchParams | null): ExactRange | null {
	const from = params?.get("from");
	const to = params?.get("to");
	if (!from || !to) return null;
	const a = Date.parse(from);
	const b = Date.parse(to);
	if (!Number.isFinite(a) || !Number.isFinite(b) || a >= b || b - a > MAX_RANGE_MS) return null;
	return { from: new Date(a).toISOString(), to: new Date(b).toISOString() };
}

/** A series bucket's time ("2026-11-20 10:05:00" in UTC, as ClickHouse prints it) as a Date. */
const bucketTime = (at: string) => new Date(at.includes("T") ? at : `${at.replace(" ", "T")}Z`);

/** The exact range a clicked bar covers: from its start to the next bucket's (or one bucket width on). Pure. */
export function bucketRange(rows: Record<string, string | number>[], at: string): ExactRange | null {
	const i = rows.findIndex((r) => String(r.at) === at);
	if (i < 0) return null;
	const start = bucketTime(at);
	const next = rows[i + 1] ? bucketTime(String(rows[i + 1].at)) : null;
	const prev = rows[i - 1] ? bucketTime(String(rows[i - 1].at)) : null;
	const width = next ? next.getTime() - start.getTime() : prev ? start.getTime() - prev.getTime() : 60_000;
	if (!Number.isFinite(start.getTime()) || width <= 0) return null;
	return { from: start.toISOString(), to: new Date(start.getTime() + width).toISOString() };
}

function useRuntimeEvents(source: RuntimeEventSource, period: DetectionWindow, filters: Filters, projectId: string | null, enabled = true, range: ExactRange | null = null) {
	const [load, setLoad] = useState<Load>({ state: "idle", data: null });
	const seq = useRef(0);
	const key = JSON.stringify(filters);
	const run = useCallback(async () => {
		if (!projectId || !enabled) return;
		const mine = ++seq.current;
		const end = new Date();
		const params = new URLSearchParams({ source, start: range ? range.from : new Date(end.getTime() - DETECTION_WINDOWS[period]).toISOString(), end: range ? range.to : end.toISOString(), limit: "200" });
		if (source === "waf") params.set("insights", "1");
		for (const [k, v] of Object.entries(JSON.parse(key) as Filters)) if (v) params.set(k, v);
		setLoad((prev) => ({ state: "loading", data: prev.data?.source === source ? prev.data : null }));
		let next: Load;
		try {
			const response = await fetch(`/api/app-security/runtime-events?${params.toString()}`, { headers: getRequestHeaders(), cache: "no-store" });
			let json: { data?: RuntimeEventsAnswer; err?: string } = {};
			try {
				json = (await response.json()) as typeof json;
			} catch {
				json = {};
			}
			if (response.status === 401 || response.status === 403) next = { state: "denied", data: null, error: json.err };
			else if (response.status === 402) next = { state: "locked", data: null, error: json.err };
			else if (!response.ok || !json.data) next = { state: "error", data: null, error: json.err };
			else next = { state: "ok", data: json.data };
		} catch {
			next = { state: "error", data: null };
		}
		if (mine === seq.current) setLoad(next);
	}, [source, period, key, projectId, enabled, range]);
	useEffect(() => {
		void run();
	}, [run]);
	return { ...load, reload: run };
}

function Facts({ facts }: { facts: [string, string][] }) {
	return (
		<dl className="border-t border-stone-200 pt-3 dark:border-stone-800">
			{facts.map(([label, value]) => (
				<div key={label} className="flex items-baseline justify-between gap-3 py-1 text-sm">
					<dt className="text-stone-500 dark:text-stone-400">{label}</dt>
					<dd className="break-all text-right font-medium text-stone-900 dark:text-stone-100">{value || "—"}</dd>
				</div>
			))}
		</dl>
	);
}

function TetragonPanel({ row }: { row: TetragonEventRow }) {
	// SHIELD: workspace isolation — links to another workspace's pages go through the gate.
	const inWorkspace = useWorkspaceHref();
	const m = getMessage();
	return (
		<div className="flex flex-col gap-4">
			<SheetHeader>
				<SheetTitle className="flex flex-wrap items-center gap-2">
					{row.policy || row.hook || row.event}
					<span className={`${BADGE} ${actionTone(row.action)}`}>{m.RUNTIME_TETRAGON_ACTION_LABELS[row.action] ?? row.action}</span>
				</SheetTitle>
				<SheetDescription>{m.RUNTIME_TETRAGON_ADVICE}</SheetDescription>
			</SheetHeader>
			<Facts
				facts={[
					[m.DETECTIONS_FACT_WHEN, row.time ? when(row.time) : "—"],
					[m.RUNTIME_FACT_EVENT, m.RUNTIME_TETRAGON_EVENT_LABELS[row.event] ?? row.event],
					[m.RUNTIME_FACT_HOOK, row.hook],
					[m.RUNTIME_FACT_FILE, row.filePath],
					[m.RUNTIME_FACT_PROCESS, row.binary],
					[m.RUNTIME_FACT_PARENT, row.parentBinary],
					[m.RUNTIME_FACT_PID_UID, [row.pid, row.uid].filter(Boolean).join(" / ")],
					[m.RUNTIME_FACT_POD, [row.namespace, row.pod].filter(Boolean).join("/")],
					[m.RUNTIME_FACT_CONTAINER, row.container],
					[m.RUNTIME_FACT_IMAGE, row.image],
					[m.RUNTIME_FACT_WORKLOAD, row.workload],
					[m.RUNTIME_FACT_NODE, row.node],
				]}
			/>
			<p className={MUTED}>{m.RUNTIME_TETRAGON_NO_ARGS}</p>
			<div className="flex flex-wrap gap-2">
				<Button size="sm" asChild>
					<Link href={inWorkspace(tetragonLogsHref(row)) ?? ""}>{m.RUNTIME_OPEN_LOGS}</Link>
				</Button>
			</div>
		</div>
	);
}

function SeriesChart({ load, source, period, onRetry, onPick, range }: { load: Load; source: RuntimeEventSource; period: DetectionWindow; onRetry: () => void; onPick?: (r: ExactRange) => void; range?: ExactRange | null }) {
	const m = getMessage();
	const pivot = useMemo(() => pivotSeries(load.data?.series ?? []), [load.data]);
	// SHIELD: security drill-down — a bar (or its table row) narrows the page to exactly that bucket's time.
	const pick = (at: string) => {
		const r = onPick ? bucketRange(pivot.rows, at) : null;
		if (r) onPick?.(r);
	};
	const label = (key: string) => (source === "waf" ? m.RUNTIME_WAF_DECISION_LABELS[key] : m.RUNTIME_TETRAGON_ACTION_LABELS[key]) ?? key;
	const color = (key: string, i: number) => (source === "waf" ? WAF_COLORS[key] : undefined) ?? KEY_COLORS[i % KEY_COLORS.length];
	const state: ChartState =
		load.state === "loading" && !load.data ? "loading" : load.state === "error" ? "error" : load.state === "denied" || load.state === "locked" ? "unavailable" : pivot.rows.length ? "ready" : "empty";
	return (
		<ChartFrame
			title={m.RUNTIME_CHART_TITLE}
			measure={source === "waf" ? m.RUNTIME_CHART_MEASURE_WAF : m.RUNTIME_CHART_MEASURE_TETRAGON}
			period={range ? m.RUNTIME_RANGE_LABEL(when(range.from), when(range.to)) : m.DETECTIONS_WINDOW_LABELS[period]}
			scope={m.RUNTIME_CHART_SCOPE}
			state={state}
			error={load.error || m.RUNTIME_EVENTS_LOAD_FAILED}
			onRetry={onRetry}
			empty={m.RUNTIME_CHART_EMPTY}
			table={
				<div className="max-h-48 overflow-auto">
					<table className="w-full text-xs">
						<thead>
							<tr className="text-left text-stone-500 dark:text-stone-400">
								<th className="py-1 pr-2 font-medium">{m.OBSERVABILITY_TIME}</th>
								{pivot.keys.map((k) => (
									<th key={k} className="py-1 pr-2 text-right font-medium">
										{label(k)}
									</th>
								))}
							</tr>
						</thead>
						<tbody>
							{pivot.rows.map((r) => (
								<tr key={String(r.at)} className="border-t border-stone-100 dark:border-stone-800">
									<td className="py-1 pr-2 font-mono">
										{onPick ? (
											<button type="button" className="text-sky-700 hover:underline dark:text-sky-400" onClick={() => pick(String(r.at))}>
												{String(r.at)}
											</button>
										) : (
											String(r.at)
										)}
									</td>
									{pivot.keys.map((k) => (
										<td key={k} className="py-1 pr-2 text-right tabular-nums">
											{Number(r[k]) || 0}
										</td>
									))}
								</tr>
							))}
						</tbody>
					</table>
				</div>
			}
		>
			<div className="h-32 w-full">
				<ResponsiveContainer width="100%" height="100%">
					<BarChart data={pivot.rows} margin={{ top: 4, right: 4, bottom: 0, left: -16 }} barCategoryGap={1} onClick={(state) => state?.activeLabel !== undefined && pick(String(state.activeLabel))} className={onPick ? "cursor-pointer" : undefined}>
						<CartesianGrid vertical={false} strokeDasharray="3 3" className="stroke-stone-200 dark:stroke-stone-800" />
						<XAxis dataKey="at" tick={{ fontSize: 10 }} tickLine={false} axisLine={false} minTickGap={32} tickFormatter={(v: string) => when(v)} />
						<YAxis tick={{ fontSize: 10 }} tickLine={false} axisLine={false} allowDecimals={false} width={40} />
						<Tooltip cursor={{ fillOpacity: 0.08 }} contentStyle={{ fontSize: 12 }} labelFormatter={(v: string) => when(v)} />
						{pivot.keys.map((k, i) => (
							<Bar key={k} dataKey={k} name={label(k)} stackId="events" fill={color(k, i)} isAnimationActive={false} />
						))}
					</BarChart>
				</ResponsiveContainer>
			</div>
		</ChartFrame>
	);
}

function initialFilters(params: URLSearchParams | null): Filters {
	const out: Filters = {};
	for (const k of [...WAF_FILTERS, ...TETRAGON_FILTERS]) {
		const v = params?.get(k);
		if (v) out[k] = v.slice(0, 200);
	}
	return out;
}

/** SHIELD: security event page — where an Edge event opens: its request's page, or null without a trace id. */
export function edgeEventHref(row: { traceId: string; app: string; time: string } | undefined): string | null {
	if (!row || !isSecurityEventId(row.traceId)) return null;
	const at = isoOfClickHouse(row.time);
	return securityEventHref("waf", row.traceId, { ...(row.app ? { app: row.app } : {}), ...(at ? { at } : {}) });
}

/** `only` fixes the source and hides the switch (Security → WAF → Events shows the Edge alone). */
export default function RuntimeEvents({ only }: { only?: RuntimeEventSource } = {}) {
	const m = getMessage();
	const router = useRouter();
	const pathname = usePathname();
	const search = useSearchParams();
	const project = useRootStore(getCurrentProject);
	const requested = search?.get("source");
	const [source, setSource] = useState<RuntimeEventSource>(only ?? (isRuntimeEventSource(requested) ? requested : "waf"));
	// SHIELD: ?window= — a link from a finding opens on the window that holds its events.
	const [period, setPeriodState] = useState<DetectionWindow>(() => {
		const w = search?.get("window");
		return w && w in DETECTION_WINDOWS ? (w as DetectionWindow) : "24h";
	});
	/** The address for this view: the window rides along unless it is the default. */
	const href = (query: Record<string, string>, w: DetectionWindow = period, r: ExactRange | null = range) => `${pathname}?${new URLSearchParams({ ...query, ...(w === "24h" ? {} : { window: w }), ...(r ? { from: r.from, to: r.to } : {}) }).toString()}`;
	// SHIELD: Shield360 Edge has two views: its events and its traffic.
	const [view, setView] = useState<EdgeView>(() => {
		const v = search?.get("view");
		return (EDGE_VIEWS as readonly string[]).includes(v ?? "") ? (v as EdgeView) : "events";
	});
	const edgeView: EdgeView = source === "waf" ? view : "events";
	const traffic = edgeView !== "events";
	const [range, setRangeState] = useState<ExactRange | null>(() => parseRange(search));
	const [filters, setFilters] = useState<Filters>(() => initialFilters(search));
	const [draft, setDraft] = useState<Filters>(filters);
	const [selected, setSelected] = useState<number | null>(null);
	const loaded = useRuntimeEvents(source, period, filters, project?.id ?? null, !traffic, range);
	const data = loaded.data?.source === source ? loaded.data : null;
	const keys = source === "waf" ? WAF_FILTERS : TETRAGON_FILTERS;

	const chooseView = (next: EdgeView, nextFilters: Filters = filters) => {
		setView(next);
		setSelected(null);
		setFilters(nextFilters);
		setDraft(nextFilters);
		router.replace(href({ source, ...(next === "events" ? {} : { view: next }), ...nextFilters } as Record<string, string>));
	};
	const choose = (next: RuntimeEventSource) => {
		setView("events");
		setSource(next);
		setFilters({});
		setDraft({});
		setSelected(null);
		router.replace(href({ source: next }));
	};
	const setPeriod = (next: DetectionWindow) => {
		setPeriodState(next);
		setRangeState(null);
		router.replace(href({ source, ...(edgeView === "events" ? {} : { view: edgeView }), ...filters } as Record<string, string>, next, null));
	};
	// SHIELD: security drill-down — an exact range from a chart bar; pushed, so Back returns to the wider window.
	const setRange = (next: ExactRange | null) => {
		setRangeState(next);
		setSelected(null);
		router.push(href({ source, ...(edgeView === "events" ? {} : { view: edgeView }), ...filters } as Record<string, string>, period, next));
	};
	const apply = (next: Filters) => {
		const clean = Object.fromEntries(Object.entries(next).filter(([k, v]) => v && (keys as readonly string[]).includes(k))) as Filters;
		setFilters(clean);
		setDraft(clean);
		setSelected(null);
		router.replace(href({ source, ...(edgeView === "events" ? {} : { view: edgeView }), ...clean } as Record<string, string>));
	};
	const set = (k: FilterKey, v: string) => setDraft((prev) => ({ ...prev, [k]: v }));
	const selectedRow = selected !== null && data ? data.rows[selected] ?? null : null;
	const catalog = useRuleCatalog();
	// SHIELD: a click in the Edge report narrows the page to that value.
	const narrow = (f: EdgeFilter) => apply({ ...filters, [f.key]: f.value });
	const oldEdge = data?.source === "waf" && data.rows.length > 0 && data.rows.every((r) => !r.path && !r.clientNetwork && !r.clientIp);
	const topOptions = data?.summary.top ?? [];
	const keyOptions = data?.summary.byKey ?? [];

	const pickSelect = (k: FilterKey, label: string, options: { value: string; label: string }[]) => (
		<select key={k} aria-label={label} className={FILTER_SELECT_CLASSES} value={filters[k] ?? ""} onChange={(e) => apply({ ...draft, [k]: e.target.value })}>
			<option value="">{m.RUNTIME_FILTER_ANY(label)}</option>
			{filters[k] && !options.some((o) => o.value === filters[k]) ? <option value={filters[k]}>{filters[k]}</option> : null}
			{options.map((o) => (
				<option key={o.value} value={o.value}>
					{o.label}
				</option>
			))}
		</select>
	);

	// SHIELD: compact filter bar — pick-lists inline, free-text fields behind "More filters".
	const isWaf = source === "waf";
	const textFields: [FilterKey, string][] =
		isWaf && edgeView === "instances"
			? []
			: isWaf && traffic
			? [
					["route", m.RUNTIME_COL_ROUTE],
					...(edgeView === "traffic" ? ([["app", m.DETECTIONS_FACT_APP]] as [FilterKey, string][]) : []),
					["host", m.EDGE_REPORT_FILTER_HOST],
					["instance", m.EDGE_FLEET_COL.name],
				]
			: isWaf
			? [
					["route", m.RUNTIME_COL_ROUTE],
					["app", m.DETECTIONS_FACT_APP],
					["host", m.EDGE_REPORT_FILTER_HOST],
					["path", m.EDGE_REPORT_FILTER_PATH],
					["client", m.EDGE_REPORT_FILTER_CLIENT],
					["rule", m.EDGE_REPORT_FILTER_RULE],
					["instance", m.EDGE_FLEET_COL.name],
					["country", m.SOV_TAB_COUNTRIES],
					["name", m.EDGE_REPORT_FILTER_NAME],
					["inside", m.EDGE_REPORT_FILTER_INSIDE],
				]
			: [
					["namespace", m.RUNTIME_FILTER_NAMESPACE],
					["pod", m.RUNTIME_FACT_POD],
					["binary", m.RUNTIME_FACT_PROCESS],
					["node", m.RUNTIME_FACT_NODE],
				];
	const selects: React.ReactNode[] =
		isWaf && (edgeView === "instances" || traffic)
			? []
			: isWaf
			? [
					pickSelect(
						"category",
						m.EDGE_REPORT_CATEGORY,
						EDGE_CATEGORIES.map((c) => {
							const n = data?.source === "waf" ? data.insights?.byCategory.find((x) => x.value === c)?.count : undefined;
							return { value: c, label: n ? `${m.EDGE_REPORT_CATEGORY_LABELS[c]} (${n.toLocaleString()})` : m.EDGE_REPORT_CATEGORY_LABELS[c] };
						})
					),
					pickSelect(
						"decision",
						m.RUNTIME_COL_DECISION,
						WAF_DECISIONS.map((d) => ({ value: d, label: m.RUNTIME_WAF_DECISION_LABELS[d] }))
					),
					pickSelect(
						"attack",
						m.RUNTIME_FILTER_ATTACK,
						topOptions.map((t) => ({ value: t.value, label: `${m.RUNTIME_WAF_ATTACK_LABELS[t.value] ?? t.value} (${t.count.toLocaleString()})` }))
					),
					pickSelect(
						"kind",
						m.EDGE_TRAFFIC_KINDS,
						(data?.source === "waf" ? (data.insights?.clientKinds ?? []) : []).map((k) => ({ value: k.value, label: `${m.EDGE_REPORT_KIND_LABELS[k.value] ?? k.value} (${k.count.toLocaleString()})` }))
					),
				]
			: [
					pickSelect(
						"policy",
						m.DETECTIONS_FACT_POLICY,
						topOptions.map((t) => ({ value: t.value, label: `${t.value} (${t.count.toLocaleString()})` }))
					),
					pickSelect(
						"action",
						m.RUNTIME_FACT_ACTION,
						keyOptions.map((k) => ({ value: k.key, label: `${m.RUNTIME_TETRAGON_ACTION_LABELS[k.key] ?? k.key} (${k.count.toLocaleString()})` }))
					),
				];
	const activeFilters = Object.keys(filters).length > 0;

	let body: React.ReactNode;
	if (!project) body = <Empty text={m.DETECTIONS_NO_PROJECT} />;
	else if (loaded.state === "denied") body = <Empty text={loaded.error || m.RUNTIME_EVENTS_DENIED} />;
	else if (loaded.state === "locked") body = <Empty text={loaded.error || m.DETECTIONS_SOURCE_LOCKED} />;
	else if (loaded.state === "error" && !data)
		body = (
			<div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
				{loaded.error || m.RUNTIME_EVENTS_LOAD_FAILED}
				<Button size="sm" variant="outline" onClick={() => void loaded.reload()}>
					{m.COMMAND_VIEW_RETRY}
				</Button>
			</div>
		);
	else if (!data) body = <Loading />;
	else if (!data.rows.length)
		body = (
			<div className="flex flex-col gap-1">
				<Empty text={Object.keys(filters).length ? m.DETECTIONS_EMPTY_FILTERED : m.RUNTIME_EVENTS_EMPTY[source]} />
				{Object.keys(filters).length ? null : <p className={MUTED}>{m.RUNTIME_EVENTS_EMPTY_HINT[source]}</p>}
				{/* SHIELD: protection setup — no Edge events yet: the way to set it up. */}
				{!Object.keys(filters).length && source === "waf" ? (
					<Link href={WAF_RULES_PATH} className="text-xs text-sky-700 hover:underline dark:text-sky-400">
						{m.WAF_SETUP_TITLE}
					</Link>
				) : null}
			</div>
		);
	// SHIELD: security event page — an Edge event opens its own page (details, the request's replay and logs, and
	// everything the client did across layers); a row without a trace id keeps the side panel.
	else if (data.source === "waf") {
		const rows = data.rows;
		body = (
			<EdgeTable
				rows={rows}
				catalog={catalog}
				onSelect={(i) => {
					const href = edgeEventHref(rows[i]);
					if (href) router.push(href);
					else setSelected(i);
				}}
			/>
		);
	}
	else
		body = (
			<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
				<Table className="text-xs">
					<TableHeader>
						<TableRow>
							<TableHead>{m.DETECTIONS_COL_WHEN}</TableHead>
							<TableHead>{m.RUNTIME_FACT_ACTION}</TableHead>
							<TableHead>{m.DETECTIONS_FACT_POLICY}</TableHead>
							<TableHead>{m.RUNTIME_FACT_PROCESS}</TableHead>
							<TableHead>{m.RUNTIME_FACT_POD}</TableHead>
							<TableHead>{m.RUNTIME_FACT_NODE}</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{data.rows.map((r, i) => (
							<TableRow key={`${r.time}:${r.node}:${r.pid}:${i}`} data-testid="runtime-event-row" className="cursor-pointer" onClick={() => setSelected(i)}>
								<TableCell className="whitespace-nowrap tabular-nums">
									<button type="button" className="text-left font-medium text-sky-700 hover:underline dark:text-sky-400" aria-label={m.RUNTIME_OPEN_EVENT} onClick={(e) => (e.stopPropagation(), setSelected(i))}>
										{r.time ? when(r.time) : "—"}
									</button>
								</TableCell>
								<TableCell>
									<span className={`${BADGE} ${actionTone(r.action)}`}>{m.RUNTIME_TETRAGON_ACTION_LABELS[r.action] ?? r.action}</span>
								</TableCell>
								<TableCell>{r.policy || r.hook || "—"}</TableCell>
								<TableCell className="max-w-xs truncate font-mono" title={r.binary}>
									{r.binary || "—"}
								</TableCell>
								<TableCell>{[r.namespace, r.pod].filter(Boolean).join("/") || "—"}</TableCell>
								<TableCell>{r.node || "—"}</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			</div>
		);

	return (
		<div className="flex min-h-0 flex-1 flex-col overflow-hidden">
			<div className="flex flex-wrap items-center gap-2 border-b border-stone-200 px-4 py-2 dark:border-stone-800">
				{only ? null : (
					<div role="group" aria-label={m.RUNTIME_SOURCE_LABEL} className="inline-flex rounded-sm border border-stone-200 dark:border-stone-700">
						{RUNTIME_EVENT_SOURCES.map((s) => (
							<button key={s} type="button" aria-pressed={s === source} onClick={() => s !== source && choose(s)} className={cn(SEGMENT, s === source ? SEGMENT_ON : SEGMENT_OFF)}>
								{m.DETECTIONS_SOURCE_LABELS[s]}
							</button>
						))}
					</div>
				)}
				{source === "waf" ? (
					<div role="group" aria-label={m.EDGE_VIEW_LABEL} className="inline-flex rounded-sm border border-stone-200 dark:border-stone-700">
						{EDGE_VIEWS.map((v) => (
							<button key={v} type="button" aria-pressed={v === view} onClick={() => v !== view && chooseView(v)} className={cn(SEGMENT, v === view ? SEGMENT_ON : SEGMENT_OFF)}>
								{m.EDGE_VIEW_LABELS[v]}
							</button>
						))}
					</div>
				) : null}
				<select aria-label={m.DETECTIONS_WINDOW} className={FILTER_SELECT_CLASSES} value={period} onChange={(e) => e.target.value in DETECTION_WINDOWS && setPeriod(e.target.value as DetectionWindow)}>
					{(Object.keys(DETECTION_WINDOWS) as DetectionWindow[]).map((w) => (
						<option key={w} value={w}>
							{m.DETECTIONS_WINDOW_LABELS[w]}
						</option>
					))}
				</select>
				{source === "waf" ? (
					<Button size="sm" variant="ghost" className="ml-auto" asChild>
						<Link href={wafRaspTabLink(WAF_RASP_TABS.waf)}>{m.EDGE_REPORT_MANAGE}</Link>
					</Button>
				) : null}
				{data?.source === "waf" && !traffic ? <ExportButton rows={data.rows} catalog={catalog} /> : null}
				<Button size="sm" variant="outline" className={source === "waf" ? "" : "ml-auto"} onClick={() => void loaded.reload()} disabled={loaded.state === "loading"}>
					<RefreshCw className={cn("mr-1 h-3.5 w-3.5", loaded.state === "loading" && "animate-spin")} aria-hidden />
					{m.COMMAND_VIEW_REFRESH}
				</Button>
			</div>
			<div className="flex-1 overflow-y-auto p-4">
				<div className="flex flex-col gap-4">
					<CompactFilters
						label={m.RUNTIME_FILTERS_LABEL}
						trailing={
							activeFilters ? (
								<Button size="sm" variant="ghost" className="h-8 text-xs" onClick={() => apply({})}>
									{m.RUNTIME_FILTER_CLEAR}
								</Button>
							) : null
						}
					>
						{selects}
						{textFields.length ? (
							<MoreFilters active={textFields.filter(([k]) => filters[k]).length} onApply={() => apply(draft)}>
								{textFields.map(([k, label]) => (
									<MoreFiltersField key={k} label={label} value={draft[k] ?? ""} onChange={(v) => set(k, v)} />
								))}
							</MoreFilters>
						) : null}
						{textFields
							.filter(([k]) => filters[k])
							.map(([k, label]) => (
								<FilterChip key={k} label={label} value={String(filters[k])} onClear={() => apply({ ...filters, [k]: undefined })} />
							))}
						{range ? <FilterChip label={m.COMPACT_FILTERS_TIME} value={m.RUNTIME_RANGE_LABEL(when(range.from), when(range.to))} onClear={() => setRange(null)} /> : null}
						{filters.srule ? <FilterChip label={m.COMPACT_FILTERS_RULE} value={filters.srule} onClear={() => apply({ ...filters, srule: undefined })} /> : null}
					</CompactFilters>
					{data && !traffic ? (
						<div className="flex flex-wrap gap-1.5 text-xs" aria-live="polite">
							<span className={`${BADGE} ${TONE.stone}`}>{m.RUNTIME_TOTAL(data.summary.total)}</span>
							{data.summary.byKey.map((k) => (
								<span key={k.key} className={`${BADGE} ${source === "waf" ? wafTone(k.key) : actionTone(k.key)}`}>
									{(source === "waf" ? m.RUNTIME_WAF_DECISION_LABELS[k.key] : m.RUNTIME_TETRAGON_ACTION_LABELS[k.key]) ?? k.key} {k.count.toLocaleString()}
								</span>
							))}
							{data.rows.length < data.summary.total ? <span className={MUTED}>{m.RUNTIME_SHOWING_NEWEST(data.rows.length)}</span> : null}
						</div>
					) : null}
					{edgeView === "instances" ? (
						<EdgeInstances
							period={period}
							projectId={project?.id ?? null}
							onOpen={(a) => chooseView(a.view, a.instance ? { instance: a.instance } : {})}
						/>
					) : null}
					{edgeView === "live" ? (
						<EdgeLive filters={Object.fromEntries(Object.entries(filters).filter(([k]) => ["route", "host", "instance"].includes(k))) as Record<string, string>} projectId={project?.id ?? null} />
					) : null}
					{edgeView === "traffic" ? (
						<EdgeTraffic
							period={period}
							filters={Object.fromEntries(Object.entries(filters).filter(([k]) => ["route", "app", "host", "instance"].includes(k))) as Record<string, string>}
							projectId={project?.id ?? null}
							onRoute={(route) => {
								setView("events");
								apply({ route });
							}}
						/>
					) : null}
					{traffic ? null : (
						<>
							{data?.source === "waf" ? <EdgeKpis summary={data.summary} insights={data.insights} onFilter={narrow} /> : null}
							{project ? <SeriesChart load={{ state: loaded.state, error: loaded.error, data }} source={source} period={period} range={range} onPick={setRange} onRetry={() => void loaded.reload()} /> : null}
							{data?.source === "waf" && data.insights ? <EdgeInsightsGrid insights={data.insights} attacks={data.summary.top} catalog={catalog} onFilter={narrow} /> : null}
							{data?.source === "waf" && data.insightsFailed ? (
								<p role="status" className="text-xs text-amber-700 dark:text-amber-300">
									{m.RUNTIME_EDGE_PANELS_FAILED}
								</p>
							) : null}
							{oldEdge ? <p className={MUTED}>{m.EDGE_REPORT_OLD_EDGE}</p> : null}
							{/* SHIELD: faceted list sidebar — the Edge events' counts per decision, category, app and the last 24 hours. */}
							{data?.source === "waf" && data.rows.length ? (
								<div className="flex flex-col gap-3 lg:flex-row lg:items-start">
									<EdgeFacets
										data={data}
										period={period}
										windowMs={range ? Date.parse(range.to) - Date.parse(range.from) : DETECTION_WINDOWS[period]}
										filters={filters}
										onFilter={(k, v) => apply({ ...filters, [k]: v })}
										onPeriod={setPeriod}
										loading={loaded.state === "loading"}
									/>
									<div className="min-w-0 flex-1">{body}</div>
								</div>
							) : (
								body
							)}
						</>
					)}
				</div>
			</div>
			<Sheet open={Boolean(selectedRow)} onOpenChange={(open) => !open && setSelected(null)}>
				<SheetContent side="right" className="w-full overflow-y-auto sm:max-w-lg" data-testid="runtime-event-panel">
					{selectedRow && data?.source === "waf" ? (
						<EdgePanel
							row={selectedRow as WafEventRow}
							catalog={catalog}
							onFilter={(f) => {
								setSelected(null);
								narrow(f);
							}}
						/>
					) : null}
					{selectedRow && data?.source === "tetragon" ? <TetragonPanel row={selectedRow as TetragonEventRow} /> : null}
				</SheetContent>
			</Sheet>
		</div>
	);
}
