"use client";

/**
 * SHIELD: infrastructure — one host's, node's or pod's detail, in a side
 * panel: Metrics, Logs, Traces and Events tabs, each read for that target only
 * and over the panel's own range. The open target and tab live in the URL
 * (?host=, ?node=, ?pod=namespace/name, &detailTab=), so a detail can be
 * shared and survives a reload.
 */

import { useCallback, useMemo } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ExternalLink } from "lucide-react";
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import ChartFrame from "@/components/charts/chart-frame";
import getMessage from "@/constants/messages";
import { docsPageUrl } from "@/constants/documentation-links";
import { formatDateTime } from "@/utils/date";
import { Empty, Failed, Forbidden, Loading, SELECT_CLASSES, useAlertsData } from "@/components/(playground)/alerts/parts";
import { logSpanHref, traceLogsHref } from "@/lib/platform/logs/links";
import LogStream from "@/components/(playground)/logs/log-stream";
import { staticLogStream } from "@/components/(playground)/logs/use-log-stream";
import {
	INFRA_RANGES,
	tabsFor,
	isDetailTab,
	isInfraRange,
	type DetailChart,
	type DetailTab,
	type DetailTarget,
	type InfraDetail,
	type InfraRange,
} from "@/lib/infrastructure/shared";
// SHIELD: resource merging — which sources reported the target, its other names and merged attributes.
import ResourceSources from "./resource-sources";
import { cn } from "@/lib/utils";

const COLORS = ["#0ea5e9", "#f59e0b", "#10b981", "#8b5cf6", "#ef4444"];
export const INFRA_DOCS = "latest/shield360/observability/telemetry/infrastructure";

const NAMESPACE = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;

/** The target a page's query string names, if any. */
export function targetFromQuery(q: URLSearchParams): DetailTarget | null {
	const host = q.get("host");
	if (host) return { kind: "host", name: host };
	const node = q.get("node");
	if (node) return { kind: "node", name: node };
	const pod = q.get("pod");
	if (pod) {
		const slash = pod.indexOf("/");
		const namespace = pod.slice(0, slash);
		const name = pod.slice(slash + 1);
		if (slash > 0 && name && NAMESPACE.test(namespace)) return { kind: "pod", name, namespace };
	}
	return null;
}

/** The query string with `target` open (or closed when null), keeping everything else. */
export function queryWithTarget(q: URLSearchParams, target: DetailTarget | null, tab?: DetailTab): string {
	const next = new URLSearchParams(q.toString());
	for (const key of ["host", "node", "pod", "detailTab"]) next.delete(key);
	if (target) next.set(target.kind, target.kind === "pod" ? `${target.namespace}/${target.name}` : target.name);
	if (target && tab && tab !== "metrics") next.set("detailTab", tab);
	return next.toString();
}

/** Opens, closes and switches the detail through the URL. */
export function useDetailTarget(): { target: DetailTarget | null; tab: DetailTab; range: InfraRange | null; open: (t: DetailTarget | null, tab?: DetailTab) => void; setRange: (r: InfraRange) => void } {
	const q = useSearchParams();
	const router = useRouter();
	const pathname = usePathname();
	const params = useMemo(() => new URLSearchParams(q?.toString() || ""), [q]);
	const target = useMemo(() => targetFromQuery(params), [params]);
	const tabParam = params.get("detailTab");
	const rangeParam = params.get("range");
	const go = useCallback((next: URLSearchParams | string) => router.replace(`${pathname}?${next.toString()}`, { scroll: false }), [router, pathname]);
	const open = useCallback((t: DetailTarget | null, tab?: DetailTab) => go(queryWithTarget(params, t, tab)), [go, params]);
	const setRange = useCallback(
		(r: InfraRange) => {
			const next = new URLSearchParams(params.toString());
			next.set("range", r);
			go(next);
		},
		[go, params]
	);
	return { target, tab: isDetailTab(tabParam) ? tabParam : "metrics", range: isInfraRange(rangeParam) ? rangeParam : null, open, setRange };
}

