/**
 * @jest-environment node
 *
 * SHIELD: cost behind everything — labels, ids, the query a list sends, and
 * which workspace reads which kinds.
 */
import {
	COST_KINDS_BY_WORKSPACE,
	MAX_COST_IDS,
	costIdsOf,
	costOf,
	entityCostQuery,
	formatCost,
	moneyCostOf,
	perThousandChange,
	usageCostOf,
} from "@/lib/platform/cost/entity-cost-shared";
import { caseCostOf, storyCostOf } from "@/lib/platform/cost/story-cost";

describe("labels", () => {
	it("a figure is billed only when every part is an invoice as billed", () => {
		expect(costOf([{ source: "bill", amount: 5 }])?.label).toBe("billed");
		expect(costOf([{ source: "bill", amount: 5 }, { source: "ai_usage", amount: 1 }])?.label).toBe("estimated");
		expect(costOf([{ source: "compute", amount: 2, basis: "billed" }])?.label).toBe("estimated");
		expect(costOf([{ source: "ledger", amount: 2 }])?.label).toBe("estimated");
	});

	it("nothing priced is no figure, and parts at zero are left out", () => {
		expect(costOf([{ source: "ai_usage", amount: 0 }])).toBeNull();
		expect(costOf([{ source: "ai_usage", amount: Number.NaN }])).toBeNull();
		expect(costOf([{ source: "ai_usage", amount: 0 }, { source: "compute", amount: 1 }])?.parts).toEqual([{ source: "compute", amount: 1 }]);
	});

	it("Finance's figures keep the basis they were given with", () => {
		const w = { start: "2026-11-01T00:00:00Z", end: "2026-11-17T00:00:00Z" };
		expect(moneyCostOf(10, "billed", w)).toEqual({ amount: 10, label: "billed", parts: [{ source: "bill", amount: 10 }], window: w });
		expect(moneyCostOf(10, "estimated", w, "compute")?.parts).toEqual([{ source: "compute", amount: 10 }]);
		expect(moneyCostOf(10, "mixed", w)?.label).toBe("estimated");
		expect(moneyCostOf(10, "forecast", w)).toBeNull();
	});

	it("a release's figure and its change per 1,000 calls", () => {
		expect(usageCostOf(2, 1000)?.perThousand).toBe(2);
		expect(perThousandChange({ cost: 3, calls: 1000 }, { cost: 2, calls: 1000 })).toBe(1);
		expect(perThousandChange({ cost: 3, calls: 1000 }, null)).toBeNull();
		expect(perThousandChange({ cost: 0, calls: 1000 }, { cost: 0, calls: 10 })).toBeNull();
	});

	it("a case's figure is its attack story's totals over the story's window", () => {
		const window = { start: "2026-11-17T10:00:00Z", end: "2026-11-17T12:00:00Z" };
		expect(caseCostOf({ totals: { aiUsd: 0.5, aiTokens: 10, computeUsd: 0.25, serverMs: 5 }, window })).toEqual({
			amount: 0.75,
			label: "estimated",
			parts: [{ source: "ai_usage", amount: 0.5 }, { source: "compute_share", amount: 0.25 }],
			window,
		});
		expect(storyCostOf({ aiUsd: 0, aiTokens: 0, computeUsd: null, serverMs: 0 })).toBeNull();
		expect(caseCostOf(null)).toBeNull();
	});

	it("small amounts keep four digits", () => {
		expect(formatCost(0.0042)).toBe("$0.0042");
		expect(formatCost(12.5)).toBe("$12.50");
	});
});

describe("ids and the list's query", () => {
	it("checks each id by its kind, drops repeats, and refuses too many", () => {
		expect(costIdsOf("trace", ["ABCDABCDABCDABCD", "abcdabcdabcdabcd"])).toEqual(["abcdabcdabcdabcd"]);
		expect(costIdsOf("trace", ["not-a-trace"])).toBeNull();
		expect(costIdsOf("ai_asset", ["app:checkout", "model:gpt-4o"])).toHaveLength(2);
		expect(costIdsOf("ai_asset", ["vendor:openai"])).toBeNull();
		expect(costIdsOf("service", ["ok", "bad\u0000"])).toBeNull();
		expect(costIdsOf("service", [])).toBeNull();
		expect(costIdsOf("service", Array.from({ length: MAX_COST_IDS + 1 }, (_, i) => `s${i}`))).toBeNull();
	});

	it("sorts the ids so a re-sorted list asks the same question", () => {
		const a = entityCostQuery({ kind: "service", ids: ["b", "a", "a"], range: "1h" });
		const b = entityCostQuery({ kind: "service", ids: ["a", "b"], range: "1h" });
		expect(a).toBe(b);
		expect(a).toBe("kind=service&id=a&id=b&range=1h");
	});
});

describe("workspaces", () => {
	it("each workspace reads only its own entities; nobody but Finance has people's or teams' spend", () => {
		const all = Object.values(COST_KINDS_BY_WORKSPACE).flat() as string[];
		expect(all).not.toContain("person");
		expect(all).not.toContain("team");
		expect(COST_KINDS_BY_WORKSPACE.engineering).toEqual(["service", "endpoint", "host", "workload", "trace", "model"]);
		expect(COST_KINDS_BY_WORKSPACE.security).toEqual(expect.arrayContaining(["case", "ai_asset"]));
		expect(COST_KINDS_BY_WORKSPACE.finance).toEqual([]);
	});
});
