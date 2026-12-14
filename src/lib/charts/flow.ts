// SHIELD: investigation charts — weighted flows (Sankey) built from records.
//
// Pure and client-safe. Each record walks the same columns in order (for
// example app -> kind -> target) and carries one measure, so every link in a
// graph is the same measure and the same unit. Columns keep their busiest
// nodes; the rest fold into one "Other" node per column, never a new color.
// A selection (a node or a link) maps back to the records under it, so a
// click on the chart filters the list beside it to exactly what it drew.

export const FLOW_OTHER = "__other__";

/** One position of a record: a stable key, what to show, and an optional color slot (1-8). */
export type FlowStep = { key: string; label: string; detail?: string; tone?: number | null };

export type FlowRecord = {
	steps: FlowStep[];
	/** The measure the widths show. */
	value: number;
	/** A second count the tooltip and table show (errors, blocked); never a width. */
	flagged?: number;
};

export type FlowNode = {
	/** `${column}:${key}`, unique across columns so the graph stays acyclic. */
	id: string;
	column: number;
	key: string;
	label: string;
	detail?: string;
	tone: number | null;
	value: number;
	flagged: number;
	other: boolean;
};

export type FlowLink = { source: number; target: number; value: number; flagged: number; tone: number | null };

export type FlowGraph = {
	nodes: FlowNode[];
	links: FlowLink[];
	total: number;
	flagged: number;
	/** Per column, the keys folded into its Other node. */
	folded: string[][];
};

export type FlowSelection =
	| { type: "node"; column: number; key: string }
	| { type: "link"; from: { column: number; key: string }; to: { column: number; key: string } };

const nodeId = (column: number, key: string) => `${column}:${key}`;

/**
 * Builds the graph. `maxPerColumn` caps each column (Other included); records
 * of no value are skipped, since a zero-width link draws nothing.
 */
export function buildFlow(records: FlowRecord[], options: { maxPerColumn?: number; otherLabel: string }): FlowGraph {
	const max = Math.max(2, options.maxPerColumn ?? 8);
	const kept = records.filter((r) => r.value > 0 && r.steps.length >= 2);
	const columns = kept.reduce((n, r) => Math.max(n, r.steps.length), 0);

	// Busiest keys per column; the tail folds into Other.
	const keep: Set<string>[] = [];
	const folded: string[][] = [];
	for (let c = 0; c < columns; c++) {
		const totals = new Map<string, number>();
		for (const r of kept) {
			const step = r.steps[c];
			if (step) totals.set(step.key, (totals.get(step.key) ?? 0) + r.value);
		}
		const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k]) => k);
		const fits = ranked.length <= max;
		keep.push(new Set(fits ? ranked : ranked.slice(0, max - 1)));
		folded.push(fits ? [] : ranked.slice(max - 1));
	}

	const nodes: FlowNode[] = [];
	const index = new Map<string, number>();
	const links = new Map<string, FlowLink>();
	const nodeFor = (column: number, step: FlowStep) => {
		const other = !keep[column].has(step.key);
		const key = other ? FLOW_OTHER : step.key;
		const id = nodeId(column, key);
		let i = index.get(id);
		if (i === undefined) {
			i = nodes.length;
			index.set(id, i);
			nodes.push({
				id,
				column,
				key,
				label: other ? options.otherLabel : step.label,
				detail: other ? undefined : step.detail,
				tone: other ? null : step.tone ?? null,
				value: 0,
				flagged: 0,
				other,
			});
		}
		return i;
	};

	let total = 0;
	let flagged = 0;
	for (const r of kept) {
		total += r.value;
		flagged += r.flagged ?? 0;
		const path = r.steps.map((s, c) => nodeFor(c, s));
		// A node's value is what flows through it: count each record once per node.
		for (const i of path) {
			nodes[i].value += r.value;
			nodes[i].flagged += r.flagged ?? 0;
		}
		for (let c = 0; c + 1 < path.length; c++) {
			const id = `${path[c]}>${path[c + 1]}`;
			const link = links.get(id) ?? { source: path[c], target: path[c + 1], value: 0, flagged: 0, tone: null };
			link.value += r.value;
			link.flagged += r.flagged ?? 0;
			// The link wears the color of the step it leads into, else of where it came from.
			link.tone = nodes[path[c + 1]].tone ?? nodes[path[c]].tone ?? r.steps[c + 1].tone ?? null;
			links.set(id, link);
		}
	}
	return { nodes, links: [...links.values()], total, flagged, folded };
}

/** The node key a record's step shows as: its own key, or Other when folded. */
const shownKey = (graph: FlowGraph, column: number, key: string) => (graph.folded[column]?.includes(key) ? FLOW_OTHER : key);

/** Whether the record is under the selection (a node it passes, or a link it walks). */
export function flowMatches(graph: FlowGraph, steps: Pick<FlowStep, "key">[], selection: FlowSelection | null): boolean {
	if (!selection) return true;
	const at = (column: number) => (steps[column] ? shownKey(graph, column, steps[column].key) : null);
	if (selection.type === "node") return at(selection.column) === selection.key;
	return at(selection.from.column) === selection.from.key && at(selection.to.column) === selection.to.key;
}

/** The selection a node or link of the graph stands for. */
export const nodeSelection = (node: FlowNode): FlowSelection => ({ type: "node", column: node.column, key: node.key });
export const linkSelection = (graph: FlowGraph, link: FlowLink): FlowSelection => {
	const from = graph.nodes[link.source];
	const to = graph.nodes[link.target];
	return { type: "link", from: { column: from.column, key: from.key }, to: { column: to.column, key: to.key } };
};

const samePlace = (a: { column: number; key: string }, b: { column: number; key: string }) => a.column === b.column && a.key === b.key;

export function sameSelection(a: FlowSelection | null, b: FlowSelection | null): boolean {
	if (!a || !b) return a === b;
	if (a.type === "node" && b.type === "node") return samePlace(a, b);
	if (a.type === "link" && b.type === "link") return samePlace(a.from, b.from) && samePlace(a.to, b.to);
	return false;
}

/** Whether a node or link is part of the selection, so the chart can dim the rest. */
export function inSelection(graph: FlowGraph, selection: FlowSelection | null, part: { node: number } | { link: FlowLink }): boolean {
	if (!selection) return true;
	if ("node" in part) {
		const n = graph.nodes[part.node];
		if (selection.type === "node") return n.column === selection.column && n.key === selection.key;
		return (n.column === selection.from.column && n.key === selection.from.key) || (n.column === selection.to.column && n.key === selection.to.key);
	}
	const from = graph.nodes[part.link.source];
	const to = graph.nodes[part.link.target];
	if (selection.type === "link") return sameSelection(linkSelection(graph, part.link), selection);
	return (from.column === selection.column && from.key === selection.key) || (to.column === selection.column && to.key === selection.key);
}

/** The labels of a selection, for the chip that shows it. Null when the graph no longer holds it. */
export function selectionLabels(graph: FlowGraph, selection: FlowSelection): string[] | null {
	const find = (column: number, key: string) => graph.nodes.find((n) => n.column === column && n.key === key)?.label ?? null;
	if (selection.type === "node") {
		const label = find(selection.column, selection.key);
		return label === null ? null : [label];
	}
	const from = find(selection.from.column, selection.from.key);
	const to = find(selection.to.column, selection.to.key);
	return from === null || to === null ? null : [from, to];
}
