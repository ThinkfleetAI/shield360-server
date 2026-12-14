"use client";
import type { JSX } from "react";

// SHIELD: APM — the service map. Services left to right by who calls whom,
// with the databases and other hosts they call on the right. A node shows its
// requests per second, error rate and p95; an edge its calls per second and
// error rate, thicker the busier, red above 5% errors. Selecting a node keeps
// its edges and neighbours lit; a service links to its app page. The table
// view lists every edge.
//
// SHIELD: service map from the host — edges the controller saw as open
// connections (and no trace) are dashed and show connections, not requests;
// a service seen only that way says it has no SDK and links to its setup.
//
// SHIELD: problems — on the Service map tab (`panel`), a node's outline comes
// from the open problems (red: a root cause, amber: in a problem) and
// selecting a node opens a details panel beside the map: its numbers, who
// calls it and what it calls, the open problems it is in, and a link to the
// full service page.

import { useMemo, useState } from "react";
import Link from "next/link";
import ChartFrame, { type ChartState } from "@/components/charts/chart-frame";
import getMessage from "@/constants/messages";
import { MAP_RANGES, layoutMap, type ApmRange, type MapEdge, type MapNode, type ServiceMap as ServiceMapData } from "@/lib/apm/shared";
import { sdkSetupPage } from "@/lib/apm/ebpf-map";
import { docsPageUrl } from "@/constants/documentation-links";
import RangePicker from "./range-picker";
import { useApm } from "./use-apm";
import { fmtCount, fmtMs, fmtPct, fmtRate } from "./format";
import { useMapZoom, ZoomControls } from "@/components/common/map-zoom";
import type { ProblemList } from "@/lib/problems/shared";
import { appTracesHref } from "@/lib/platform/spend/app-cost-shared";

const NODE_W = 172;
const NODE_H = 56;
const PAD = 24;

const edgeColor = (e: MapEdge) => (e.errorRate > 0.05 ? "#f43f5e" : e.errorRate > 0.01 ? "#f59e0b" : "#94a3b8");
const nodeBorder = (n: MapNode) =>
	n.kind !== "service" ? "#a8a29e" : (n.errorRate ?? 0) > 0.05 ? "#f43f5e" : (n.errorRate ?? 0) > 0.01 ? "#f59e0b" : "#10b981";

export type NodeHealth = "root" | "affected" | "ok";
/** SHIELD: problems — a node's state from the open problems: a root cause, in a problem, or neither. */
export function healthOf(id: string, problems: ProblemList | null): NodeHealth {
	const open = (problems?.items || []).filter((p) => p.status === "open");
	if (open.some((p) => p.rootNode === id)) return "root";
	return open.some((p) => p.affectedNodes?.includes(id)) ? "affected" : "ok";
}
const HEALTH_BORDER: Record<NodeHealth, string> = { root: "#e11d48", affected: "#f59e0b", ok: "#a8a29e" };

export function edgeWidth(perSecond: number): number {
	return Math.min(8, 1 + Math.log10(1 + perSecond * 10) * 2);
}

/** An edge only the host's connections saw: no trace backs it. */
export const hostOnly = (e: MapEdge) => Boolean(e.sources?.length) && !e.sources!.includes("traces");

/** Which sources saw an edge, as one label key. */
export function seenBy(e: MapEdge): "traces" | "ebpf" | "both" {
	const s = e.sources ?? ["traces"];
	return s.includes("traces") && s.includes("ebpf") ? "both" : s.includes("ebpf") ? "ebpf" : "traces";
}

const nodeLabel = (n: MapNode | undefined) => (!n ? "" : n.public ? getMessage().APM_MAP_PUBLIC(n.label) : n.label);
const edgeText = (e: MapEdge) =>
	hostOnly(e) ? getMessage().APM_MAP_CONNECTIONS(e.connections ?? 0) : `${fmtRate(e.perSecond)}/s${e.errorRate > 0.0001 ? ` · ${fmtPct(e.errorRate, 1)}` : ""}`;

