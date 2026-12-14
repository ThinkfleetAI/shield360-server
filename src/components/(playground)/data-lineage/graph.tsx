"use client";

import getMessage from "@/constants/messages";
import { NODE_ROLES, type LineageLink, type LineageNode, type LineageNodeRole } from "@/lib/platform/data-lineage/types";
import { nodeLabel, nodeTypeLabel } from "./labels";

// SHIELD: data lineage — the graph: sources, consumers and destinations in
// three columns, a line for each pair that exchanged data, thicker for more
// events, amber where classified data went. Presentation only.

const WIDTH = 960;
const NODE_W = 260;
const NODE_H = 34;
const GAP = 10;
const TOP = 28;
const PER_COLUMN = 12;
const COLUMN_X: Record<LineageNodeRole, number> = { source: 0, consumer: (WIDTH - NODE_W) / 2, destination: WIDTH - NODE_W };

const clip = (text: string, max = 34) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export type GraphProps = {
	nodes: LineageNode[];
	links: LineageLink[];
	selectedLink: string | null;
	onNode: (node: LineageNode) => void;
	onLink: (link: LineageLink) => void;
};

export function linkKey(link: Pick<LineageLink, "from" | "to">): string {
	return `${link.from}>${link.to}`;
}

export default function LineageGraph({ nodes, links, selectedLink, onNode, onLink }: GraphProps) {
	const m = getMessage();
	const columns = NODE_ROLES.map((role) => {
		const all = nodes.filter((n) => n.role === role);
		return { role, shown: all.slice(0, PER_COLUMN), hidden: Math.max(0, all.length - PER_COLUMN) };
	});
	const position = new Map<string, { x: number; y: number }>();
	for (const c of columns) c.shown.forEach((n, i) => position.set(n.id, { x: COLUMN_X[c.role], y: TOP + i * (NODE_H + GAP) }));
	const rows = Math.max(1, ...columns.map((c) => c.shown.length + (c.hidden ? 1 : 0)));
	const height = TOP + rows * (NODE_H + GAP) + 4;
	const max = Math.max(1, ...links.map((l) => l.events));
	const stroke = (events: number) => 1.5 + (6 * Math.log1p(events)) / Math.log1p(max);

	return (
		<div className="overflow-x-auto rounded-md border border-stone-200 p-2 dark:border-stone-800">
			<svg viewBox={`0 0 ${WIDTH} ${height}`} className="min-w-[720px] w-full" role="img" aria-label={m.DATA_LINEAGE_TITLE}>
				{columns.map((c) => (
					<text key={c.role} x={COLUMN_X[c.role]} y={14} className="fill-stone-500 text-[12px] font-medium dark:fill-stone-400">
						{m.DATA_LINEAGE_ROLES[c.role]}
					</text>
				))}
				{links.map((l) => {
					const a = position.get(l.from);
					const b = position.get(l.to);
					if (!a || !b) return null;
					const x1 = a.x + NODE_W;
					const y1 = a.y + NODE_H / 2;
					const x2 = b.x;
					const y2 = b.y + NODE_H / 2;
					const mid = (x1 + x2) / 2;
					const key = linkKey(l);
					const selected = selectedLink === key;
					return (
						<path
							key={key}
							d={`M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`}
							fill="none"
							strokeWidth={stroke(l.events) + (selected ? 2 : 0)}
							// SHIELD: dataset registry — a declared line is dashed: registered, not observed.
							strokeDasharray={l.declared ? "6 4" : undefined}
							data-declared={l.declared ? "true" : undefined}
							role="button"
							tabIndex={0}
							aria-label={m.DATA_LINEAGE_LINK_TITLE(l.events, l.flows)}
							onClick={() => onLink(l)}
							onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && onLink(l)}
							className={`cursor-pointer outline-hidden transition-opacity hover:opacity-100 ${selected ? "opacity-100" : "opacity-70"} ${
								l.sensitive ? "stroke-amber-500 dark:stroke-amber-400" : "stroke-stone-300 dark:stroke-stone-600"
							}`}
						>
							<title>{l.declared ? m.DATA_LINEAGE_DECLARED_HINT : m.DATA_LINEAGE_LINK_TITLE(l.events, l.flows)}</title>
						</path>
					);
				})}
				{columns.map((c) => (
					<g key={c.role}>
						{c.shown.map((n) => {
							const p = position.get(n.id)!;
							return (
								<g
									key={n.id}
									transform={`translate(${p.x}, ${p.y})`}
									role="button"
									tabIndex={0}
									onClick={() => onNode(n)}
									onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && onNode(n)}
									className="cursor-pointer outline-hidden"
								>
									<title>{m.DATA_LINEAGE_NODE_TITLE(nodeTypeLabel(n), nodeLabel(n), n.events)}</title>
									<rect
										width={NODE_W}
										height={NODE_H}
										rx={6}
										className="fill-white stroke-stone-300 hover:stroke-stone-500 dark:fill-stone-900 dark:stroke-stone-700 dark:hover:stroke-stone-400"
									/>
									<text x={10} y={14} className="fill-stone-800 text-[12px] font-medium dark:fill-stone-100">
										{clip(nodeLabel(n))}
									</text>
									<text x={10} y={27} className="fill-stone-500 text-[10px] dark:fill-stone-400">
										{clip(m.DATA_LINEAGE_NODE_SUBTITLE(nodeTypeLabel(n), n.events), 44)}
									</text>
								</g>
							);
						})}
						{c.hidden > 0 && (
							<text x={COLUMN_X[c.role] + 10} y={TOP + c.shown.length * (NODE_H + GAP) + 20} className="fill-stone-500 text-[11px] dark:fill-stone-400">
								{m.DATA_LINEAGE_GRAPH_MORE(c.hidden)}
							</text>
						)}
					</g>
				))}
			</svg>
		</div>
	);
}
