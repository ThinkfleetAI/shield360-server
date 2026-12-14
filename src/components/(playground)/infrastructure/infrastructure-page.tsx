"use client";

/**
 * SHIELD: Telemetry → Infrastructure: the servers, containers and processes
 * an app runs on, from OpenTelemetry metrics (the collector's hostmetrics,
 * docker_stats and kubeletstats receivers, or the SDKs' opt-in system
 * metrics). Hosts and containers with their latest CPU, memory, disk and
 * network; the top consumers; and a metric over time beside the app's own
 * request rate, error rate and p95 latency on the same axis.
 */

import { useMemo, useState } from "react";
import { Server } from "lucide-react";
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import getMessage from "@/constants/messages";
import { formatDateTime } from "@/utils/date";
import { Empty, Failed, Forbidden, Loading, SELECT_CLASSES, useAlertsData } from "@/components/(playground)/alerts/parts";
import { INFRA_RANGES, type InfraEntity, type InfraOverview, type InfraRange, type InfraSeries } from "@/lib/infrastructure/shared";
import { SHARE_METRICS, type InfraMetric } from "@/lib/infrastructure/sql";
// SHIELD: infrastructure — a host opens its detail (Metrics, Logs, Traces, Events).
import EntityDetail, { useDetailTarget } from "./entity-detail";
import { SourceChips } from "./resource-sources";
// SHIELD: cost behind everything — each host's compute cost, read once for the list after it renders.
import CostCell from "@/components/(playground)/cost/cost-cell";
import { useEntityCosts } from "@/components/(playground)/cost/use-entity-costs";
import { ENTITY_COST_API, entityCostQuery } from "@/lib/platform/cost/entity-cost-shared";
import { cn } from "@/lib/utils";

const TONE = "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";
const COLORS = ["#0ea5e9", "#f59e0b", "#10b981", "#8b5cf6", "#ef4444"];

export const pct = (v: number | null | undefined) => (typeof v === "number" ? `${(v * 100).toLocaleString("en-US", { maximumFractionDigits: 1 })}%` : "—");
export const bytes = (v: number | null | undefined) => {
	if (typeof v !== "number") return "—";
	const units: [number, string][] = [[1e12, "TB"], [1e9, "GB"], [1e6, "MB"], [1e3, "KB"]];
	for (const [size, unit] of units) if (v >= size) return `${(v / size).toLocaleString("en-US", { maximumFractionDigits: 1 })} ${unit}`;
	return `${Math.round(v)} B`;
};
const rate = (v: number | null | undefined) => (typeof v === "number" ? `${bytes(v)}/s` : "—");

function Bar({ value }: { value: number | null | undefined }) {
	if (typeof value !== "number") return <span className="text-stone-400">—</span>;
	const tone = value >= 0.9 ? "bg-red-500" : value >= 0.75 ? "bg-amber-500" : "bg-emerald-500";
	return (
		<span className="flex items-center gap-2">
			<span className="h-1.5 w-16 overflow-hidden rounded-full bg-stone-100 dark:bg-stone-800" aria-hidden>
				<span className={`block h-full ${tone}`} style={{ width: `${Math.min(100, Math.max(0, value * 100))}%` }} />
			</span>
			<span className="tabular-nums">{pct(value)}</span>
		</span>
	);
}

