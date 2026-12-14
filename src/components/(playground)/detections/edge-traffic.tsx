"use client";

/**
 * SHIELD: Shield360 Edge traffic on Detections → Runtime events → Traffic:
 * requests through Edge, what Edge answered itself, status classes and
 * latency split between the app and Edge, per route, app and host. Read from
 * Edge's own request spans (lib/security/edge-traffic). Presentation only.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import ChartFrame, { type ChartState } from "@/components/charts/chart-frame";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { WAF_EVENTS_PATH } from "@/lib/security/waf-rasp-links";
import { Empty, Loading, MUTED, when } from "@/components/(playground)/command/command-parts";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import getMessage from "@/constants/messages";
import { appTracesHref } from "@/lib/platform/spend/app-cost-shared";
import { EDGE_SERVICE, type EdgeTrafficAnswer } from "@/lib/security/edge-traffic/shared";
import { cn } from "@/lib/utils";
import { getRequestHeaders } from "@/utils/api";
import { DETECTION_WINDOWS, type DetectionWindow } from "./use-detections";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";

const SERIES_COLORS: Record<string, string> = { answered: "#10b981", "2xx": "#38bdf8", "3xx": "#a78bfa", "4xx": "#f59e0b", "5xx": "#f43f5e" };
const SERIES_ORDER = ["answered", "2xx", "3xx", "4xx", "5xx"];

type Load = { state: "idle" | "loading" | "ok" | "denied" | "error"; data: EdgeTrafficAnswer | null; error?: string };

function useEdgeTraffic(period: DetectionWindow, filters: Record<string, string>, projectId: string | null) {
	const [load, setLoad] = useState<Load>({ state: "idle", data: null });
	const seq = useRef(0);
	const key = JSON.stringify(filters);
	const run = useCallback(async () => {
		if (!projectId) return;
		const mine = ++seq.current;
		const end = new Date();
		const params = new URLSearchParams({ start: new Date(end.getTime() - DETECTION_WINDOWS[period]).toISOString(), end: end.toISOString() });
		for (const [k, v] of Object.entries(JSON.parse(key) as Record<string, string>)) if (v) params.set(k, v);
		setLoad((prev) => ({ state: "loading", data: prev.data }));
		let next: Load;
		try {
			const res = await fetch(`/api/app-security/edge-traffic?${params.toString()}`, { headers: getRequestHeaders(), cache: "no-store" });
			let json: { data?: EdgeTrafficAnswer; err?: string } = {};
			try {
				json = (await res.json()) as typeof json;
			} catch {
				json = {};
			}
			if (res.status === 401 || res.status === 403) next = { state: "denied", data: null, error: json.err };
			else if (!res.ok || !json.data) next = { state: "error", data: null, error: json.err };
			else next = { state: "ok", data: json.data };
		} catch {
			next = { state: "error", data: null };
		}
		if (mine === seq.current) setLoad(next);
	}, [period, key, projectId]);
	useEffect(() => {
		void run();
	}, [run]);
	return { ...load, reload: run };
}

function Kpi({ label, value, hint, tone }: { label: string; value: string; hint: string; tone?: string }) {
	return (
		<div title={hint} className="flex min-w-34 flex-1 flex-col gap-0.5 rounded-md border border-stone-200 px-3 py-2 dark:border-stone-800">
			<span className="text-xs text-stone-500 dark:text-stone-400">{label}</span>
			<span className={cn("text-xl font-semibold tabular-nums", tone)}>{value}</span>
		</div>
	);
}

const pct = (part: number, whole: number) => (whole ? ` (${((part / whole) * 100).toFixed(part / whole < 0.01 ? 2 : 1)}%)` : "");

export default function EdgeTraffic({
	period,
	filters,
	projectId,
	onRoute,
}: {
	period: DetectionWindow;
	filters: Record<string, string>;
	projectId: string | null;
	onRoute: (route: string) => void;
}) {
	// SHIELD: workspace isolation — links to another workspace's pages go through the gate.
	const inWorkspace = useWorkspaceHref();
	const router = useRouter();
	const m = getMessage();
	const load = useEdgeTraffic(period, filters, projectId);
	const d = load.data;
	const ms = m.EDGE_TRAFFIC_MS;
	const h = m.EDGE_TRAFFIC_KPI_HINTS;
	const pivot = useMemo(() => {
		const byAt = new Map<string, Record<string, string | number>>();
		const keys = new Set<string>();
		for (const b of d?.series ?? []) {
			keys.add(b.key);
			const row = byAt.get(b.at) ?? { at: b.at };
			row[b.key] = (Number(row[b.key]) || 0) + b.count;
			byAt.set(b.at, row);
		}
		return { keys: SERIES_ORDER.filter((k) => keys.has(k)), rows: Array.from(byAt.values()).sort((a, b) => String(a.at).localeCompare(String(b.at))) };
	}, [d]);

	if (load.state === "denied") return <Empty text={load.error || m.RUNTIME_EVENTS_DENIED} />;
	if (load.state === "error" && !d)
		return (
			<div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
				{load.error || m.EDGE_TRAFFIC_LOAD_FAILED}
				<Button size="sm" variant="outline" onClick={() => void load.reload()}>
					{m.COMMAND_VIEW_RETRY}
				</Button>
			</div>
		);
	if (!d) return <Loading />;
	if (!d.totals.requests)
		return (
			<div className="flex flex-col gap-1">
				<Empty text={m.EDGE_TRAFFIC_EMPTY} />
				<p className={MUTED}>{m.EDGE_TRAFFIC_EMPTY_HINT}</p>
			</div>
		);

	const t = d.totals;
	const state: ChartState = load.state === "loading" && !d ? "loading" : pivot.rows.length ? "ready" : "empty";
	const newer = t.upstreamP95Ms === 0;
	return (
		<div className="flex flex-col gap-4" data-testid="edge-traffic">
			<section aria-label={m.EDGE_REPORT_KPIS} className="flex flex-wrap gap-2">
				<Kpi label={m.EDGE_TRAFFIC_KPI_REQUESTS} value={t.requests.toLocaleString()} hint={h.requests} />
				<Kpi label={m.EDGE_TRAFFIC_KPI_ANSWERED} value={`${t.answered.toLocaleString()}${pct(t.answered, t.requests)}`} hint={h.answered} tone="text-emerald-700 dark:text-emerald-400" />
				<Kpi label={m.EDGE_TRAFFIC_KPI_CLIENT_ERRORS} value={`${t.byStatus["4xx"].toLocaleString()}${pct(t.byStatus["4xx"], t.requests)}`} hint={h.clientErrors} tone="text-amber-700 dark:text-amber-400" />
				<Kpi label={m.EDGE_TRAFFIC_KPI_ERRORS} value={`${t.byStatus["5xx"].toLocaleString()}${pct(t.byStatus["5xx"], t.requests)}`} hint={h.errors} tone="text-rose-700 dark:text-rose-400" />
				<Kpi label={m.EDGE_TRAFFIC_KPI_P95} value={ms(t.p95Ms)} hint={`${h.p95} p50 ${ms(t.p50Ms)}, p99 ${ms(t.p99Ms)}.`} />
				<Kpi label={m.EDGE_TRAFFIC_KPI_EDGE} value={newer ? "—" : ms(t.edgeP95Ms)} hint={h.edge} />
				<Kpi label={m.EDGE_TRAFFIC_KPI_CLIENTS} value={t.clients.toLocaleString()} hint={h.clients} />
			</section>
			<div className="flex flex-wrap items-center gap-2">
				{newer ? <p className={MUTED}>{m.EDGE_TRAFFIC_NEEDS_NEWER}</p> : null}
				<Button size="sm" variant="outline" className="ml-auto" asChild>
					<Link href={inWorkspace(appTracesHref(EDGE_SERVICE)) ?? ""}>{m.EDGE_TRAFFIC_OPEN_TRACES}</Link>
				</Button>
			</div>
			<ChartFrame
				title={m.EDGE_TRAFFIC_CHART_TITLE}
				measure={m.EDGE_TRAFFIC_CHART_MEASURE}
				period={m.DETECTIONS_WINDOW_LABELS[period]}
				scope={m.RUNTIME_CHART_SCOPE}
				state={state}
				error={m.EDGE_TRAFFIC_LOAD_FAILED}
				onRetry={() => void load.reload()}
				empty={m.EDGE_TRAFFIC_EMPTY}
				table={
					<div className="max-h-48 overflow-auto">
						<table className="w-full text-xs">
							<thead>
								<tr className="text-left text-stone-500">
									<th className="py-1 pr-2 font-medium">{m.OBSERVABILITY_TIME}</th>
									{pivot.keys.map((k) => (
										<th key={k} className="py-1 pr-2 text-right font-medium">
											{m.EDGE_TRAFFIC_SERIES_LABELS[k] ?? k}
										</th>
									))}
								</tr>
							</thead>
							<tbody>
								{pivot.rows.map((r) => (
									<tr key={String(r.at)} className="border-t border-stone-100 dark:border-stone-800">
										<td className="py-1 pr-2 font-mono">{String(r.at)}</td>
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
						<BarChart
							data={pivot.rows}
							margin={{ top: 4, right: 4, bottom: 0, left: -16 }}
							barCategoryGap={1}
							className="cursor-pointer"
							onClick={(state) => {
								// SHIELD: drill-down (drill3) — a bar opens Edge's events for exactly its time.
								const i = Number((state as { activeTooltipIndex?: number | string } | null)?.activeTooltipIndex);
								const row = Number.isInteger(i) ? pivot.rows[i] : undefined;
								if (!row) return;
								const t = (v: unknown) => Date.parse(String(v).includes("T") ? String(v) : `${String(v).replace(" ", "T")}Z`);
								const start = t(row.at);
								const nextAt = pivot.rows[i + 1] ? t(pivot.rows[i + 1].at) : NaN;
								const end = Number.isFinite(nextAt) && nextAt > start ? nextAt : start + 60_000;
								if (Number.isFinite(start)) router.push(`${WAF_EVENTS_PATH}?${new URLSearchParams({ from: new Date(start).toISOString(), to: new Date(end).toISOString() }).toString()}`);
							}}
						>
							<CartesianGrid vertical={false} strokeDasharray="3 3" className="stroke-stone-200 dark:stroke-stone-800" />
							<XAxis dataKey="at" tick={{ fontSize: 10 }} tickLine={false} axisLine={false} minTickGap={32} tickFormatter={(v: string) => when(v)} />
							<YAxis tick={{ fontSize: 10 }} tickLine={false} axisLine={false} allowDecimals={false} width={40} />
							<Tooltip cursor={{ fillOpacity: 0.08 }} contentStyle={{ fontSize: 12 }} labelFormatter={(v: string) => when(v)} />
							{pivot.keys.map((k) => (
								<Bar key={k} dataKey={k} name={m.EDGE_TRAFFIC_SERIES_LABELS[k] ?? k} stackId="t" fill={SERIES_COLORS[k]} isAnimationActive={false} />
							))}
						</BarChart>
					</ResponsiveContainer>
				</div>
			</ChartFrame>

			<section aria-label={m.EDGE_TRAFFIC_ROUTES} className="flex flex-col gap-2">
				<h3 className="text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.EDGE_TRAFFIC_ROUTES}</h3>
				<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
					<Table className="text-xs">
						<TableHeader>
							<TableRow>
								{(["route", "app", "requests", "answered", "e4", "e5", "p50", "p95", "up95", "edge95", "last"] as const).map((c) => (
									<TableHead key={c} className={["route", "app", "last"].includes(c) ? "" : "text-right"}>
										{m.EDGE_TRAFFIC_COL[c]}
									</TableHead>
								))}
							</TableRow>
						</TableHeader>
						<TableBody>
							{d.routes.map((r) => (
								<TableRow key={`${r.route}:${r.app}`} data-testid="edge-traffic-route">
									<TableCell>
										{r.route ? (
											<button type="button" className="font-medium text-sky-700 hover:underline dark:text-sky-400" title={m.EDGE_TRAFFIC_OPEN_EVENTS(r.route)} onClick={() => onRoute(r.route)}>
												{r.route}
											</button>
										) : (
											"—"
										)}
									</TableCell>
									<TableCell>{r.app || "—"}</TableCell>
									<TableCell className="text-right tabular-nums">{r.requests.toLocaleString()}</TableCell>
									<TableCell className="text-right tabular-nums">{r.answered.toLocaleString()}</TableCell>
									<TableCell className="text-right tabular-nums">{r.errors4xx.toLocaleString()}</TableCell>
									<TableCell className={cn("text-right tabular-nums", r.errors5xx && "text-rose-700 dark:text-rose-400")}>{r.errors5xx.toLocaleString()}</TableCell>
									<TableCell className="text-right tabular-nums">{ms(r.p50Ms)}</TableCell>
									<TableCell className="text-right tabular-nums">{ms(r.p95Ms)}</TableCell>
									<TableCell className="text-right tabular-nums">{r.upstreamP95Ms ? ms(r.upstreamP95Ms) : "—"}</TableCell>
									<TableCell className="text-right tabular-nums">{r.upstreamP95Ms ? ms(r.edgeP95Ms) : "—"}</TableCell>
									<TableCell className="whitespace-nowrap">{r.last ? when(r.last) : "—"}</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				</div>
			</section>

			<div className="grid gap-3 md:grid-cols-3">
				<section aria-label={m.EDGE_TRAFFIC_HOSTS} className="rounded-md border border-stone-200 p-3 dark:border-stone-800">
					<h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.EDGE_TRAFFIC_HOSTS}</h3>
					<table className="w-full text-xs">
						<thead>
							<tr className="text-left text-stone-500">
								<th className="py-1 font-medium">{m.EDGE_TRAFFIC_COL.host}</th>
								<th className="py-1 text-right font-medium">{m.EDGE_TRAFFIC_COL.requests}</th>
								<th className="py-1 text-right font-medium">{m.EDGE_TRAFFIC_COL.e5}</th>
								<th className="py-1 text-right font-medium">{m.EDGE_TRAFFIC_COL.p95}</th>
							</tr>
						</thead>
						<tbody>
							{d.hosts.map((x) => (
								<tr key={x.host} className="border-t border-stone-100 dark:border-stone-800">
									<td className="max-w-40 truncate py-1" title={x.host}>
										{x.host}
									</td>
									<td className="py-1 text-right tabular-nums">{x.requests.toLocaleString()}</td>
									<td className="py-1 text-right tabular-nums">{x.errors5xx.toLocaleString()}</td>
									<td className="py-1 text-right tabular-nums">{ms(x.p95Ms)}</td>
								</tr>
							))}
						</tbody>
					</table>
				</section>
				{(
					[
						[m.EDGE_TRAFFIC_PATHS, d.paths, (v: string) => v],
						[m.EDGE_TRAFFIC_KINDS, d.clientKinds, (v: string) => m.EDGE_REPORT_KIND_LABELS[v] ?? v],
					] as const
				).map(([title, items, label]) => (
					<section key={title} aria-label={title} className="rounded-md border border-stone-200 p-3 dark:border-stone-800">
						<h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{title}</h3>
						{items.length === 0 ? (
							<p className={MUTED}>{m.EDGE_REPORT_NONE}</p>
						) : (
							<ul className="flex flex-col gap-1 text-xs">
								{items.map((i) => (
									<li key={i.value} className="flex justify-between gap-2">
										<span className="truncate font-mono">{label(i.value)}</span>
										<span className="tabular-nums">{i.count.toLocaleString()}</span>
									</li>
								))}
							</ul>
						)}
					</section>
				))}
			</div>
		</div>
	);
}
