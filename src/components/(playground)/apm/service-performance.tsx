"use client";

// SHIELD: APM — an app's Performance tab: requests, latency (p50/p95/p99) and
// errors over time, then the app's operations (routes and jobs), the database
// statements it runs and the hosts it calls, each with volume, errors and
// latency, the slowest in total first.

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { bucketTracesHref } from "@/lib/apm/drill";
import { Area, AreaChart, Bar as RBar, BarChart, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import ChartFrame, { type ChartState } from "@/components/charts/chart-frame";
import getMessage from "@/constants/messages";
import { APM_RANGES, RANGE_MS, type ApmRange, type DependencyRow, type ServiceDetail } from "@/lib/apm/shared";
// SHIELD: APM — an error group opens its latest trace.
import { LOGS_TRACES_PATH, logSpanHref } from "@/lib/platform/logs/links";
import RangePicker from "./range-picker";
import { useApm } from "./use-apm";
// SHIELD: cost behind everything — the service's cost and each operation's share, read after the page renders.
import CostCell from "@/components/(playground)/cost/cost-cell";
import { useEntityCosts } from "@/components/(playground)/cost/use-entity-costs";
import { ENTITY_COST_API, entityCostQuery } from "@/lib/platform/cost/entity-cost-shared";
import { apdexTone, errorTone, fmtAgo, fmtCount, fmtMs, fmtPct, fmtRate } from "./format";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";

const time = (at: number, range: ApmRange) =>
	new Date(at).toLocaleString(undefined, range === "7d" ? { month: "short", day: "numeric", hour: "2-digit" } : { hour: "2-digit", minute: "2-digit" });

function Bar({ share }: { share: number }) {
	return (
		<div className="flex items-center gap-2">
			<div className="h-1.5 w-16 overflow-hidden rounded-sm bg-stone-100 dark:bg-stone-800">
				<div className="h-full bg-sky-500" style={{ width: `${Math.max(2, Math.min(100, share * 100))}%` }} />
			</div>
			<span className="tabular-nums text-xs text-stone-500 dark:text-stone-400">{fmtPct(share, 0)}</span>
		</div>
	);
}

function Table({ title, empty, head, rows }: { title: string; empty: string; head: string[]; rows: React.ReactNode[][] }) {
	return (
		<section className="flex flex-col gap-2">
			<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{title}</h3>
			{rows.length ? (
				<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
					<table className="w-full text-sm">
						<thead className="bg-stone-50 dark:bg-stone-900">
							<tr>
								{head.map((h, i) => (
									<th key={h} scope="col" className={`px-3 py-2 text-xs font-medium text-stone-500 dark:text-stone-400 ${i === 0 ? "text-left" : "text-right"}`}>
										{h}
									</th>
								))}
							</tr>
						</thead>
						<tbody>
							{rows.map((cells, r) => (
								<tr key={r} className="border-t border-stone-100 dark:border-stone-800">
									{cells.map((c, i) => (
										<td key={i} className={`px-3 py-2 ${i === 0 ? "max-w-md text-left" : "text-right tabular-nums"}`}>
											{c}
										</td>
									))}
								</tr>
							))}
						</tbody>
					</table>
				</div>
			) : (
				<p className="text-xs text-stone-500 dark:text-stone-400">{empty}</p>
			)}
		</section>
	);
}

function dependencyCells(rows: DependencyRow[], withStatement: boolean): React.ReactNode[][] {
	return rows.map((d) => [
		<div key="t" className="min-w-0">
			<div className="truncate font-medium text-stone-800 dark:text-stone-200" title={d.target}>
				{d.target}
			</div>
			{withStatement && d.operation ? (
				<div className="truncate font-mono text-[11px] text-stone-500 dark:text-stone-400" title={d.operation}>
					{d.operation}
				</div>
			) : null}
		</div>,
		fmtCount(d.calls),
		<span key="e" className={errorTone(d.errorRate)}>
			{fmtPct(d.errorRate, 2)}
		</span>,
		fmtMs(d.p50),
		fmtMs(d.p95),
		fmtMs(d.p99),
		<Bar key="s" share={d.timeShare} />,
	]);
}

export default function ServicePerformance({ service }: { service: string }) {
	// SHIELD: workspace isolation — links to another workspace's pages go through the gate.
	const inWorkspace = useWorkspaceHref();
	const m = getMessage();
	const [range, setRange] = useState<ApmRange>("1h");
	const url = `/api/telemetry/services/detail?service=${encodeURIComponent(service)}&range=${range}`;
	const operationHref = (operation: string) => {
		const end = Date.now();
		return inWorkspace(`${LOGS_TRACES_PATH}?${new URLSearchParams({ services: service, spanNames: operation, tr: "CUSTOM", ts: new Date(end - RANGE_MS[range]).toISOString(), te: new Date(end).toISOString() }).toString()}`);
	};
	const { data, error, loading, retry } = useApm<ServiceDetail>(url);
	const openRange = (errorsOnly: boolean) => {
		const end = Date.now();
		const href = inWorkspace(bucketTracesHref(service, end - RANGE_MS[range], RANGE_MS[range], errorsOnly));
		if (href) router.push(href);
	};
	// SHIELD: drill-down (E2) — a chart point opens the service's traces for exactly that bucket (failed ones on the error chart).
	const router = useRouter();
	const openBucket = (state: unknown, errorsOnly = false) => {
		const i = Number((state as { activeTooltipIndex?: number | string } | null)?.activeTooltipIndex);
		const p = Number.isInteger(i) ? data?.series?.[i] : undefined;
		if (!p) return;
		const href = inWorkspace(bucketTracesHref(service, p.at, (data?.bucketSec || 60) * 1000, errorsOnly));
		if (href) router.push(href);
	};
	const state: ChartState = error ? "error" : loading && !data ? "loading" : data && data.series.length ? "ready" : "empty";
	const period = range.toUpperCase();
	const serviceCost = useEntityCosts(data ? `${ENTITY_COST_API.engineering}?${entityCostQuery({ kind: "service", ids: [service], range })}` : null);
	const operationIds = useMemo(() => (data?.operations || []).map((o) => o.operation).filter(Boolean), [data]);
	const operationCosts = useEntityCosts(operationIds.length ? `${ENTITY_COST_API.engineering}?${entityCostQuery({ kind: "endpoint", ids: operationIds, range, service })}` : null);
	const bucketSec = data?.bucketSec || 60;
	const points = useMemo(
		() =>
			(data?.series || []).map((p) => ({
				label: time(p.at, range),
				rps: p.requests / bucketSec,
				errors: p.errorRate * 100,
				p50: p.p50,
				p95: p.p95,
				p99: p.p99,
			})),
		[data, range, bucketSec]
	);
	const totals = useMemo(() => {
		const s = data?.series || [];
		const requests = s.reduce((n, p) => n + p.requests, 0);
		const errors = s.reduce((n, p) => n + p.requests * p.errorRate, 0);
		return { rps: requests / (RANGE_MS[range] / 1000), errorRate: requests ? errors / requests : 0 };
	}, [data, range]);
	// SHIELD: APM — each deploy on the bucket it landed in.
	const markers = useMemo(() => {
		const series = data?.series || [];
		return (data?.deploys || []).flatMap((d) => {
			const i = series.findIndex((p, j) => d.at >= p.at && (j === series.length - 1 || d.at < series[j + 1].at));
			return i >= 0 ? [{ label: points[i]?.label, version: d.version }] : [];
		});
	}, [data, points]);
	const deployLines = markers.map((mk) => (
		<ReferenceLine key={`${mk.version}-${mk.label}`} x={mk.label} stroke="#8b5cf6" strokeDasharray="4 3" label={{ value: mk.version, position: "insideTopLeft", fontSize: 10, fill: "#8b5cf6" }} />
	));
	const histogram = (data?.histogram || []).map((b) => ({ label: fmtMs(b.fromMs), ok: b.requests - b.errors, failed: b.errors, from: b.fromMs, to: b.toMs }));
	const table = (rows: { label: string; v: string }[]) => (
		<table className="w-full text-xs">
			<tbody>
				{rows.map((r) => (
					<tr key={r.label} className="border-t border-stone-100 dark:border-stone-800">
						<td className="py-1">{r.label}</td>
						<td className="py-1 text-right tabular-nums">{r.v}</td>
					</tr>
				))}
			</tbody>
		</table>
	);
	const axis = { tick: { fontSize: 10 }, tickLine: false, axisLine: false } as const;

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<p className="text-xs text-stone-500 dark:text-stone-400">
					{fmtRate(totals.rps)} {m.APM_COL_RATE.toLowerCase()} · <span className={errorTone(totals.errorRate)}>{fmtPct(totals.errorRate, 2)}</span> {m.APM_COL_ERRORS.toLowerCase()}
					{data ? (
						<span className="ml-3 inline-flex items-center gap-1.5 align-middle">
							<span>{m.COST_SERVICE_LABEL}</span>
							<CostCell state={serviceCost.state} cost={serviceCost.report?.costs[service]} window={serviceCost.report?.window} />
						</span>
					) : null}
				</p>
				<RangePicker value={range} options={APM_RANGES} onChange={setRange} />
			</div>
			{data?.partial.length ? (
				<p role="status" className="text-xs text-amber-700 dark:text-amber-300">
					{m.APM_PARTIAL(data.partial.join(", "))}
				</p>
			) : null}
			<div className="grid gap-4 lg:grid-cols-3">
				<ChartFrame
					title={m.APM_CHART_REQUESTS}
					measure={m.APM_CHART_REQUESTS_MEASURE}
					period={period}
					scope={service}
					state={state}
					error={error}
					onRetry={retry}
					empty={m.APM_CHART_EMPTY}
					table={table(points.map((p) => ({ label: p.label, v: fmtRate(p.rps) })))}
				>
					<div className="h-40">
						<ResponsiveContainer width="100%" height="100%">
							<AreaChart data={points} margin={{ top: 4, right: 4, bottom: 0, left: -16 }} className="cursor-pointer" onClick={(st) => openBucket(st)}>
								<CartesianGrid vertical={false} strokeDasharray="3 3" className="stroke-stone-200 dark:stroke-stone-800" />
								<XAxis dataKey="label" {...axis} minTickGap={24} />
								<YAxis {...axis} width={40} />
								<Tooltip contentStyle={{ fontSize: 12 }} formatter={(v) => fmtRate(Number(v))} />
								{deployLines}
								<Area type="monotone" dataKey="rps" name={m.APM_COL_RATE} stroke="#0ea5e9" fill="#0ea5e9" fillOpacity={0.15} isAnimationActive={false} />
							</AreaChart>
						</ResponsiveContainer>
					</div>
				</ChartFrame>
				<ChartFrame
					title={m.APM_CHART_LATENCY}
					measure={m.APM_CHART_LATENCY_MEASURE}
					period={period}
					scope={service}
					state={state}
					error={error}
					onRetry={retry}
					empty={m.APM_CHART_EMPTY}
					table={table(points.map((p) => ({ label: p.label, v: `${fmtMs(p.p50)} / ${fmtMs(p.p95)} / ${fmtMs(p.p99)}` })))}
				>
					<div className="h-40">
						<ResponsiveContainer width="100%" height="100%">
							<LineChart data={points} margin={{ top: 4, right: 4, bottom: 0, left: -8 }} className="cursor-pointer" onClick={(st) => openBucket(st)}>
								<CartesianGrid vertical={false} strokeDasharray="3 3" className="stroke-stone-200 dark:stroke-stone-800" />
								<XAxis dataKey="label" {...axis} minTickGap={24} />
								<YAxis {...axis} width={48} tickFormatter={(v) => fmtMs(Number(v))} />
								<Tooltip contentStyle={{ fontSize: 12 }} formatter={(v) => fmtMs(Number(v))} />
								{deployLines}
								<Line type="monotone" dataKey="p50" name={m.APM_COL_P50} stroke="#10b981" dot={false} isAnimationActive={false} />
								<Line type="monotone" dataKey="p95" name={m.APM_COL_P95} stroke="#f59e0b" dot={false} isAnimationActive={false} />
								<Line type="monotone" dataKey="p99" name={m.APM_COL_P99} stroke="#f43f5e" dot={false} isAnimationActive={false} />
							</LineChart>
						</ResponsiveContainer>
					</div>
				</ChartFrame>
				<ChartFrame
					title={m.APM_CHART_ERRORS}
					measure={m.APM_CHART_ERRORS_MEASURE}
					period={period}
					scope={service}
					state={state}
					error={error}
					onRetry={retry}
					empty={m.APM_CHART_EMPTY}
					table={table(points.map((p) => ({ label: p.label, v: `${p.errors.toFixed(2)}%` })))}
				>
					<div className="h-40">
						<ResponsiveContainer width="100%" height="100%">
							<AreaChart data={points} margin={{ top: 4, right: 4, bottom: 0, left: -16 }} className="cursor-pointer" onClick={(st) => openBucket(st, true)}>
								<CartesianGrid vertical={false} strokeDasharray="3 3" className="stroke-stone-200 dark:stroke-stone-800" />
								<XAxis dataKey="label" {...axis} minTickGap={24} />
								<YAxis {...axis} width={40} unit="%" />
								<Tooltip contentStyle={{ fontSize: 12 }} formatter={(v) => `${Number(v).toFixed(2)}%`} />
								{deployLines}
								<Area type="monotone" dataKey="errors" name={m.APM_COL_ERRORS} stroke="#f43f5e" fill="#f43f5e" fillOpacity={0.15} isAnimationActive={false} />
							</AreaChart>
						</ResponsiveContainer>
					</div>
				</ChartFrame>
			</div>

			{data?.deploys?.length ? (
				<p className="text-xs text-violet-700 dark:text-violet-300" title={m.APM_DEPLOYS_HINT}>
					{m.APM_DEPLOYS(data.deploys.length)}: {data.deploys.map((d) => `${d.version} (${time(d.at, range)})`).join(", ")}
				</p>
			) : null}

			{data ? (
				<>
					<div className="grid gap-4 xl:grid-cols-3">
						<div className="xl:col-span-1">
							<ChartFrame
								title={m.APM_CHART_DISTRIBUTION}
								measure={m.APM_CHART_DISTRIBUTION_MEASURE}
								period={period}
								scope={service}
								state={histogram.length ? "ready" : "empty"}
								empty={m.APM_CHART_EMPTY}
								table={table(histogram.map((b) => ({ label: m.APM_DISTRIBUTION_BUCKET(fmtMs(b.from), fmtMs(b.to)), v: `${fmtCount(b.ok + b.failed)} (${fmtCount(b.failed)} ${m.APM_DISTRIBUTION_FAILED.toLowerCase()})` })))}
							>
								<div className="h-40">
									<ResponsiveContainer width="100%" height="100%">
										{/* SHIELD: drill-down (E2) — a latency bucket opens the service's traces over the range (failed ones from the red part); the explorer sorts them by duration. */}
										<BarChart data={histogram} margin={{ top: 4, right: 4, bottom: 0, left: -16 }}>
											<CartesianGrid vertical={false} strokeDasharray="3 3" className="stroke-stone-200 dark:stroke-stone-800" />
											<XAxis dataKey="label" {...axis} minTickGap={16} />
											<YAxis {...axis} width={40} />
											<Tooltip contentStyle={{ fontSize: 12 }} formatter={(v) => fmtCount(Number(v))} />
											<RBar dataKey="ok" stackId="a" name={m.APM_DISTRIBUTION_REQUESTS} fill="#0ea5e9" isAnimationActive={false} className="cursor-pointer" onClick={() => openRange(false)} />
											<RBar dataKey="failed" stackId="a" name={m.APM_DISTRIBUTION_FAILED} fill="#f43f5e" isAnimationActive={false} className="cursor-pointer" onClick={() => openRange(true)} />
										</BarChart>
									</ResponsiveContainer>
								</div>
							</ChartFrame>
						</div>
						<div className="xl:col-span-2">
							<Table
								title={m.APM_ERRORS_TITLE}
								empty={m.APM_ERRORS_EMPTY}
								head={[m.APM_COL_ERROR, m.APM_COL_COUNT, m.APM_COL_LAST_SEEN, m.APM_OPEN_TRACE]}
								rows={(data.errors || []).map((e) => [
									<div key="e" className="min-w-0">
										<div className="truncate font-medium text-stone-800 dark:text-stone-200" title={e.message}>
											{e.type ? `${e.type}: ` : ""}
											{e.message || m.APM_ERROR_NO_MESSAGE}
										</div>
										<div className="truncate font-mono text-[11px] text-stone-500 dark:text-stone-400" title={e.operation}>
											{e.operation}
										</div>
									</div>,
									fmtCount(e.count),
									e.lastSeen ? fmtAgo(e.lastSeen) : "—",
									e.spanId ? (
										<Link key="l" className="text-primary hover:underline" href={inWorkspace(logSpanHref({ spanId: e.spanId, traceId: e.traceId, from: typeof window !== "undefined" ? `${window.location.pathname}${window.location.search}` : null })) ?? ""}>
											{m.APM_OPEN_TRACE}
										</Link>
									) : (
										"—"
									),
								])}
							/>
						</div>
					</div>
					<Table
						title={m.APM_OPERATIONS}
						empty={m.APM_OPERATIONS_EMPTY}
						head={[m.APM_COL_OPERATION, m.APM_COL_RATE, m.APM_COL_ERRORS, m.APM_COL_P50, m.APM_COL_P95, m.APM_COL_P99, m.APM_COL_APDEX, m.APM_COL_TIME_SHARE, m.COST_COLUMN]}
						rows={data.operations.map((o) => [
							// SHIELD: drill-down — each operation opens its own traces over the page's range.
							operationHref(o.operation) ? (
								<Link key="o" className="font-mono text-xs text-primary hover:underline" title={o.operation} href={operationHref(o.operation)!}>
									{o.operation}
								</Link>
							) : (
								<span key="o" className="font-mono text-xs text-stone-800 dark:text-stone-200" title={o.operation}>
									{o.operation}
								</span>
							),
							fmtRate(o.perSecond),
							<span key="e" className={errorTone(o.errorRate)}>
								{fmtPct(o.errorRate, 2)}
							</span>,
							fmtMs(o.p50),
							fmtMs(o.p95),
							fmtMs(o.p99),
							<span key="a" title={m.APM_APDEX_HINT} className={`rounded-sm px-1.5 py-0.5 text-xs font-medium ${apdexTone(o.apdex)}`}>
								{o.apdex == null ? "—" : o.apdex.toFixed(2)}
							</span>,
							<Bar key="s" share={o.timeShare} />,
							<CostCell key="c" state={operationCosts.state} cost={operationCosts.report?.costs[o.operation]} window={operationCosts.report?.window} />,
						])}
					/>
					<div className="grid gap-4 xl:grid-cols-2">
						<Table
							title={m.APM_DATABASES}
							empty={m.APM_DATABASES_EMPTY}
							head={[m.APM_COL_STATEMENT, m.APM_COL_CALLS, m.APM_COL_ERRORS, m.APM_COL_P50, m.APM_COL_P95, m.APM_COL_P99, m.APM_COL_TIME_SHARE]}
							rows={dependencyCells(data.databases, true)}
						/>
						<Table
							title={m.APM_EXTERNALS}
							empty={m.APM_EXTERNALS_EMPTY}
							head={[m.APM_COL_TARGET, m.APM_COL_CALLS, m.APM_COL_ERRORS, m.APM_COL_P50, m.APM_COL_P95, m.APM_COL_P99, m.APM_COL_TIME_SHARE]}
							rows={dependencyCells(data.externals, false)}
						/>
					</div>
				</>
			) : null}
		</div>
	);
}