function Table({ title, rows, columns, onOpen }: { title: string; rows: InfraEntity[]; columns: { label: string; cell: (e: InfraEntity) => React.ReactNode }[]; onOpen?: (name: string) => void }) {
	const m = getMessage();
	if (!rows.length) return null;
	return (
		<section className="space-y-2">
			<h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{title}</h2>
			<div className="overflow-x-auto rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900">
				<table className="w-full text-left text-sm">
					<thead className="border-b border-stone-200 text-xs text-stone-500 dark:border-stone-800 dark:text-stone-400">
						<tr>
							<th className="px-3 py-2 font-medium">{m.INFRA_COL_NAME}</th>
							<th className="px-3 py-2 font-medium">{m.INFRA_COL_SERVICES}</th>
							{columns.map((c) => (
								<th key={c.label} className="px-3 py-2 font-medium">
									{c.label}
								</th>
							))}
							<th className="px-3 py-2 font-medium">{m.INFRA_COL_LAST_SEEN}</th>
						</tr>
					</thead>
					<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
						{rows.map((e) => (
							<tr key={e.name}>
								<td className="px-3 py-2 font-medium text-stone-900 dark:text-stone-100">
									{onOpen ? (
										<button type="button" className="text-left text-primary hover:underline" onClick={() => onOpen(e.name)}>
											{e.name}
										</button>
									) : (
										e.name
									)}
									{/* SHIELD: resource merging — one row per machine: its other names, its sources, a name two machines share. */}
									{e.aliases?.length ? <p className="mt-0.5 break-all text-xs font-normal text-stone-500 dark:text-stone-400">{m.INFRA_ALIASES(e.aliases.join(", "))}</p> : null}
									{e.sources?.length ? (
										<div className="mt-1">
											<SourceChips sources={e.sources} />
										</div>
									) : null}
									{e.sharedName ? <p className="mt-0.5 text-xs font-normal text-amber-700 dark:text-amber-300">{m.INFRA_SHARED_NAME}</p> : null}
								</td>
								<td className="px-3 py-2 text-stone-600 dark:text-stone-300">{e.services.join(", ") || "—"}</td>
								{columns.map((c) => (
									<td key={c.label} className="px-3 py-2 text-stone-700 dark:text-stone-300">
										{c.cell(e)}
									</td>
								))}
								<td className="whitespace-nowrap px-3 py-2 text-stone-500 dark:text-stone-400">{e.lastSeen ? formatDateTime(e.lastSeen) : "—"}</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</section>
	);
}

const CHART_METRICS: InfraMetric[] = ["cpu", "memory", "disk", "container_cpu", "container_memory", "process_cpu", "process_memory", "event_loop"];

function SeriesChart({ range, service }: { range: InfraRange; service: string }) {
	const m = getMessage();
	const [metric, setMetric] = useState<InfraMetric>("cpu");
	const url = `/api/telemetry/infrastructure/series?metric=${metric}&range=${range}&app=1${service ? `&service=${encodeURIComponent(service)}` : ""}`;
	const [load, reload] = useAlertsData<InfraSeries>(url);
	const share = SHARE_METRICS.includes(metric);
	const data = useMemo(() => {
		if (load.state !== "ready") return [];
		const rows = new Map<number, Record<string, number | string | null>>();
		for (const p of load.data.points) {
			const row = rows.get(p.at) || { at: p.at };
			row[p.entity] = p.value;
			rows.set(p.at, row);
		}
		for (const a of load.data.app || []) {
			const row = rows.get(a.at) || { at: a.at };
			row.__errorRate = a.errorRate;
			row.__p95 = a.p95Ms;
			rows.set(a.at, row);
		}
		return Array.from(rows.values()).sort((a, b) => Number(a.at) - Number(b.at));
	}, [load]);
	const format = (v: number) => (share ? pct(v) : metric === "event_loop" ? `${Math.round(v * 1000)} ms` : bytes(v));
	const tick = (at: number) => formatDateTime(at, range === "7d" ? { dateStyle: "short" } : { timeStyle: "short" });
	return (
		<section className="space-y-3 rounded-lg border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.INFRA_CHART_TITLE}</h2>
				<select className={cn(SELECT_CLASSES, "w-auto")} value={metric} onChange={(e) => setMetric(e.target.value as InfraMetric)} aria-label={m.INFRA_RULE_FIELD_METRIC}>
					{CHART_METRICS.map((k) => (
						<option key={k} value={k}>
							{m.INFRA_METRIC_LABELS[k]}
						</option>
					))}
				</select>
			</div>
			{load.state === "loading" ? <Loading /> : null}
			{load.state === "forbidden" ? <Forbidden message={load.message} /> : null}
			{load.state === "error" ? <Failed message={load.message} onRetry={reload} /> : null}
			{load.state === "ready" && !data.length ? <Empty>{m.INFRA_CHART_EMPTY}</Empty> : null}
			{load.state === "ready" && data.length ? (
				<>
					<div className="h-56 w-full">
						<ResponsiveContainer width="100%" height="100%">
							{/* noDrill: each point is a raw metric sample (shown in the tooltip); there is nothing finer. */}
							<LineChart data={data} syncId="infra" margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
								<CartesianGrid strokeDasharray="3 3" className="stroke-stone-200 dark:stroke-stone-800" />
								<XAxis dataKey="at" type="number" domain={["dataMin", "dataMax"]} tickFormatter={tick} tick={{ fontSize: 11 }} />
								<YAxis tickFormatter={format} tick={{ fontSize: 11 }} width={64} />
								<Tooltip labelFormatter={(v) => formatDateTime(Number(v))} formatter={(v: number) => format(v)} />
								<Legend />
								{load.data.entities.map((e, i) => (
									<Line key={e} type="monotone" dataKey={e} stroke={COLORS[i % COLORS.length]} dot={false} connectNulls isAnimationActive={false} />
								))}
							</LineChart>
						</ResponsiveContainer>
					</div>
					{load.data.app ? (
						<div className="h-40 w-full" aria-label={m.INFRA_APP_CHART}>
							<ResponsiveContainer width="100%" height="100%">
								{/* noDrill: each point is a raw metric sample (shown in the tooltip); there is nothing finer. */}
								<LineChart data={data} syncId="infra" margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
									<CartesianGrid strokeDasharray="3 3" className="stroke-stone-200 dark:stroke-stone-800" />
									<XAxis dataKey="at" type="number" domain={["dataMin", "dataMax"]} tickFormatter={tick} tick={{ fontSize: 11 }} />
									<YAxis yAxisId="rate" tickFormatter={(v) => pct(v)} tick={{ fontSize: 11 }} width={64} />
									<YAxis yAxisId="ms" orientation="right" tick={{ fontSize: 11 }} width={56} unit=" ms" />
									<Tooltip labelFormatter={(v) => formatDateTime(Number(v))} />
									<Legend />
									<Line yAxisId="rate" type="monotone" dataKey="__errorRate" name={m.INFRA_APP_ERROR_RATE} stroke="#ef4444" dot={false} connectNulls isAnimationActive={false} />
									<Line yAxisId="ms" type="monotone" dataKey="__p95" name={m.INFRA_APP_P95} stroke="#8b5cf6" dot={false} connectNulls isAnimationActive={false} />
								</LineChart>
							</ResponsiveContainer>
						</div>
					) : (
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.INFRA_APP_NEEDS_SERVICE}</p>
					)}
				</>
			) : null}
		</section>
	);
}

function Top({ title, rows, format }: { title: string; rows: { name: string; value: number }[]; format: (v: number) => string }) {
	return (
		<div className="rounded-lg border border-stone-200 bg-white p-3 dark:border-stone-800 dark:bg-stone-900">
			<h3 className="mb-2 text-xs font-medium text-stone-500 dark:text-stone-400">{title}</h3>
			<ol className="space-y-1 text-sm">
				{rows.map((r) => (
					<li key={r.name} className="flex justify-between gap-2">
						<span className="truncate text-stone-800 dark:text-stone-200">{r.name}</span>
						<span className="tabular-nums text-stone-600 dark:text-stone-300">{format(r.value)}</span>
					</li>
				))}
				{!rows.length ? <li className="text-stone-400">—</li> : null}
			</ol>
		</div>
	);
}

export default function InfrastructurePage() {
	const m = getMessage();
	const { range: urlRange, setRange, open } = useDetailTarget();
	const range: InfraRange = urlRange || "1h";
	const [service, setService] = useState("");
	const [load, reload] = useAlertsData<InfraOverview>(`/api/telemetry/infrastructure?range=${range}${service ? `&service=${encodeURIComponent(service)}` : ""}`);
	const empty = load.state === "ready" && !load.data.hosts.length && !load.data.containers.length && !load.data.processes.length;
	const hostIds = load.state === "ready" ? load.data.hosts.map((h) => h.name).filter(Boolean) : [];
	const hostCosts = useEntityCosts(hostIds.length ? `${ENTITY_COST_API.engineering}?${entityCostQuery({ kind: "host", ids: hostIds, range })}` : null);
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.SIDEBAR_TELEMETRY}
				title={m.INFRA_TITLE}
				description={m.INFRA_DESCRIPTION}
				icon={<Server className="h-4 w-4" />}
				tone={TONE}
				actions={
					<div className="flex flex-wrap gap-2">
						<select className={cn(SELECT_CLASSES, "w-auto")} value={service} onChange={(e) => setService(e.target.value)} aria-label={m.INFRA_SERVICE_FILTER}>
							<option value="">{m.INFRA_ALL_SERVICES}</option>
							{(load.state === "ready" ? load.data.services : []).map((s) => (
								<option key={s} value={s}>
									{s}
								</option>
							))}
						</select>
						<select className={cn(SELECT_CLASSES, "w-auto")} value={range} onChange={(e) => setRange(e.target.value as InfraRange)} aria-label={m.UPTIME_RANGE_LABEL}>
							{INFRA_RANGES.map((r) => (
								<option key={r} value={r}>
									{m.INFRA_RANGE_LABELS[r]}
								</option>
							))}
						</select>
					</div>
				}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				{load.state === "loading" ? <Loading /> : null}
				{load.state === "forbidden" ? <Forbidden message={load.message} /> : null}
				{load.state === "error" ? <Failed message={load.message} onRetry={reload} /> : null}
				{empty ? <Empty>{m.INFRA_EMPTY}</Empty> : null}
				{load.state === "ready" && !empty ? (
					<>
						<div className="grid gap-3 sm:grid-cols-3">
							<Top title={m.INFRA_TOP_CPU} rows={load.data.top.cpu} format={pct} />
							<Top title={m.INFRA_TOP_MEMORY} rows={load.data.top.memory} format={pct} />
							<Top title={m.INFRA_TOP_CONTAINER_MEMORY} rows={load.data.top.containerMemory} format={bytes} />
						</div>
						<SeriesChart range={range} service={service} />
						<Table
							title={m.INFRA_HOSTS}
							rows={load.data.hosts}
							onOpen={(name) => open({ kind: "host", name })}
							columns={[
								{ label: m.INFRA_COL_CPU, cell: (e) => <Bar value={e.cpu} /> },
								{ label: m.INFRA_COL_MEMORY, cell: (e) => <Bar value={e.memory} /> },
								{ label: m.INFRA_COL_DISK, cell: (e) => <Bar value={e.disk} /> },
								{ label: m.INFRA_COL_NETWORK, cell: (e) => `${rate(e.receiveBps)} ↓ · ${rate(e.transmitBps)} ↑` },
								{ label: m.COST_COLUMN, cell: (e) => <CostCell state={hostCosts.state} cost={hostCosts.report?.costs[e.name]} window={hostCosts.report?.window} /> },
							]}
						/>
						<Table
							title={m.INFRA_CONTAINERS}
							rows={load.data.containers}
							columns={[
								{ label: m.INFRA_COL_CPU, cell: (e) => <Bar value={e.cpu} /> },
								{ label: m.INFRA_COL_MEMORY_USED, cell: (e) => bytes(e.memoryBytes) },
							]}
						/>
						<Table
							title={m.INFRA_PROCESSES}
							rows={load.data.processes}
							columns={[
								{ label: m.INFRA_COL_CPU, cell: (e) => <Bar value={e.cpu} /> },
								{ label: m.INFRA_COL_MEMORY_USED, cell: (e) => bytes(e.memoryBytes) },
								{ label: m.INFRA_COL_EVENT_LOOP, cell: (e) => (typeof e.eventLoopSeconds === "number" ? `${Math.round(e.eventLoopSeconds * 1000)} ms` : "—") },
							]}
						/>
					</>
				) : null}
			</section>
			<EntityDetail pageRange={range} />
		</div>
	);
}