const pct = (v: number) => `${(v * 100).toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;
const bytes = (v: number) => {
	const units: [number, string][] = [[1e12, "TB"], [1e9, "GB"], [1e6, "MB"], [1e3, "KB"]];
	for (const [size, unit] of units) if (Math.abs(v) >= size) return `${(v / size).toLocaleString("en-US", { maximumFractionDigits: 1 })} ${unit}`;
	return `${Math.round(v)} B`;
};
export const formatUnit = (unit: DetailChart["unit"], v: number | null | undefined): string => {
	if (typeof v !== "number" || !Number.isFinite(v)) return "—";
	if (unit === "share") return pct(v);
	if (unit === "bytes") return bytes(v);
	if (unit === "bytesPerSecond") return `${bytes(v)}/s`;
	if (unit === "cores") return `${v.toLocaleString("en-US", { maximumFractionDigits: 3 })} ${getMessage().INFRA_UNIT_CORES}`;
	return v.toLocaleString("en-US", { maximumFractionDigits: 2 });
};

function DetailChartView({ chart, range, bucketSec, scope, partial }: { chart: DetailChart; range: InfraRange; bucketSec: number; scope: string; partial: boolean }) {
	const m = getMessage();
	const data = useMemo(() => {
		const rows = new Map<number, Record<string, number | null>>();
		for (const p of chart.points) {
			const row = rows.get(p.at) || { at: p.at };
			row[p.series] = p.value;
			rows.set(p.at, row);
		}
		return Array.from(rows.values()).sort((a, b) => Number(a.at) - Number(b.at));
	}, [chart]);
	const label = (s: string) => m.INFRA_DETAIL_SERIES_LABELS[s] || s;
	const tick = (at: number) => formatDateTime(at, range === "7d" ? { dateStyle: "short" } : { timeStyle: "short" });
	return (
		<ChartFrame
			title={m.INFRA_DETAIL_CHART_TITLES[chart.key] || chart.key}
			measure={m.INFRA_DETAIL_CHART_MEASURES[chart.key] || chart.key}
			period={m.INFRA_DETAIL_PERIOD(m.INFRA_RANGE_LABELS[range], Math.round(bucketSec / 60))}
			scope={scope}
			state={partial && !data.length ? "error" : data.length ? "ready" : "empty"}
			error={m.INFRA_DETAIL_CHART_FAILED}
			empty={m.INFRA_DETAIL_CHART_EMPTY[chart.key] || m.INFRA_CHART_EMPTY}
			table={
				<table className="w-full text-left text-xs">
					<thead className="text-stone-500">
						<tr>
							<th className="px-2 py-1 font-medium">{m.INFRA_DETAIL_COL_TIME}</th>
							{chart.series.map((s) => (
								<th key={s} className="px-2 py-1 font-medium">
									{label(s)}
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{data.map((row) => (
							<tr key={Number(row.at)}>
								<td className="px-2 py-1 tabular-nums">{formatDateTime(Number(row.at))}</td>
								{chart.series.map((s) => (
									<td key={s} className="px-2 py-1 tabular-nums">
										{formatUnit(chart.unit, row[s])}
									</td>
								))}
							</tr>
						))}
					</tbody>
				</table>
			}
		>
			<div className="h-44 w-full">
				<ResponsiveContainer width="100%" height="100%">
					{/* noDrill: each point is a raw metric sample (shown in the tooltip); there is nothing finer. */}
					<LineChart data={data} syncId="infra-detail" margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
						<CartesianGrid strokeDasharray="3 3" className="stroke-stone-200 dark:stroke-stone-800" />
						<XAxis dataKey="at" type="number" domain={["dataMin", "dataMax"]} tickFormatter={tick} tick={{ fontSize: 11 }} />
						<YAxis tickFormatter={(v: number) => formatUnit(chart.unit, v)} tick={{ fontSize: 11 }} width={72} />
						<Tooltip labelFormatter={(v) => formatDateTime(Number(v))} formatter={(v: number) => formatUnit(chart.unit, v)} />
						{chart.series.length > 1 ? <Legend /> : null}
						{chart.series.map((s, i) => (
							<Line key={s} type="monotone" dataKey={s} name={label(s)} stroke={COLORS[i % COLORS.length]} dot={false} connectNulls isAnimationActive={false} />
						))}
					</LineChart>
				</ResponsiveContainer>
			</div>
		</ChartFrame>
	);
}

const CELL = "px-2 py-1.5 align-top";
const HEAD = "px-2 py-1.5 font-medium";

function TabBody({ target, tab, range, onOpen }: { target: DetailTarget; tab: DetailTab; range: InfraRange; onOpen: (t: DetailTarget, tab?: DetailTab) => void }) {
	const m = getMessage();
	const qs = new URLSearchParams({ kind: target.kind, name: target.name, tab, range });
	if (target.namespace) qs.set("namespace", target.namespace);
	const [load, reload] = useAlertsData<InfraDetail>(`/api/telemetry/infrastructure/detail?${qs.toString()}`);
	const scope = target.kind === "pod" ? m.INFRA_DETAIL_SCOPE_POD(target.namespace || "", target.name) : m.INFRA_DETAIL_SCOPE_HOST(m.INFRA_DETAIL_KIND_LABELS[target.kind], target.name);
	if (load.state === "loading") return <Loading />;
	if (load.state === "forbidden") return <Forbidden message={load.message} />;
	if (load.state === "error") return <Failed message={load.message} onRetry={reload} />;
	const d = load.data;
	const windowNote = (
		<p className="text-xs text-stone-500 dark:text-stone-400">
			{m.INFRA_DETAIL_WINDOW(formatDateTime(d.since), formatDateTime(d.until), scope)}
			{target.kind !== "pod" && (tab === "logs" || tab === "traces") ? ` ${m.INFRA_DETAIL_PODS_INCLUDED}` : ""}
			{d.matchedServices?.length ? <span className="mt-1 block">{m.INFRA_DETAIL_SERVICES_MATCHED(d.matchedServices.join(", "))}</span> : null}
		</p>
	);
	const docs = (anchor: string) => (
		<a className="inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline" href={docsPageUrl(INFRA_DOCS, anchor)} target="_blank" rel="noreferrer">
			{m.INFRA_DETAIL_DOCS_LINK}
			<ExternalLink className="h-3 w-3" aria-hidden />
		</a>
	);

	if (tab === "metrics") {
		const charts = d.charts || [];
		if (!charts.some((c) => c.points.length) && !d.partial?.length) return <Empty action={docs(target.kind === "host" ? "send-the-metrics" : "send-kubernetes-metrics")}>{m.INFRA_DETAIL_METRICS_EMPTY[target.kind]}</Empty>;
		return (
			<div className="grid gap-5">
				{charts.map((c) => (
					<DetailChartView key={c.key} chart={c} range={range} bucketSec={d.bucketSec} scope={scope} partial={!!d.partial?.includes(c.key)} />
				))}
			</div>
		);
	}

	if (tab === "logs") {
		const logs = d.logs || [];
		if (!logs.length) return <Empty action={docs(target.kind === "host" ? "send-the-metrics" : "send-kubernetes-metrics")}>{m.INFRA_DETAIL_LOGS_EMPTY[target.kind]}</Empty>;
		return (
			<div className="space-y-2">
				{windowNote}
				{/* SHIELD: log stream — the same stream as Logs; a record over several lines is one entry. */}
				<LogStream
					stream={staticLogStream(
						logs
							.map((l, i) => ({ rowId: `${l.at ?? ""}-${i}`, Timestamp: l.at ?? "", SeverityText: l.severity, ServiceName: l.service, Body: l.body, TraceId: l.traceId }))
							.reverse()
					)}
					order="newest-first"
					label={m.LOG_STREAM_LABEL}
					hrefFor={(row) => (row.TraceId ? traceLogsHref({ traceId: String(row.TraceId), around: String(row.Timestamp || "") || null }) : null)}
					endOlderText={m.INFRA_DETAIL_LATEST(logs.length)}
					endNewerText={m.LOG_STREAM_END_NEWER}
					heightClass="h-[50vh] min-h-48"
				/>
			</div>
		);
	}

	if (tab === "traces") {
		const spans = d.spans || [];
		if (!spans.length) return <Empty action={docs(target.kind === "host" ? "send-the-metrics" : "send-kubernetes-metrics")}>{m.INFRA_DETAIL_TRACES_EMPTY[target.kind]}</Empty>;
		const from = typeof window !== "undefined" ? `${window.location.pathname}${window.location.search}` : null;
		return (
			<div className="space-y-2">
				{windowNote}
				<div className="overflow-x-auto rounded-lg border border-stone-200 dark:border-stone-800">
					<table className="w-full text-left text-xs">
						<thead className="border-b border-stone-200 text-stone-500 dark:border-stone-800">
							<tr>
								<th className={HEAD}>{m.INFRA_DETAIL_COL_TIME}</th>
								<th className={HEAD}>{m.INFRA_COL_SERVICES}</th>
								<th className={HEAD}>{m.INFRA_DETAIL_COL_OPERATION}</th>
								<th className={HEAD}>{m.INFRA_DETAIL_COL_DURATION}</th>
								<th className={HEAD}>{m.INFRA_DETAIL_COL_STATUS}</th>
							</tr>
						</thead>
						<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
							{spans.map((s) => (
								<tr key={s.spanId}>
									<td className={`${CELL} whitespace-nowrap tabular-nums`}>{s.at ? formatDateTime(s.at) : "—"}</td>
									<td className={CELL}>{s.service}</td>
									<td className={CELL}>
										<Link className="text-primary hover:underline" href={logSpanHref({ spanId: s.spanId, traceId: s.traceId, from })}>
											{s.name}
										</Link>
									</td>
									<td className={`${CELL} tabular-nums`}>{`${s.durationMs.toLocaleString("en-US", { maximumFractionDigits: 1 })} ms`}</td>
									<td className={CELL}>{s.error ? <span className="text-red-600 dark:text-red-400">{m.INFRA_DETAIL_STATUS_ERROR}</span> : m.INFRA_DETAIL_STATUS_OK}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.INFRA_DETAIL_LATEST_REQUESTS(spans.length)}</p>
			</div>
		);
	}

	// SHIELD: the pods running here; each opens its own detail on the same tab set.
	if (tab === "pods") {
		const pods = d.pods || [];
		if (!pods.length) return <Empty action={docs("send-kubernetes-metrics")}>{m.INFRA_DETAIL_PODS_EMPTY}</Empty>;
		return (
			<div className="space-y-2">
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.INFRA_DETAIL_PODS_COUNT(pods.length)}</p>
				<div className="overflow-x-auto rounded-lg border border-stone-200 dark:border-stone-800">
					<table className="w-full text-left text-xs">
						<thead className="border-b border-stone-200 text-stone-500 dark:border-stone-800">
							<tr>
								<th className={HEAD}>{m.INFRA_DETAIL_COL_POD}</th>
								<th className={HEAD}>{m.KUBE_COL_NAMESPACE}</th>
								<th className={HEAD}>{m.INFRA_COL_CPU}</th>
								<th className={HEAD}>{m.INFRA_COL_MEMORY}</th>
							</tr>
						</thead>
						<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
							{pods.map((p) => (
								<tr key={`${p.namespace}/${p.name}`}>
									<td className={CELL}>
										<button type="button" className="text-left text-primary hover:underline" onClick={() => onOpen({ kind: "pod", name: p.name, namespace: p.namespace }, "metrics")}>
											{p.name}
										</button>
										{!p.reporting ? <span className="ml-2 text-stone-400">{m.KUBE_NOT_REPORTING}</span> : null}
									</td>
									<td className={CELL}>{p.namespace}</td>
									<td className={`${CELL} tabular-nums`}>{formatUnit("cores", p.cpuCores)}</td>
									<td className={`${CELL} tabular-nums`}>{formatUnit("bytes", p.memoryBytes)}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			</div>
		);
	}

	const events = d.events || [];
	if (!events.length) return <Empty action={docs(target.kind === "host" ? "send-the-metrics" : "send-kubernetes-metrics")}>{m.INFRA_DETAIL_EVENTS_EMPTY[target.kind]}</Empty>;
	return (
		<div className="space-y-2">
			{windowNote}
			<div className="overflow-x-auto rounded-lg border border-stone-200 dark:border-stone-800">
				<table className="w-full text-left text-xs">
					<thead className="border-b border-stone-200 text-stone-500 dark:border-stone-800">
						<tr>
							<th className={HEAD}>{m.INFRA_DETAIL_COL_TIME}</th>
							<th className={HEAD}>{m.INFRA_DETAIL_COL_TYPE}</th>
							<th className={HEAD}>{m.INFRA_DETAIL_COL_REASON}</th>
							<th className={HEAD}>{m.INFRA_DETAIL_COL_MESSAGE}</th>
							<th className={HEAD}>{m.INFRA_DETAIL_COL_COUNT}</th>
						</tr>
					</thead>
					<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
						{events.map((e, i) => (
							<tr key={`${e.at}-${i}`}>
								<td className={`${CELL} whitespace-nowrap tabular-nums`}>{e.at ? formatDateTime(e.at) : "—"}</td>
								<td className={CELL}>{e.type === "Warning" ? <span className="text-amber-700 dark:text-amber-300">{e.type}</span> : e.type || "—"}</td>
								<td className={CELL}>{e.reason || "—"}</td>
								<td className={`${CELL} wrap-break-word`}>{e.message}</td>
								<td className={`${CELL} tabular-nums`}>{e.count ?? "—"}</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</div>
	);
}

/** The side panel; `range` is the page's, until the panel picks its own. */
export default function EntityDetail({ pageRange }: { pageRange: InfraRange }) {
	const m = getMessage();
	const { target, tab, range, open, setRange } = useDetailTarget();
	const r = range || pageRange;
	return (
		<Sheet open={!!target} onOpenChange={(o) => (!o ? open(null) : undefined)}>
			<SheetContent side="right" className="w-full overflow-y-auto sm:max-w-3xl">
				{target ? (
					<>
						<SheetHeader>
							<SheetTitle className="break-all">{target.name}</SheetTitle>
							<SheetDescription>
								{target.kind === "pod" ? m.INFRA_DETAIL_POD_SUBTITLE(target.namespace || "") : m.INFRA_DETAIL_KIND_LABELS[target.kind]}
							</SheetDescription>
						</SheetHeader>
						<div className="mt-3">
							<ResourceSources key={`${target.kind}:${target.namespace}:${target.name}`} target={target} onOpen={(t) => open(t, tab)} />
						</div>
						<div className="mt-4 flex flex-wrap items-center justify-between gap-2">
							<div role="tablist" aria-label={m.INFRA_DETAIL_TABS_LABEL} className="inline-flex rounded-md border border-stone-200 dark:border-stone-700">
								{tabsFor(target.kind).map((t) => (
									<button
										key={t}
										type="button"
										role="tab"
										aria-selected={tab === t}
										onClick={() => open(target, t)}
										className={`px-3 py-1 text-xs font-medium first:rounded-l-md last:rounded-r-md ${
											tab === t ? "bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900" : "text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800"
										}`}
									>
										{m.INFRA_DETAIL_TAB_LABELS[t]}
									</button>
								))}
							</div>
							<select className={cn(SELECT_CLASSES, "w-auto")} value={r} onChange={(e) => setRange(e.target.value as InfraRange)} aria-label={m.UPTIME_RANGE_LABEL}>
								{INFRA_RANGES.map((x) => (
									<option key={x} value={x}>
										{m.INFRA_RANGE_LABELS[x]}
									</option>
								))}
							</select>
						</div>
						<div className="mt-4" role="tabpanel">
							<TabBody key={`${target.kind}:${target.namespace}:${target.name}:${tab}:${r}`} target={target} tab={target.kind === "pod" && tab === "pods" ? "metrics" : tab} range={r} onOpen={open} />
						</div>
					</>
				) : null}
			</SheetContent>
		</Sheet>
	);
}
