"use client";

// SHIELD: external APIs — one host in a side panel: calls, errors and latency
// over time, its endpoints, status codes, calling services (with their share
// of the estimated cost) and the slowest failing and successful calls, each
// opening its trace.

import { useRouter } from "next/navigation";
import { LOGS_TRACES_PATH } from "@/lib/platform/logs/links";
import { useMemo } from "react";
import Link from "next/link";
import { Area, AreaChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import ChartFrame, { type ChartState } from "@/components/charts/chart-frame";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import getMessage from "@/constants/messages";
import type { ApmRange } from "@/lib/apm/shared";
import type { ExternalApiDetail } from "@/lib/external-apis/shared";
import { logSpanHref } from "@/lib/platform/logs/links";
import { useApm } from "../apm/use-apm";
import { errorTone, fmtAgo, fmtCount, fmtMs, fmtPct } from "../apm/format";
import CostCell from "./cost-cell";

const time = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
const axis = { tick: { fontSize: 10 }, tickLine: false, axisLine: false } as const;

function Section({ title, empty, head, rows }: { title: string; empty: string; head: string[]; rows: React.ReactNode[][] }) {
	return (
		<section className="flex flex-col gap-2">
			<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{title}</h3>
			{rows.length ? (
				<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
					<table className="w-full text-xs">
						<thead className="bg-stone-50 dark:bg-stone-900">
							<tr>
								{head.map((h, i) => (
									<th key={h} scope="col" className={`px-2 py-1.5 font-medium text-stone-500 dark:text-stone-400 ${i === 0 ? "text-left" : "text-right"}`}>
										{h}
									</th>
								))}
							</tr>
						</thead>
						<tbody>
							{rows.map((cells, r) => (
								<tr key={r} className="border-t border-stone-100 dark:border-stone-800">
									{cells.map((c, i) => (
										<td key={i} className={`px-2 py-1.5 ${i === 0 ? "max-w-xs truncate text-left" : "text-right tabular-nums"}`}>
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

export default function HostDetail({ host, range, service, onClose }: { host: string | null; range: ApmRange; service: string | null; onClose: () => void }) {
	const m = getMessage();
	const url = host ? `/api/telemetry/external-apis/detail?host=${encodeURIComponent(host)}&range=${range}${service ? `&service=${encodeURIComponent(service)}` : ""}` : null;
	const { data, error, loading, retry } = useApm<ExternalApiDetail>(url);
	const state: ChartState = error ? "error" : loading && !data ? "loading" : data?.series.length ? "ready" : "empty";
	const points = useMemo(() => (data?.series || []).map((p) => ({ label: time(p.at), calls: p.calls, errors: p.errors, p50: p.p50, p95: p.p95, p99: p.p99 })), [data]);
	const totals = useMemo(() => {
		const calls = (data?.callers || []).reduce((n, c) => n + c.calls, 0);
		const errors = (data?.callers || []).reduce((n, c) => n + c.errors, 0);
		return { calls, errorRate: calls ? errors / calls : 0 };
	}, [data]);
	const statusTotal = (data?.statusCodes || []).reduce((n, s) => n + s.calls, 0);
	// SHIELD: drill-down (drill3) — a point opens the calls to this host in its bucket (from the caller chosen, when one is).
	const router = useRouter();
	const openBucket = (state: unknown) => {
		const i = Number((state as { activeTooltipIndex?: number | string } | null)?.activeTooltipIndex);
		const series = data?.series || [];
		const p = Number.isInteger(i) ? series[i] : undefined;
		if (!p || !host) return;
		const next = series[i + 1]?.at ?? p.at + (i > 0 ? p.at - series[i - 1].at : 60_000);
		const q = new URLSearchParams({ q: host, tr: "CUSTOM", ts: new Date(p.at).toISOString(), te: new Date(next).toISOString() });
		if (service) q.set("services", service);
		router.push(`${LOGS_TRACES_PATH}?${q.toString()}`);
	};
	const period = range.toUpperCase();
	const scope = host || "";
	const from = typeof window !== "undefined" ? `${window.location.pathname}${window.location.search}` : null;
	const showCost = data?.costs !== "denied";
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

	return (
		<Sheet open={!!host} onOpenChange={(open) => (!open ? onClose() : undefined)}>
			<SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
				<SheetHeader>
					<SheetTitle className="break-all">{host}</SheetTitle>
					<SheetDescription>{data ? m.EXTERNAL_API_DETAIL_DESCRIPTION(fmtCount(totals.calls), fmtPct(totals.errorRate, 2)) : m.CHART_LOADING}</SheetDescription>
				</SheetHeader>
				<div className="mt-4 flex flex-col gap-5">
					{data?.partial.length ? (
						<p role="status" className="text-xs text-amber-700 dark:text-amber-300">
							{m.APM_PARTIAL(data.partial.join(", "))}
						</p>
					) : null}
					{showCost && data ? (
						<div className="flex items-center justify-between rounded-md border border-stone-200 px-3 py-2 dark:border-stone-800">
							<span className="text-xs font-medium text-stone-600 dark:text-stone-300">{m.EXTERNAL_API_COL_COST}</span>
							<CostCell cost={data.cost} />
						</div>
					) : null}
					<div className="grid gap-3">
						<ChartFrame title={m.EXTERNAL_API_CHART_CALLS} measure={m.EXTERNAL_API_CHART_CALLS_MEASURE} period={period} scope={scope} state={state} error={error} onRetry={retry} empty={m.EXTERNAL_API_CHART_EMPTY} table={table(points.map((p) => ({ label: p.label, v: fmtCount(p.calls) })))}>
							<div className="h-32">
								<ResponsiveContainer width="100%" height="100%">
									<AreaChart data={points} margin={{ top: 4, right: 4, bottom: 0, left: -16 }} className="cursor-pointer" onClick={openBucket}>
										<CartesianGrid vertical={false} strokeDasharray="3 3" className="stroke-stone-200 dark:stroke-stone-800" />
										<XAxis dataKey="label" {...axis} minTickGap={24} />
										<YAxis {...axis} width={40} />
										<Tooltip contentStyle={{ fontSize: 12 }} formatter={(v) => fmtCount(Number(v))} />
										<Area type="monotone" dataKey="calls" name={m.EXTERNAL_API_COL_CALLS} stroke="#0ea5e9" fill="#0ea5e9" fillOpacity={0.15} isAnimationActive={false} />
										<Area type="monotone" dataKey="errors" name={m.EXTERNAL_API_CHART_ERRORS} stroke="#f43f5e" fill="#f43f5e" fillOpacity={0.2} isAnimationActive={false} />
									</AreaChart>
								</ResponsiveContainer>
							</div>
						</ChartFrame>
						<ChartFrame
							title={m.EXTERNAL_API_CHART_LATENCY}
							measure={m.EXTERNAL_API_CHART_LATENCY_MEASURE}
							period={period}
							scope={scope}
							state={state}
							error={error}
							onRetry={retry}
							empty={m.EXTERNAL_API_CHART_EMPTY}
							table={table(points.map((p) => ({ label: p.label, v: `${fmtMs(p.p50)} / ${fmtMs(p.p95)} / ${fmtMs(p.p99)}` })))}
						>
							<div className="h-32">
								<ResponsiveContainer width="100%" height="100%">
									<LineChart data={points} margin={{ top: 4, right: 4, bottom: 0, left: -8 }} className="cursor-pointer" onClick={openBucket}>
										<CartesianGrid vertical={false} strokeDasharray="3 3" className="stroke-stone-200 dark:stroke-stone-800" />
										<XAxis dataKey="label" {...axis} minTickGap={24} />
										<YAxis {...axis} width={48} tickFormatter={(v) => fmtMs(Number(v))} />
										<Tooltip contentStyle={{ fontSize: 12 }} formatter={(v) => fmtMs(Number(v))} />
										<Line type="monotone" dataKey="p50" name={m.APM_COL_P50} stroke="#10b981" dot={false} isAnimationActive={false} />
										<Line type="monotone" dataKey="p95" name={m.APM_COL_P95} stroke="#f59e0b" dot={false} isAnimationActive={false} />
										<Line type="monotone" dataKey="p99" name={m.APM_COL_P99} stroke="#f43f5e" dot={false} isAnimationActive={false} />
									</LineChart>
								</ResponsiveContainer>
							</div>
						</ChartFrame>
					</div>
					{data ? (
						<>
							<Section
								title={m.EXTERNAL_API_ENDPOINTS}
								empty={m.EXTERNAL_API_ENDPOINTS_EMPTY}
								head={[m.EXTERNAL_API_COL_ENDPOINT, m.EXTERNAL_API_COL_CALLS, m.APM_COL_ERRORS, m.APM_COL_P50, m.APM_COL_P95]}
								rows={data.endpoints.map((e) => [
									<span key="e" className="font-mono" title={e.endpoint}>
										{e.endpoint}
									</span>,
									fmtCount(e.calls),
									<span key="r" className={errorTone(e.errorRate)}>
										{fmtPct(e.errorRate, 2)}
									</span>,
									fmtMs(e.p50),
									fmtMs(e.p95),
								])}
							/>
							<div className="grid gap-4 sm:grid-cols-2">
								<Section
									title={m.EXTERNAL_API_STATUS_TITLE}
									empty={m.EXTERNAL_API_STATUS_EMPTY}
									head={[m.EXTERNAL_API_COL_STATUS_CODE, m.EXTERNAL_API_COL_CALLS]}
									rows={data.statusCodes.map((s) => [
										<span key="s" className={Number(s.code) >= 400 ? "font-medium text-rose-600 dark:text-rose-400" : "font-medium"}>
											{s.code}
										</span>,
										`${fmtCount(s.calls)} (${fmtPct(statusTotal ? s.calls / statusTotal : 0, 0)})`,
									])}
								/>
								<Section
									title={m.EXTERNAL_API_CALLERS_TITLE}
									empty={m.EXTERNAL_API_CALLERS_EMPTY}
									head={showCost ? [m.APM_COL_SERVICE, m.EXTERNAL_API_COL_CALLS, m.APM_COL_ERRORS, m.EXTERNAL_API_COL_COST] : [m.APM_COL_SERVICE, m.EXTERNAL_API_COL_CALLS, m.APM_COL_ERRORS]}
									rows={data.callers.map((c) => [
										c.service,
										fmtCount(c.calls),
										<span key="r" className={errorTone(c.errorRate)}>
											{fmtPct(c.errorRate, 2)}
										</span>,
										...(showCost ? [<CostCell key="c" cost={c.cost} />] : []),
									])}
								/>
							</div>
							<Section
								title={m.EXTERNAL_API_SAMPLES_TITLE}
								empty={m.EXTERNAL_API_SAMPLES_EMPTY}
								head={[m.EXTERNAL_API_COL_ENDPOINT, m.APM_COL_SERVICE, m.EXTERNAL_API_COL_STATUS_CODE, m.EXTERNAL_API_COL_DURATION, m.EXTERNAL_API_COL_WHEN, m.EXTERNAL_API_OPEN_TRACE]}
								rows={data.samples.map((s) => [
									<span key="e" className="font-mono" title={s.endpoint}>
										{s.endpoint}
									</span>,
									s.service,
									<span key="s" className={s.error ? "font-medium text-rose-600 dark:text-rose-400" : ""}>
										{s.status || (s.error ? m.EXTERNAL_API_FAILED : m.EXTERNAL_API_OK)}
									</span>,
									fmtMs(s.durationMs),
									fmtAgo(s.at),
									s.spanId ? (
										<Link key="t" className="text-primary hover:underline" href={logSpanHref({ spanId: s.spanId, traceId: s.traceId, from })}>
											{m.EXTERNAL_API_OPEN_TRACE}
										</Link>
									) : (
										"—"
									),
								])}
							/>
						</>
					) : null}
				</div>
			</SheetContent>
		</Sheet>
	);
}
