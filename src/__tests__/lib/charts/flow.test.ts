/**
 * @jest-environment node
 */

// SHIELD: investigation charts — the flow builder: one measure end to end,
// busiest nodes kept and the tail folded into Other, and selections that map
// back to exactly the records the chart drew under them.

import { FLOW_OTHER, buildFlow, flowMatches, inSelection, linkSelection, nodeSelection, sameSelection, selectionLabels, type FlowRecord } from "@/lib/charts/flow";

const rec = (a: string, b: string, value: number, flagged = 0): FlowRecord => ({
	steps: [
		{ key: a, label: a.toUpperCase() },
		{ key: b, label: b.toUpperCase(), tone: 2 },
	],
	value,
	flagged,
});

describe("buildFlow", () => {
	it("sums values per node and per link, and keeps flagged apart from the widths", () => {
		const g = buildFlow([rec("a", "x", 5, 1), rec("a", "x", 3), rec("b", "x", 2, 2)], { otherLabel: "Other" });
		expect(g.total).toBe(10);
		expect(g.flagged).toBe(3);
		const x = g.nodes.find((n) => n.id === "1:x")!;
		expect(x.value).toBe(10);
		expect(x.tone).toBe(2);
		expect(g.links).toHaveLength(2);
		const ax = g.links.find((l) => g.nodes[l.source].key === "a")!;
		expect(ax).toMatchObject({ value: 8, flagged: 1, tone: 2 });
	});

	it("keys nodes by column, so the same key in two columns stays two nodes", () => {
		const g = buildFlow([rec("same", "same", 1)], { otherLabel: "Other" });
		expect(g.nodes.map((n) => n.id)).toEqual(["0:same", "1:same"]);
	});

	it("skips records of no value", () => {
		const g = buildFlow([rec("a", "x", 0)], { otherLabel: "Other" });
		expect(g.nodes).toHaveLength(0);
		expect(g.links).toHaveLength(0);
	});

	it("folds the tail of a column into one neutral Other node", () => {
		const records = ["a", "b", "c", "d"].map((k, i) => rec(k, "x", 10 - i));
		const g = buildFlow(records, { maxPerColumn: 3, otherLabel: "Other" });
		const first = g.nodes.filter((n) => n.column === 0);
		expect(first.map((n) => n.key)).toEqual(["a", "b", FLOW_OTHER]);
		const other = first.find((n) => n.other)!;
		expect(other).toMatchObject({ label: "Other", tone: null, value: 7 + 8 });
		expect(g.folded[0]).toEqual(["c", "d"]);
	});
});

describe("selections", () => {
	const records = [rec("a", "x", 9), rec("b", "y", 8), rec("c", "x", 1), rec("d", "y", 1)];
	const g = buildFlow(records, { maxPerColumn: 3, otherLabel: "Other" });

	it("a node selects the records that pass it, Other included", () => {
		expect(flowMatches(g, records[0].steps, { type: "node", column: 1, key: "x" })).toBe(true);
		expect(flowMatches(g, records[1].steps, { type: "node", column: 1, key: "x" })).toBe(false);
		const other = { type: "node" as const, column: 0, key: FLOW_OTHER };
		expect(records.map((r) => flowMatches(g, r.steps, other))).toEqual([false, false, true, true]);
	});

	it("a link selects only the records that walk it", () => {
		const link = g.links.find((l) => g.nodes[l.source].key === FLOW_OTHER && g.nodes[l.target].key === "y")!;
		const sel = linkSelection(g, link);
		expect(records.map((r) => flowMatches(g, r.steps, sel))).toEqual([false, false, false, true]);
		expect(selectionLabels(g, sel)).toEqual(["Other", "Y"]);
	});

	it("no selection matches everything; a stale one has no labels", () => {
		expect(flowMatches(g, records[2].steps, null)).toBe(true);
		expect(selectionLabels(g, { type: "node", column: 0, key: "gone" })).toBeNull();
	});

	it("compares and highlights selections", () => {
		const a = nodeSelection(g.nodes[0]);
		expect(sameSelection(a, nodeSelection(g.nodes[0]))).toBe(true);
		expect(sameSelection(a, null)).toBe(false);
		expect(sameSelection(null, null)).toBe(true);
		const touching = g.links.filter((l) => inSelection(g, a, { link: l }));
		expect(touching.every((l) => l.source === 0)).toBe(true);
		expect(inSelection(g, null, { node: 3 })).toBe(true);
	});
});
