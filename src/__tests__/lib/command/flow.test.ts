/**
 * @jest-environment node
 */

// SHIELD: Command center — live connections as a flow: calls end to end,
// kinds keep their color whatever is on screen, same-named apps of two
// projects stay apart, and a selection filters the connections list.

import { buildFlow } from "@/lib/charts/flow";
import { LIVE_KIND_TONES, filterLiveByFlow, liveFlow, liveFlowRecords } from "@/lib/command/flow";
import type { CommandLiveConnection } from "@/lib/command/shared";

const LABELS = { model: "Model", tool: "Tool", host: "Host" };

const conn = (over: Partial<CommandLiveConnection>): CommandLiveConnection => ({
	id: Math.random().toString(36).slice(2),
	projectId: "p1",
	projectName: "Payments",
	app: "checkout",
	databaseConfigId: "db1",
	environment: "prod",
	agentKey: "k",
	kind: "model",
	target: "gpt-4o",
	calls: 10,
	errors: 0,
	lastSeenAt: "2026-10-31T12:00:00Z",
	...over,
});

describe("liveFlowRecords", () => {
	it("walks app -> kind -> target with calls as the width and errors on the side", () => {
		const [r] = liveFlowRecords([conn({ calls: 7, errors: 2 })], LABELS);
		expect(r.value).toBe(7);
		expect(r.flagged).toBe(2);
		expect(r.steps.map((s) => s.label)).toEqual(["checkout", "Model", "gpt-4o"]);
		expect(r.steps[1].tone).toBe(LIVE_KIND_TONES.model);
		expect(r.steps[2].tone).toBe(LIVE_KIND_TONES.model);
	});

	it("keeps a target of the same name under two kinds apart", () => {
		const g = buildFlow(liveFlowRecords([conn({ kind: "host", target: "api" }), conn({ kind: "tool", target: "api" })], LABELS), { otherLabel: "Other" });
		expect(g.nodes.filter((n) => n.column === 2)).toHaveLength(2);
	});

	it("names the project when two projects have an app of the same name", () => {
		const records = liveFlowRecords([conn({}), conn({ projectId: "p2", projectName: "Support" })], LABELS);
		expect(records.map((r) => r.steps[0].label)).toEqual(["checkout · Payments", "checkout · Support"]);
		expect(new Set(records.map((r) => r.steps[0].key)).size).toBe(2);
	});

	it("gives an unknown kind no color slot and its raw name", () => {
		const [r] = liveFlowRecords([conn({ kind: "queue" })], LABELS);
		expect(r.steps[1]).toMatchObject({ label: "queue", tone: null });
	});
});

describe("filterLiveByFlow", () => {
	const rows = [
		conn({ app: "checkout", kind: "model", target: "gpt-4o" }),
		conn({ app: "checkout", kind: "tool", target: "search" }),
		conn({ app: "triage", kind: "model", target: "gpt-4o" }),
	];
	const g = liveFlow(rows, LABELS, "Other");

	it("returns every row without a selection", () => {
		expect(filterLiveByFlow(rows, g, null)).toHaveLength(3);
	});

	it("a target selects every app that called it", () => {
		const out = filterLiveByFlow(rows, g, { type: "node", column: 2, key: "model:gpt-4o" });
		expect(out.map((c) => c.app)).toEqual(["checkout", "triage"]);
	});

	it("a band selects only the rows that walk it", () => {
		const out = filterLiveByFlow(rows, g, { type: "link", from: { column: 0, key: "p1:checkout" }, to: { column: 1, key: "tool" } });
		expect(out.map((c) => c.target)).toEqual(["search"]);
	});
});
