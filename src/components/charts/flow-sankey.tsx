"use client";

/**
 * SHIELD: investigation charts — a weighted flow (Sankey) that filters.
 *
 * Every band is the same measure (the caller names it in the frame). Nodes
 * wear the color slot of what they are (categorical, fixed order, light and
 * dark steps), never their rank; nodes without a slot stay neutral. Every
 * node is labeled, so identity never rests on color. Selecting a node or a
 * band (click, or Enter on a focused node) reports a selection; selecting it
 * again clears it. The rest dims while a selection is set. FlowTable is the
 * same graph as rows, for the frame's table view.
 */

import { useRef, useState } from "react";
import { ResponsiveContainer, Sankey } from "recharts";
import getMessage from "@/constants/messages";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { inSelection, linkSelection, nodeSelection, sameSelection, type FlowGraph, type FlowLink, type FlowSelection } from "@/lib/charts/flow";

// The validated categorical slots, light then dark, plus a neutral and the surface for label halos.
const VIZ_VARS = [
	"[--viz-1:#2a78d6] [--viz-2:#eb6834] [--viz-3:#1baf7a] [--viz-4:#eda100] [--viz-5:#e87ba4] [--viz-6:#008300] [--viz-7:#6250d6] [--viz-8:#e34948]",
	"[--viz-neutral:#78716c] [--viz-surface:#ffffff] [--viz-ink:#1c1917]",
	"dark:[--viz-1:#3987e5] dark:[--viz-2:#d95926] dark:[--viz-3:#199e70] dark:[--viz-4:#c98500] dark:[--viz-5:#d55181] dark:[--viz-6:#008300] dark:[--viz-7:#9085e9] dark:[--viz-8:#e66767]",
	"dark:[--viz-neutral:#a8a29e] dark:[--viz-surface:#1c1917] dark:[--viz-ink:#f5f5f4]",
].join(" ");

const toneColor = (tone: number | null) => (tone && tone >= 1 && tone <= 8 ? `var(--viz-${tone})` : "var(--viz-neutral)");
const short = (label: string, max = 26) => (label.length > max ? `${label.slice(0, max - 1)}…` : label);
const ROW_HEIGHT = 30;

type Hover = { x: number; y: number; lines: string[] } | null;

type Format = { value: (n: number) => string; flagged?: (n: number) => string };

