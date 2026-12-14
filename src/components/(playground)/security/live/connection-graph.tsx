"use client";

/**
 * SHIELD: live security views — the connection graph. Presentation only and
 * reusable: the live connection map, the actor investigation and the AI
 * Defense command center all draw with it.
 *
 * Columns left to right — who (client groups, agents), through what (Edge,
 * the agent gateway), to what (apps, tools), which routes, and what attacks
 * reached (database, shell, file, code; outbound destinations). Rows keep a
 * stable order between updates (lib/security/live/shared.ts stableOrder), so
 * a live graph does not jump. Edge width is the rate; color, icon and line
 * pattern are the threat. Every node and edge is a keyboard button: Tab to
 * move, arrow keys to follow connections, Enter to open, Escape to clear.
 *
 * SHIELD: map zoom — zoom and pan (components/common/map-zoom.tsx). The graph
 * opens fitted to the frame; the person's zoom and scroll then survive every
 * live update, and only "fit" or 100% changes them.
 */

import { useCallback, useMemo, useRef, type KeyboardEvent } from "react";
import { AppWindow, Bot, Boxes, Database, FileText, Globe, Layers, Network, Route as RouteIcon, ShieldCheck, Terminal, Users, Wrench, Code2, type LucideIcon } from "lucide-react";
import { layoutLive, LIVE_COLUMN, SLV_OTHER, type LiveEdge, type LiveNode, type LiveNodeKind } from "@/lib/security/live/shared";
import { useMapZoom, ZoomControls } from "@/components/common/map-zoom";
import getMessage from "@/constants/messages";
import { cx } from "@/utils/cx";
import { CrawlerMark, CrawlerStateMark } from "@/components/(playground)/security/crawlers/crawler-badge";
import { THREAT_DASH, THREAT_FILL, THREAT_ICON, THREAT_STROKE, THREAT_TEXT } from "./threat-style";

export type GraphSelection = { type: "node"; id: string } | { type: "edge"; id: string };

const KIND_ICON: Record<LiveNodeKind, LucideIcon> = {
	client: Users,
	agent: Bot,
	edge: ShieldCheck,
	gateway: Network,
	app: AppWindow,
	tool: Wrench,
	route: RouteIcon,
	sink: Database,
	outbound: Globe,
};
const SINK_ICON: Record<string, LucideIcon> = { database: Database, shell: Terminal, file: FileText, network: Globe, code: Code2, other: Boxes };

/** Rate to stroke width: thin for a trickle, at most 8 px. */
export function edgeWidth(perSecond: number): number {
	return Math.min(8, 1.25 + Math.log10(1 + perSecond * 10) * 2);
}

const truncate = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export type NodeLabel = { title: string; sub?: string; aria: string };