export default function ServiceMap({ panel = false }: { panel?: boolean } = {}) {
	const m = getMessage();
	const [range, setRange] = useState<ApmRange>("1h");
	const [selected, setSelected] = useState<string | null>(null);
	const { data, error, loading, retry } = useApm<ServiceMapData>(`/api/telemetry/services/map?range=${range}`);
	// SHIELD: problems — node outlines from the open problems, on the Service map tab only.
	const { data: problems } = useApm<ProblemList>(panel ? "/api/telemetry/problems?status=open" : null);
	const border = (n: MapNode) => {
		if (!panel) return nodeBorder(n);
		const h = healthOf(n.id, problems);
		return h === "ok" ? nodeBorder(n) : HEALTH_BORDER[h];
	};

	const placed = useMemo(() => (data ? layoutMap(data.nodes, data.edges) : []), [data]);
	const at = useMemo(() => new Map(placed.map((p) => [p.id, p])), [placed]);
	const byId = useMemo(() => new Map((data?.nodes || []).map((n) => [n.id, n])), [data]);
	const width = Math.max(320, ...placed.map((p) => p.x + NODE_W)) + PAD * 2;
	const height = Math.max(160, ...placed.map((p) => p.y + NODE_H)) + PAD * 2;
	const lit = (e: MapEdge) => !selected || e.source === selected || e.target === selected;
	const neighbour = (id: string) => !selected || id === selected || (data?.edges || []).some((e) => (e.source === selected && e.target === id) || (e.target === selected && e.source === id));
	const state: ChartState = error ? "error" : loading && !data ? "loading" : data && data.nodes.length ? "ready" : "empty";
	// SHIELD: APM — zoom and pan (map-zoom.tsx).
	const z = useMapZoom(width, height);

	const table = (
		<div className="max-h-80 overflow-auto">
			<table className="w-full text-xs">
				<thead>
					<tr className="text-left text-stone-500 dark:text-stone-400">
						<th className="py-1 pr-2 font-medium">{m.APM_MAP_FROM}</th>
						<th className="py-1 pr-2 font-medium">{m.APM_MAP_TO}</th>
						<th className="py-1 pr-2 text-right font-medium">{m.APM_COL_RATE}</th>
						<th className="py-1 pr-2 text-right font-medium">{m.APM_COL_ERRORS}</th>
						<th className="py-1 pr-2 text-right font-medium">{m.APM_COL_P95}</th>
						<th className="py-1 font-medium">{m.APM_MAP_SEEN_BY}</th>
					</tr>
				</thead>
				<tbody>
					{(data?.edges || []).map((e) => (
						<tr key={`${e.source}>${e.target}`} className="border-t border-stone-100 dark:border-stone-800">
							<td className="py-1 pr-2">
								{/* SHIELD: drill-down — the calling service's traces. */}
								{byId.get(e.source)?.label ? (
									<Link href={appTracesHref(byId.get(e.source)!.label)} className="text-sky-700 hover:underline dark:text-sky-400">
										{nodeLabel(byId.get(e.source))}
									</Link>
								) : (
									nodeLabel(byId.get(e.source))
								)}
							</td>
							<td className="py-1 pr-2">{nodeLabel(byId.get(e.target))}</td>
							<td className="py-1 pr-2 text-right tabular-nums">{hostOnly(e) ? m.APM_MAP_CONNECTIONS(e.connections ?? 0) : fmtRate(e.perSecond)}</td>
							<td className="py-1 pr-2 text-right tabular-nums">{hostOnly(e) ? "—" : fmtPct(e.errorRate, 2)}</td>
							<td className="py-1 pr-2 text-right tabular-nums">{hostOnly(e) ? "—" : fmtMs(e.p95)}</td>
							<td className="py-1">{m.APM_MAP_SOURCE_LABELS[seenBy(e)]}</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);

	return (
		<div className="flex flex-col gap-2">
			<div className="flex flex-wrap items-center justify-end gap-2">
				{data && data.nodes.length ? <ZoomControls zoom={z.zoom} onIn={z.zoomIn} onOut={z.zoomOut} onFit={z.fit} onReset={z.reset} /> : null}
				<RangePicker value={range} options={MAP_RANGES} onChange={setRange} />
			</div>
			<ChartFrame
				title={m.APM_MAP_TITLE}
				measure={m.APM_MAP_MEASURE}
				period={range.toUpperCase()}
				scope={m.APM_SCOPE_PROJECT}
				state={state}
				error={error}
				onRetry={retry}
				empty={m.APM_MAP_EMPTY}
				hint={(data?.edges || []).some((e) => e.sources?.includes("ebpf")) ? `${m.APM_MAP_HINT} ${m.APM_MAP_EBPF_HINT}` : m.APM_MAP_HINT}
				table={table}
			>
				<div className={panel ? "flex flex-col gap-3 lg:flex-row" : undefined}>
				<div
					tabIndex={0}
					aria-label={m.APM_MAP_ZOOM_HINT}
					title={m.APM_MAP_ZOOM_HINT}
					data-testid="service-map-frame"
					className="relative h-[clamp(320px,62vh,720px)] min-w-0 flex-1 cursor-grab touch-none overflow-auto rounded-lg border border-stone-200 bg-stone-50 bg-[radial-gradient(circle,rgba(120,113,108,0.18)_1px,transparent_1px)] bg-size-[18px_18px] outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50 active:cursor-grabbing dark:border-stone-800 dark:bg-stone-950 dark:bg-[radial-gradient(circle,rgba(168,162,158,0.12)_1px,transparent_1px)]"
					{...z.frameProps}
				>
					<svg
						role="group"
						aria-label={m.APM_MAP_TITLE}
						width={Math.round(width * z.zoom)}
						height={Math.round(height * z.zoom)}
						viewBox={`0 0 ${width} ${height}`}
						className="block"
						onClick={() => {
							if (!z.wasDrag()) setSelected(null);
						}}
					>
						<defs>
							<filter id="apm-node-shadow" x="-10%" y="-20%" width="120%" height="150%">
								<feDropShadow dx="0" dy="1.5" stdDeviation="2" floodOpacity="0.12" />
							</filter>
							<marker id="apm-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
								<path d="M 0 0 L 10 5 L 0 10 z" fill="#94a3b8" />
							</marker>
						</defs>
						{(data?.edges || []).map((e) => {
							const a = at.get(e.source);
							const b = at.get(e.target);
							if (!a || !b) return null;
							const x1 = a.x + PAD + NODE_W;
							const y1 = a.y + PAD + NODE_H / 2;
							const x2 = b.x + PAD;
							const y2 = b.y + PAD + NODE_H / 2;
							const back = x2 <= x1;
							const mid = back ? Math.max(x1, x2) + 60 : (x1 + x2) / 2;
							const d = back ? `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2 + NODE_W} ${y2}` : `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`;
							return (
								<g key={`${e.source}>${e.target}`} opacity={lit(e) ? 1 : 0.12}>
									<path
										d={d}
										fill="none"
										stroke={edgeColor(e)}
										strokeWidth={hostOnly(e) ? edgeWidth((e.connections ?? 0) / 10) : edgeWidth(e.perSecond)}
										strokeDasharray={hostOnly(e) ? "5 4" : e.perSecond > 0 ? "10 6" : undefined}
										strokeLinecap="round"
										className={!hostOnly(e) && e.perSecond > 0 ? "apm-flow motion-reduce:animate-none" : undefined}
										markerEnd="url(#apm-arrow)"
									>
										<title>
											{hostOnly(e)
												? `${nodeLabel(byId.get(e.source))} → ${nodeLabel(byId.get(e.target))}: ${m.APM_MAP_CONNECTIONS_FULL(e.connections ?? 0)}${e.protocol ? ` (${e.protocol})` : ""} · ${m.APM_MAP_SOURCE_LABELS.ebpf}`
												: `${nodeLabel(byId.get(e.source))} → ${nodeLabel(byId.get(e.target))}: ${fmtRate(e.perSecond)}/s, ${fmtPct(e.errorRate, 2)} ${m.APM_COL_ERRORS.toLowerCase()}, p95 ${fmtMs(e.p95)} · ${m.APM_MAP_SOURCE_LABELS[seenBy(e)]}`}
										</title>
									</path>
									<text x={mid} y={(y1 + y2) / 2 - 4} textAnchor="middle" className="fill-stone-500 text-[10px] dark:fill-stone-400">
										{edgeText(e)}
									</text>
								</g>
							);
						})}
						{(data?.nodes || []).map((n) => {
							const p = at.get(n.id);
							if (!p) return null;
							const on = selected === n.id;
							return (
								<g
									key={n.id}
									transform={`translate(${p.x + PAD}, ${p.y + PAD})`}
									opacity={neighbour(n.id) ? 1 : 0.25}
									role="button"
									tabIndex={0}
									aria-pressed={on}
									aria-label={`${nodeLabel(n)}${n.perSecond != null ? `, ${fmtRate(n.perSecond)}/s, ${fmtPct(n.errorRate, 2)} ${m.APM_COL_ERRORS.toLowerCase()}` : ""}`}
									className="cursor-pointer outline-hidden"
									onClick={(ev) => {
										ev.stopPropagation();
										setSelected(on ? null : n.id);
									}}
									onKeyDown={(ev) => {
										if (ev.key === "Enter" || ev.key === " ") {
											ev.preventDefault();
											setSelected(on ? null : n.id);
										}
									}}
								>
									<rect
										width={NODE_W}
										height={NODE_H}
										rx={n.kind === "database" ? 14 : 8}
										className="fill-white dark:fill-stone-900"
										filter="url(#apm-node-shadow)"
										stroke={border(n)}
										strokeWidth={on ? 3 : panel && healthOf(n.id, problems) !== "ok" ? 2.5 : 1.5}
										strokeDasharray={n.kind === "external" ? "4 3" : undefined}
									/>
									{/* SHIELD: APM — the health stripe: the node's outline colour, solid, so state reads at a glance. */}
									<rect x={1.5} y={8} width={4} height={NODE_H - 16} rx={2} fill={border(n)} opacity={n.kind === "service" ? 1 : 0.5} />
									<text x={14} y={22} className="fill-stone-900 text-[12px] font-semibold dark:fill-stone-100">
										{nodeLabel(n).length > 22 ? `${nodeLabel(n).slice(0, 21)}…` : nodeLabel(n)}
									</text>
									<text x={14} y={40} className="fill-stone-500 text-[10px] dark:fill-stone-400">
										{n.perSecond != null
											? `${fmtRate(n.perSecond)}/s · ${fmtPct(n.errorRate, 1)} · p95 ${fmtMs(n.p95)}`
											: n.kind === "service" && n.telemetry === "none"
												? m.APM_MAP_EBPF_ONLY
												: m.APM_MAP_KIND[n.kind]}
									</text>
								</g>
							);
						})}
					</svg>
				</div>
				{panel && selected && byId.get(selected) && data ? (
					<NodePanel node={byId.get(selected)!} map={data} problems={problems} onClose={() => setSelected(null)} />
				) : null}
				</div>
				<MapLegend />
				{selected && byId.get(selected)?.kind === "service" && byId.get(selected)?.telemetry === "none" ? (
					<div className="mt-2 flex flex-wrap items-center gap-2 text-xs" data-testid="map-upgrade-sdk">
						<span className="text-stone-600 dark:text-stone-300">{m.APM_MAP_NO_SDK(byId.get(selected)!.label)}</span>
						<a
							href={docsPageUrl(sdkSetupPage(byId.get(selected)!.runtime))}
							target="_blank"
							rel="noreferrer"
							className="font-medium text-sky-700 hover:underline dark:text-sky-400"
						>
							{m.APM_MAP_UPGRADE_SDK(m.APM_MAP_RUNTIME_LABELS[byId.get(selected)!.runtime ?? ""] ?? "")}
						</a>
					</div>
				) : null}
				{!panel && selected && byId.get(selected)?.agentKey ? (
					<p className="mt-2 text-xs">
						{/* SHIELD: workspace isolation — the app page is Security's; Engineering opens the app's traces. */}
						<Link href={appTracesHref(byId.get(selected)!.label)} className="font-medium text-sky-700 hover:underline dark:text-sky-400">
							{m.APM_OPEN_APP_TRACES(byId.get(selected)!.label)}
						</Link>
					</p>
				) : null}
			</ChartFrame>
		</div>
	);
}

/** SHIELD: problems — the selected node's details, beside the map. */
export function NodePanel({ node, map, problems, onClose }: { node: MapNode; map: ServiceMapData; problems: ProblemList | null; onClose: () => void }) {
	const m = getMessage();
	const byId = new Map(map.nodes.map((n) => [n.id, n]));
	const callers = map.edges.filter((e) => e.target === node.id && e.source !== node.id);
	const callees = map.edges.filter((e) => e.source === node.id && e.target !== node.id);
	const linked = (problems?.items || []).filter((p) => p.status === "open" && (p.rootNode === node.id || p.affectedNodes?.includes(node.id)));
	const health = healthOf(node.id, problems);
	const stat = (label: string, value: string) => (
		<div>
			<dt className="text-[11px] text-stone-500 dark:text-stone-400">{label}</dt>
			<dd className="text-sm font-medium tabular-nums text-stone-900 dark:text-stone-100">{value}</dd>
		</div>
	);
	const edgeList = (title: string, edges: MapEdge[], other: (e: MapEdge) => string) =>
		edges.length ? (
			<div>
				<h4 className="mb-1 text-xs font-semibold text-stone-700 dark:text-stone-300">{title}</h4>
				<ul className="space-y-0.5 text-xs">
					{edges.slice(0, 12).map((e) => (
						<li key={`${e.source}>${e.target}`} className="flex justify-between gap-2">
							<span className="truncate">{nodeLabel(byId.get(other(e)))}</span>
							<span className="shrink-0 tabular-nums text-stone-500 dark:text-stone-400">{edgeText(e)}</span>
						</li>
					))}
				</ul>
			</div>
		) : null;
	return (
		<aside aria-label={nodeLabel(node)} data-testid="map-node-panel" className="flex w-full shrink-0 flex-col gap-3 rounded-md border border-stone-200 p-3 dark:border-stone-800 lg:w-72">
			<div className="flex items-start justify-between gap-2">
				<div className="min-w-0">
					<h3 className="truncate text-sm font-semibold text-stone-900 dark:text-stone-100">{nodeLabel(node)}</h3>
					<p className="text-xs text-stone-500 dark:text-stone-400">
						{m.APM_MAP_KIND[node.kind]} · {m.APM_MAP_HEALTH_LABELS[health]}
					</p>
				</div>
				<button type="button" onClick={onClose} aria-label={m.APM_MAP_PANEL_CLOSE} className="rounded-sm px-1.5 text-stone-500 hover:bg-stone-100 dark:hover:bg-stone-800">
					×
				</button>
			</div>
			<dl className="grid grid-cols-2 gap-2">
				{stat(m.APM_MAP_PANEL_REQUESTS, node.requests != null ? fmtCount(node.requests) : "—")}
				{stat(m.APM_MAP_PANEL_RATE, node.perSecond != null ? `${fmtRate(node.perSecond)}/s` : "—")}
				{stat(m.APM_MAP_PANEL_ERRORS, fmtPct(node.errorRate, 2))}
				{stat(m.APM_MAP_PANEL_P95, fmtMs(node.p95))}
			</dl>
			{edgeList(m.APM_MAP_PANEL_CALLS_IN, callers, (e) => e.source)}
			{edgeList(m.APM_MAP_PANEL_CALLS_OUT, callees, (e) => e.target)}
			<div>
				<h4 className="mb-1 text-xs font-semibold text-stone-700 dark:text-stone-300">{m.APM_MAP_PANEL_PROBLEMS}</h4>
				{linked.length ? (
					<ul className="space-y-1 text-xs">
						{linked.map((p) => (
							<li key={p.id}>
								<Link href={`/telemetry/problems/${encodeURIComponent(p.id)}`} className="text-sky-700 hover:underline dark:text-sky-400">
									{p.title}
								</Link>
							</li>
						))}
					</ul>
				) : (
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.APM_MAP_PANEL_NO_PROBLEMS}</p>
				)}
			</div>
			{/* SHIELD: workspace isolation — the app page is Security's; Engineering opens the app's traces. */}
			{node.agentKey ? (
				<Link href={appTracesHref(node.label)} className="text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">
					{m.APM_OPEN_APP_TRACES(node.label)}
				</Link>
			) : null}
		</aside>
	);
}

/** SHIELD: APM — what the map's colours and lines mean. */
function MapLegend() {
	const m = getMessage();
	const swatch = (color: string, dashed = false) => (
		<svg width="22" height="8" aria-hidden className="shrink-0">
			<line x1="1" y1="4" x2="21" y2="4" stroke={color} strokeWidth="3" strokeLinecap="round" strokeDasharray={dashed ? "4 3" : undefined} />
		</svg>
	);
	const items: Array<[keyof typeof m.APM_MAP_LEGEND, JSX.Element]> = [
		["ok", swatch("#10b981")],
		["warn", swatch("#f59e0b")],
		["bad", swatch("#f43f5e")],
		["host", swatch("#94a3b8", true)],
	];
	return (
		<ul aria-label={m.APM_MAP_LEGEND_LABEL} className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-stone-600 dark:text-stone-400" data-testid="service-map-legend">
			{items.map(([key, icon]) => (
				<li key={key} className="flex items-center gap-1.5">
					{icon}
					{m.APM_MAP_LEGEND[key]}
				</li>
			))}
		</ul>
	);
}
