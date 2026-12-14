import type { PathEdge, PathNode, PathNodeKind } from "./types";

// SHIELD: AI attack story — where the path graph draws each node: one column
// per layer (client, Edge, services, then data stores, agents and tools),
// nodes spread evenly down each column. Pure and client-safe.

// SHIELD: investigation — a host sits beside the services it runs.
export const PATH_COLUMN: Record<PathNodeKind, number> = { client: 0, edge: 1, service: 2, host: 2, data: 3, agent: 3, tool: 3 };

export type PlacedNode = PathNode & { x: number; y: number };
export type PlacedEdge = PathEdge & { x1: number; y1: number; x2: number; y2: number };

export const PATH_GEOMETRY = { columnWidth: 180, rowHeight: 56, nodeWidth: 140, nodeHeight: 36, pad: 12 } as const;

export function layoutPath(nodes: PathNode[], edges: PathEdge[]): { nodes: PlacedNode[]; edges: PlacedEdge[]; width: number; height: number } {
	const g = PATH_GEOMETRY;
	const columns = new Map<number, PathNode[]>();
	for (const n of nodes) columns.set(PATH_COLUMN[n.kind], [...(columns.get(PATH_COLUMN[n.kind]) ?? []), n]);
	const rows = Math.max(1, ...Array.from(columns.values()).map((c) => c.length));
	const height = rows * g.rowHeight + g.pad * 2;
	const used = Array.from(columns.keys()).sort((a, b) => a - b);
	const placed = new Map<string, PlacedNode>();
	used.forEach((col, ci) => {
		const list = columns.get(col) ?? [];
		const offset = (height - list.length * g.rowHeight) / 2;
		list.forEach((n, i) => placed.set(n.id, { ...n, x: g.pad + ci * g.columnWidth, y: offset + i * g.rowHeight + (g.rowHeight - g.nodeHeight) / 2 }));
	});
	const width = g.pad * 2 + Math.max(0, used.length - 1) * g.columnWidth + g.nodeWidth;
	const placedEdges: PlacedEdge[] = [];
	for (const e of edges) {
		const a = placed.get(e.from);
		const b = placed.get(e.to);
		if (!a || !b) continue;
		placedEdges.push({ ...e, x1: a.x + g.nodeWidth, y1: a.y + g.nodeHeight / 2, x2: b.x, y2: b.y + g.nodeHeight / 2 });
	}
	return { nodes: Array.from(placed.values()), edges: placedEdges, width, height };
}

/** A dollar amount the way the story shows costs: small amounts keep their cents' fractions. */
export function formatUsd(value: number): string {
	if (!Number.isFinite(value) || value === 0) return "$0";
	if (Math.abs(value) < 0.01) return `$${value.toFixed(4)}`;
	return `$${value.toFixed(2)}`;
}