export default function ConnectionGraph({
	nodes,
	edges,
	selected,
	onSelect,
	labelOf,
	edgeLabel,
	ariaLabel,
	compact = false,
	animate = true,
	layoutNodes,
	scaleOf,
	badges,
}: {
	nodes: LiveNode[];
	edges: LiveEdge[];
	selected: GraphSelection | null;
	onSelect: (s: GraphSelection | null) => void;
	labelOf: (n: LiveNode) => NodeLabel;
	edgeLabel: (e: LiveEdge, from: LiveNode | undefined, to: LiveNode | undefined) => string;
	ariaLabel: string;
	compact?: boolean;
	/** Moving dots along busy edges; off when paused (and always off for reduced motion). */
	animate?: boolean;
	/** SHIELD: live map replay — lay out over these (the whole window's nodes) and draw `nodes`, so frames never move a node. */
	layoutNodes?: LiveNode[];
	/** SHIELD: live map replay — how busy a node is in this frame against its busiest, 0..1: a bar that grows and shrinks. */
	scaleOf?: (id: string) => number | undefined;
	/** SHIELD: our networks — the badge words (from the messages file): you, ours, Shield360 infrastructure. */
	badges?: { you: string; ours: string; infra: string };
}) {
	const youBadge = badges?.you ?? "";
	const oursBadge = badges?.ours ?? "";
	const infraBadge = badges?.infra ?? "";
	const order = useRef<Record<number, string[]>>({});
	const focusables = useRef(new Map<string, SVGGElement>());
	const size = compact ? { width: 920, rowHeight: 42, nodeWidth: 148, pad: 12 } : { width: 1080, rowHeight: 54, nodeWidth: 172, pad: 16 };
	const nodeHeight = compact ? 32 : 42;

	const layout = useMemo(
		() => (layoutNodes ? layoutLive(layoutNodes, {}, size) : layoutLive(nodes, order.current, size)),
		[layoutNodes ?? nodes, size.width, size.rowHeight, size.nodeWidth, size.pad] // eslint-disable-line react-hooks/exhaustive-deps
	);
	// Remember this order for the next update, so nodes keep their rows.
	if (!layoutNodes) order.current = layout.columns;
	const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

	const selectedNode = selected?.type === "node" ? selected.id : null;
	const selectedEdge = selected?.type === "edge" ? selected.id : null;
	const lit = useMemo(() => {
		if (!selectedNode) return null;
		const set = new Set<string>([selectedNode]);
		for (const e of edges) if (e.from === selectedNode || e.to === selectedNode) set.add(e.from).add(e.to);
		return set;
	}, [edges, selectedNode]);

	const neighbors = useCallback(
		(id: string, dir: "left" | "right") => edges.filter((e) => (dir === "right" ? e.from === id : e.to === id)).map((e) => (dir === "right" ? e.to : e.from)),
		[edges]
	);
	const focus = (id: string | undefined) => {
		if (id) focusables.current.get(id)?.focus();
	};
	const onNodeKey = (event: KeyboardEvent<SVGGElement>, node: LiveNode) => {
		const column = layout.columns[LIVE_COLUMN[node.kind]] ?? [];
		const at = column.indexOf(node.id);
		switch (event.key) {
			case "Enter":
			case " ":
				event.preventDefault();
				onSelect({ type: "node", id: node.id });
				return;
			case "Escape":
				onSelect(null);
				return;
			case "ArrowDown":
				event.preventDefault();
				focus(column[at + 1]);
				return;
			case "ArrowUp":
				event.preventDefault();
				focus(column[at - 1]);
				return;
			case "ArrowRight":
				event.preventDefault();
				focus(neighbors(node.id, "right")[0]);
				return;
			case "ArrowLeft":
				event.preventDefault();
				focus(neighbors(node.id, "left")[0]);
				return;
		}
	};

	const width = size.width;
	const height = Math.max(layout.height, compact ? 120 : 200);
	const maxHeight = compact ? 420 : 720;
	// Fit fills the frame's width (as the graph always did), up to the frame's tallest.
	const z = useMapZoom(width, height, { openFitted: true, fitMax: 2, fitHeight: maxHeight - 2 });
	const m = getMessage();

	return (
		<div className="flex w-full flex-col gap-1.5">
			<div className="flex justify-end">
				<ZoomControls zoom={z.zoom} onIn={z.zoomIn} onOut={z.zoomOut} onFit={z.fit} onReset={z.reset} />
			</div>
			<div
				tabIndex={0}
				aria-label={m.MAP_ZOOM_HINT}
				title={m.MAP_ZOOM_HINT}
				data-testid="connection-graph-frame"
				className="w-full cursor-grab touch-none overflow-auto rounded-lg outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50 active:cursor-grabbing"
				style={{ maxHeight }}
				{...z.frameProps}
			>
			<svg
				viewBox={`0 0 ${width} ${height}`}
				width={Math.round(width * z.zoom)}
				height={Math.round(height * z.zoom)}
				role="group"
				aria-label={ariaLabel}
				className="mx-auto block select-none"
			>
				<style>{`
					@keyframes seclive-flow { to { stroke-dashoffset: -24; } }
					.seclive-flow { animation: seclive-flow 1.4s linear infinite; }
					@media (prefers-reduced-motion: reduce) { .seclive-flow { animation: none; display: none; } }
				`}</style>
				<g>
					{edges.map((e) => {
						const a = layout.positions.get(e.from);
						const b = layout.positions.get(e.to);
						if (!a || !b) return null;
						const x1 = a.x + size.nodeWidth;
						const y1 = a.y + nodeHeight / 2;
						const x2 = b.x;
						const y2 = b.y + nodeHeight / 2;
						const mid = (x1 + x2) / 2;
						const d = `M${x1},${y1} C${mid},${y1} ${mid},${y2} ${x2},${y2}`;
						const dim = (lit && !(lit.has(e.from) && lit.has(e.to))) || (selectedEdge && selectedEdge !== e.id);
						const on = selectedEdge === e.id;
						const w = edgeWidth(e.perSecond) + (e.threat === "attack" ? 1 : 0);
						const label = edgeLabel(e, byId.get(e.from), byId.get(e.to));
						return (
							<g
								key={e.id}
								role="button"
								tabIndex={0}
								aria-label={label}
								aria-pressed={on}
								onClick={() => onSelect(on ? null : { type: "edge", id: e.id })}
								onKeyDown={(event) => {
									if (event.key === "Enter" || event.key === " ") {
										event.preventDefault();
										onSelect({ type: "edge", id: e.id });
									} else if (event.key === "Escape") onSelect(null);
								}}
								className={cx("cursor-pointer outline-none [&:focus-visible>path:first-child]:stroke-[#0072B2]/40", dim && "opacity-25")}
							>
								<path d={d} fill="none" strokeWidth={14} className="stroke-transparent" />
								<path d={d} fill="none" strokeWidth={on ? w + 2 : w} strokeDasharray={THREAT_DASH[e.threat]} strokeLinecap="round" className={THREAT_STROKE[e.threat]}>
									<title>{label}</title>
								</path>
								{animate && e.perSecond > 0 ? <path d={d} fill="none" strokeWidth={Math.max(1.5, w * 0.6)} strokeDasharray="1.5 22.5" strokeLinecap="round" className="seclive-flow stroke-white/80 dark:stroke-white/60" aria-hidden /> : null}
							</g>
						);
					})}
				</g>
				<g>
					{nodes.map((node) => {
						const p = layout.positions.get(node.id);
						if (!p) return null;
						const label = labelOf(node);
						const on = selectedNode === node.id;
						const dim = lit && !lit.has(node.id);
						const KindIcon = node.kind === "sink" ? (SINK_ICON[node.key] ?? Boxes) : node.key === SLV_OTHER ? Layers : KIND_ICON[node.kind];
						const ThreatIcon = THREAT_ICON[node.threat];
						return (
							<g
								key={node.id}
								ref={(el) => {
									if (el) focusables.current.set(node.id, el);
									else focusables.current.delete(node.id);
								}}
								transform={`translate(${p.x},${p.y})`}
								role="button"
								tabIndex={0}
								aria-label={label.aria}
								aria-pressed={on}
								onClick={() => onSelect(on ? null : { type: "node", id: node.id })}
								onKeyDown={(event) => onNodeKey(event, node)}
								className={cx("cursor-pointer outline-none [&:focus-visible>rect]:stroke-[3]", dim && "opacity-35")}
							>
								<rect
									width={size.nodeWidth}
									height={nodeHeight}
									rx={8}
									strokeWidth={on ? 2.5 : node.threat === "clean" ? 1 : 1.75}
									strokeDasharray={node.key === SLV_OTHER ? "4 3" : undefined}
									className={cx(node.ours || node.you ? "fill-bg-brand-primary" : "fill-bg-primary", node.threat === "clean" ? (node.ours || node.you ? "stroke-fg-brand-primary" : "stroke-border-primary") : THREAT_STROKE[node.threat])}
								/>
								{/* SHIELD: our networks — a "You" / "Ours" badge on the organization's own client networks. */}
								{badges && (node.you || node.ours) ? (
									<g aria-hidden>
										<rect x={size.nodeWidth - 46} y={-7} width={40} height={13} rx={6.5} className="fill-fg-brand-primary" />
										<text x={size.nodeWidth - 26} y={3} textAnchor="middle" className="fill-white text-[9px] font-semibold">
											{node.you ? youBadge : node.ours?.kind === "infra" ? infraBadge : oursBadge}
										</text>
									</g>
								) : null}
								{/* SHIELD: crawler handling — a known crawler shows its mark, with a check (verified) or a warning (spoofed). */}
								{node.crawler ? (
									<>
										<CrawlerMark name={node.crawler.name} x={8} y={compact ? 8 : 6} size={16} />
										<CrawlerStateMark state={node.crawler.state} x={18} y={compact ? 18 : 16} size={10} />
									</>
								) : (
									<KindIcon x={8} y={compact ? 8 : 6} width={16} height={16} className="text-fg-quaternary" aria-hidden />
								)}
								<text x={30} y={compact ? 20 : 18} className="fill-text-primary text-[12px] font-medium">
									{truncate(label.title, compact ? 17 : 21)}
								</text>
								{!compact && label.sub ? (
									<text x={30} y={33} className="fill-text-tertiary text-[10.5px]">
										{truncate(label.sub, 28)}
									</text>
								) : null}
								{node.threat !== "clean" ? <ThreatIcon x={size.nodeWidth - 20} y={compact ? 9 : 6} width={14} height={14} className={THREAT_TEXT[node.threat]} aria-hidden /> : null}
								{scaleOf ? (
									<rect
										x={6}
										y={nodeHeight - 4}
										height={2}
										rx={1}
										width={Math.max(2, (size.nodeWidth - 12) * Math.min(1, Math.max(0, scaleOf(node.id) ?? 0)))}
										className={node.threat === "clean" ? "fill-fg-quaternary" : THREAT_FILL[node.threat]}
										aria-hidden
									/>
								) : null}
								<title>{label.aria}</title>
							</g>
						);
					})}
				</g>
			</svg>
			</div>
		</div>
	);
}