export function FlowSankey({
	graph,
	title,
	selection,
	onSelect,
	format,
}: {
	graph: FlowGraph;
	title: string;
	selection: FlowSelection | null;
	onSelect: (selection: FlowSelection | null) => void;
	format: Format;
}) {
	const m = getMessage();
	const box = useRef<HTMLDivElement>(null);
	const [hover, setHover] = useState<Hover>(null);
	const columns = graph.nodes.reduce((n, node) => Math.max(n, node.column + 1), 0);
	const tallest = Math.max(1, ...Array.from({ length: columns }, (_, c) => graph.nodes.filter((n) => n.column === c).length));
	const height = Math.max(200, tallest * ROW_HEIGHT + 24);

	const toggle = (next: FlowSelection) => onSelect(sameSelection(selection, next) ? null : next);
	const lines = (value: number, flagged: number) => [format.value(value), ...(format.flagged && flagged ? [format.flagged(flagged)] : [])];
	const track = (event: React.MouseEvent, text: string[]) => {
		const rect = box.current?.getBoundingClientRect();
		if (rect) setHover({ x: event.clientX - rect.left, y: event.clientY - rect.top, lines: text });
	};

	type NodeProps = { x: number; y: number; width: number; height: number; index: number };
	const renderNode = ({ x, y, width, height: h, index }: NodeProps) => {
		const node = graph.nodes[index];
		if (!node) return <g />;
		const on = inSelection(graph, selection, { node: index });
		const last = node.column === columns - 1;
		const name = node.detail ? `${node.label} (${node.detail})` : node.label;
		const label = m.CHART_FLOW_NODE_LABEL(name, format.value(node.value));
		return (
			<g
				role="button"
				tabIndex={0}
				aria-label={label}
				aria-pressed={sameSelection(selection, nodeSelection(node))}
				data-testid="flow-node"
				className="cursor-pointer outline-hidden [&:focus-visible>rect]:stroke-(--viz-ink) [&:focus-visible>rect]:stroke-2"
				onClick={() => toggle(nodeSelection(node))}
				onKeyDown={(e) => {
					if (e.key === "Enter" || e.key === " ") {
						e.preventDefault();
						toggle(nodeSelection(node));
					}
				}}
				onMouseMove={(e) => track(e, [name, ...lines(node.value, node.flagged)])}
				onMouseLeave={() => setHover(null)}
				opacity={on ? 1 : 0.35}
			>
				{/* A hit target taller than thin nodes. */}
				<rect x={x - 4} y={y - 2} width={width + 8} height={Math.max(h, 1) + 4} fill="transparent" />
				<rect x={x} y={y} width={width} height={Math.max(h, 1)} rx={2} fill={toneColor(node.tone)} />
				<text
					x={last ? x - 6 : x + width + 6}
					y={y + h / 2}
					dy="0.35em"
					textAnchor={last ? "end" : "start"}
					fill="var(--viz-ink)"
					fontSize={11}
					fontWeight={500}
					paintOrder="stroke"
					stroke="var(--viz-surface)"
					strokeWidth={3}
					strokeOpacity={0.85}
					strokeLinejoin="round"
				>
					{short(node.label)}
				</text>
			</g>
		);
	};

	type LinkProps = {
		sourceX: number;
		targetX: number;
		sourceY: number;
		targetY: number;
		sourceControlX: number;
		targetControlX: number;
		linkWidth: number;
		index: number;
	};
	const renderLink = ({ sourceX, targetX, sourceY, targetY, sourceControlX, targetControlX, linkWidth, index }: LinkProps) => {
		const link: FlowLink | undefined = graph.links[index];
		if (!link) return <g />;
		const on = inSelection(graph, selection, { link });
		const from = graph.nodes[link.source];
		const to = graph.nodes[link.target];
		const d = `M${sourceX},${sourceY} C${sourceControlX},${sourceY} ${targetControlX},${targetY} ${targetX},${targetY}`;
		return (
			<path
				d={d}
				fill="none"
				stroke={toneColor(link.tone)}
				strokeWidth={Math.max(1, linkWidth)}
				strokeOpacity={on ? (selection ? 0.6 : 0.35) : 0.08}
				className="cursor-pointer transition-[stroke-opacity] hover:[stroke-opacity:0.7]"
				data-testid="flow-link"
				aria-label={m.CHART_FLOW_LINK_LABEL(from.label, to.label, format.value(link.value))}
				onClick={() => toggle(linkSelection(graph, link))}
				onMouseMove={(e) => track(e, [`${from.label} → ${to.label}`, ...lines(link.value, link.flagged)])}
				onMouseLeave={() => setHover(null)}
			/>
		);
	};

	const data = {
		nodes: graph.nodes.map((n) => ({ name: n.id })),
		links: graph.links.map((l) => ({ source: l.source, target: l.target, value: l.value })),
	};
	return (
		<div ref={box} className={`relative w-full ${VIZ_VARS}`} style={{ height }}>
			<ResponsiveContainer width="100%" height="100%">
				<Sankey
					data={data}
					nodeWidth={10}
					nodePadding={12}
					iterations={32}
					margin={{ top: 8, right: 8, bottom: 8, left: 8 }}
					node={renderNode as unknown as React.ReactElement<SVGElement>}
					link={renderLink as unknown as React.ReactElement<SVGElement>}
				>
					<title>{m.CHART_FLOW_SUMMARY(title, graph.nodes.length, format.value(graph.total))}</title>
				</Sankey>
			</ResponsiveContainer>
			{hover ? (
				<div
					role="tooltip"
					className="pointer-events-none absolute z-10 max-w-xs rounded-md border border-stone-200 bg-white px-2 py-1.5 text-xs shadow-md dark:border-stone-700 dark:bg-stone-900"
					style={{ left: Math.min(hover.x + 12, (box.current?.clientWidth ?? 0) - 180), top: hover.y + 12 }}
				>
					<div className="font-medium text-stone-900 dark:text-stone-100">{hover.lines[0]}</div>
					{hover.lines.slice(1).map((line) => (
						<div key={line} className="tabular-nums text-stone-600 dark:text-stone-300">
							{line}
						</div>
					))}
				</div>
			) : null}
		</div>
	);
}

/** The graph's bands as rows: the table view, and the keyboard path to every band. */
export function FlowTable({
	graph,
	selection,
	onSelect,
	format,
	flaggedHeader,
	valueHeader,
}: {
	graph: FlowGraph;
	selection: FlowSelection | null;
	onSelect: (selection: FlowSelection | null) => void;
	format: Format;
	valueHeader: string;
	flaggedHeader?: string;
}) {
	const m = getMessage();
	const rows = [...graph.links].sort((a, b) => a.source - b.source || b.value - a.value);
	return (
		<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
			<Table className="text-xs">
				<TableHeader>
					<TableRow>
						<TableHead>{m.CHART_FLOW_COL_FROM}</TableHead>
						<TableHead>{m.CHART_FLOW_COL_TO}</TableHead>
						<TableHead className="text-right">{valueHeader}</TableHead>
						{flaggedHeader ? <TableHead className="text-right">{flaggedHeader}</TableHead> : null}
					</TableRow>
				</TableHeader>
				<TableBody>
					{rows.map((link) => {
						const from = graph.nodes[link.source];
						const to = graph.nodes[link.target];
						const next = linkSelection(graph, link);
						const pressed = sameSelection(selection, next);
						return (
							<TableRow key={`${from.id}>${to.id}`} data-testid="flow-table-row" className={pressed ? "bg-sky-50 dark:bg-sky-950/40" : undefined}>
								<TableCell>{from.label}</TableCell>
								<TableCell>
									<button
										type="button"
										aria-pressed={pressed}
										aria-label={m.CHART_FLOW_SELECT(from.label, to.label)}
										onClick={() => onSelect(pressed ? null : next)}
										className="text-left font-medium text-sky-700 hover:underline dark:text-sky-400"
									>
										{to.label}
									</button>
								</TableCell>
								<TableCell className="text-right tabular-nums">{link.value.toLocaleString()}</TableCell>
								{flaggedHeader ? <TableCell className="text-right tabular-nums">{link.flagged.toLocaleString()}</TableCell> : null}
							</TableRow>
						);
					})}
				</TableBody>
			</Table>
		</div>
	);
}
