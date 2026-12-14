jest.mock("@/lib/platform/common", () => ({
	connectorDataCollector: jest.fn(),
}));

import { connectorDataCollector } from "@/lib/platform/common";
import { listCostFindings, listRework, parseTier, scorecardAiCode, summariseAiCode, windowFrom } from "@/lib/platform/ai-code/queries";
import { DEFAULT_AI_CODE_SETTINGS, normaliseAiCodeSettings, reworkCost } from "@/lib/platform/ai-code/settings";

const collector = connectorDataCollector as jest.Mock;
const window = { since: new Date("2026-09-01T00:00:00Z"), until: new Date("2026-09-30T00:00:00Z") };

beforeEach(() => {
	jest.clearAllMocks();
	collector.mockResolvedValue({ data: [], err: null });
});

describe("summariseAiCode", () => {
	it("costs only the lines a person had to fix, and leaves churn out", async () => {
		collector.mockImplementation(async ({ query }: { query: string }) => {
			if (query.includes("uniqExact(repo_key, file_path, fingerprint)")) return { err: null, data: [{ lines: "1000", sessions: "12" }] };
			if (query.includes("GROUP BY author_kind, tier")) {
				return {
					err: null,
					data: [
						{ author_kind: "human", tier: "high", events: "2", lines: "40", minutes_measured: "90", measured_lines: "40" },
						{ author_kind: "human", tier: "medium", events: "5", lines: "60", minutes_measured: "0", measured_lines: "0" },
						{ author_kind: "human", tier: "low", events: "9", lines: "300", minutes_measured: "500", measured_lines: "300" },
						{ author_kind: "agent", tier: "medium", events: "3", lines: "20", minutes_measured: "0", measured_lines: "0" },
					],
				};
			}
			if (query.includes("GROUP BY cost_driver, author_kind")) return { err: null, data: [{ cost_driver: "db_iops", author_kind: "agent", findings: "7" }, { cost_driver: "db_iops", author_kind: "human", findings: "2" }] };
			if (query.includes("GROUP BY author_kind")) return { err: null, data: [{ author_kind: "agent", findings: "7" }, { author_kind: "human", findings: "2" }] };
			return { err: null, data: [] };
		});

		const summary = await summariseAiCode("db-1", window, { hourlyRate: 120, minutesPerLine: 3, windowDays: 30, prChecks: false, minutesPerWrittenLine: null });
		expect(summary.aiLinesWritten).toBe(1000);
		expect(summary.aiSessions).toBe(12);
		expect(summary.aiLinesReworked).toBe(100);
		expect(summary.aiLinesChurned).toBe(300);
		expect(summary.reworkEvents).toEqual({ high: 2, medium: 5, low: 9 });
		expect(summary.agentFixEvents).toBe(3);
		expect(summary.reworkRate).toBeCloseTo(0.1);
		// 40 lines measured at 90 min, 60 lines estimated at 3 min: 1.5 h + 3 h. Churn's minutes are not costed.
		expect(summary.reworkHours).toBeCloseTo(4.5);
		expect(summary.reworkHoursMeasured).toBeCloseTo(1.5);
		expect(summary.measuredShare).toBeCloseTo(0.4);
		expect(summary.reworkCost).toBeCloseTo(540);
		expect(summary.findings).toEqual({ agent: 7, human: 2 });
		expect(summary.findingsByDriver).toEqual([{ driver: "db_iops", agent: 7, human: 2 }]);
	});

	// SHIELD: cost by repository — each repository's rework hours by the same rule as the total.
	it("gives each repository its rework hours, measured first and per line for the rest", async () => {
		collector.mockImplementation(async ({ query }: { query: string }) => {
			if (query.includes("GROUP BY repo_key") && query.includes("ai_lines_changed")) {
				return { err: null, data: [{ repo_key: "github.com/acme/shop", events: "3", lines: "50", minutes_measured: "30", measured_lines: "10" }] };
			}
			return { err: null, data: [] };
		});
		const summary = await summariseAiCode("db-1", window, { hourlyRate: 100, minutesPerLine: 3, windowDays: 30, prChecks: false, minutesPerWrittenLine: null });
		const shop = summary.repos.find((r) => r.repoKey === "github.com/acme/shop")!;
		// 30 measured minutes plus 40 lines at 3 minutes: 0.5 h + 2 h.
		expect(shop.reworkHours).toBeCloseTo(2.5);
		expect(shop.aiLinesReworked).toBe(50);
	});

	// ClickHouse resolves an alias before a column of the same name. Aliasing
	// sum(measured_minutes) as measured_minutes made the sumIf beside it read the
	// sum, and every summary failed with "aggregate function inside another".
	it("never aliases an aggregate with the name of a column the query also reads", async () => {
		await summariseAiCode("db-1", window, DEFAULT_AI_CODE_SETTINGS);
		for (const [{ query }] of collector.mock.calls as [{ query: string }][]) {
			for (const [, inner, alias] of Array.from(query.matchAll(/\b[a-zA-Z]+\(([a-z_]+)\) AS ([a-z_]+)/g))) {
				if (inner !== alias) continue;
				const uses = query.split(new RegExp(`\\b${alias}\\b`)).length - 1;
				expect({ query, alias, uses }).toEqual({ query, alias, uses: 2 });
			}
		}
	});

	it("reads as empty, not broken, before the tables exist", async () => {
		collector.mockResolvedValue({ err: new Error("Unknown table expression identifier 'shield360_ai_code_rework'"), data: null });
		const summary = await summariseAiCode("db-1", window, DEFAULT_AI_CODE_SETTINGS);
		expect(summary.aiLinesWritten).toBe(0);
		expect(summary.reworkRate).toBeNull();
		expect(summary.reworkCost).toBeNull();
	});
});

describe("the lists", () => {
	it("scope every read to the tenant and the window", async () => {
		await listRework("db-1", window, { tier: "high", repoKey: "github.com/acme/app", authorKind: "human", limit: 5 });
		await listCostFindings("db-1", window, { authorKind: "agent" });
		for (const [params] of collector.mock.calls) {
			expect(params.query).toContain("database_config_id = 'db-1'");
			expect(params.query).toContain("committed_at >= parseDateTime64BestEffort('2026-09-01 00:00:00.000', 3)");
		}
		expect(collector.mock.calls[0][0].query).toContain("tier = 'high'");
		expect(collector.mock.calls[0][0].query).toContain("repo_key = 'github.com/acme/app'");
		expect(collector.mock.calls[0][0].query).toContain("LIMIT 5");
		expect(collector.mock.calls[1][0].query).toContain("author_kind = 'agent'");
	});

	// SHIELD: both lists select toString(committed_at) AS committed_at. ClickHouse resolves
	// an alias before a column of the same name, so an unqualified filter compared a string
	// with a time and every request failed. The filter and the order read the column.
	it("filter and order on the committed_at column, not the string alias", async () => {
		await listRework("db-1", window);
		await listCostFindings("db-1", window);
		for (const [params] of collector.mock.calls) {
			expect(params.query).toContain("toString(committed_at) AS committed_at");
			expect(params.query).toMatch(/FROM \S+ AS t FINAL/);
			expect(params.query).toContain("t.committed_at >= parseDateTime64BestEffort(");
			expect(params.query).toContain("t.committed_at <= parseDateTime64BestEffort(");
			expect(params.query).toMatch(/ASC, t\.committed_at DESC/);
			expect(params.query).not.toMatch(/(?<![.\w])committed_at (>=|<=|DESC)/);
		}
	});

	it("only accepts a tier it knows", () => {
		expect(parseTier("high")).toBe("high");
		expect(parseTier("critical")).toBeUndefined();
	});
});

describe("windowFrom", () => {
	it("uses the window asked for, and the last 30 days otherwise", () => {
		const asked = windowFrom({ timeLimit: { start: "2026-09-01T00:00:00Z", end: "2026-09-10T00:00:00Z" } });
		expect(asked.since.toISOString()).toBe("2026-09-01T00:00:00.000Z");
		expect(asked.until.toISOString()).toBe("2026-09-10T00:00:00.000Z");
		const fallback = windowFrom({});
		expect(fallback.until.getTime() - fallback.since.getTime()).toBe(30 * 86400000);
	});
});

describe("settings", () => {
	it("falls back to the defaults for anything out of range", () => {
		expect(normaliseAiCodeSettings({ hourlyRate: -1, minutesPerLine: 1000, windowDays: 0 })).toEqual(DEFAULT_AI_CODE_SETTINGS);
		expect(normaliseAiCodeSettings({ hourlyRate: "150", minutesPerLine: 2.5, windowDays: 14 })).toEqual({ hourlyRate: 150, minutesPerLine: 2.5, windowDays: 14, prChecks: false, minutesPerWrittenLine: null });
		expect(normaliseAiCodeSettings({ prChecks: true }).prChecks).toBe(true);
		expect(normaliseAiCodeSettings({ prChecks: 1 }).prChecks).toBe(true);
	});

	it("shows hours without money until a rate is set", () => {
		expect(reworkCost(DEFAULT_AI_CODE_SETTINGS, 100)).toEqual({ hours: 5, cost: null });
		expect(reworkCost({ ...DEFAULT_AI_CODE_SETTINGS, hourlyRate: 100 }, 100)).toEqual({ hours: 5, cost: 500 });
	});
});

describe("scorecardAiCode", () => {
	it("cuts written and reworked lines by vendor, model and permission mode, and rates each key", async () => {
		collector.mockImplementation(async ({ query }: { query: string }) => {
			if (query.includes("SELECT vendor AS key")) return { err: null, data: [{ key: "claude-code", lines: "800" }, { key: "cursor", lines: "200" }] };
			if (query.includes("arrayJoin(vendors) AS key")) return { err: null, data: [{ key: "claude-code", lines: "40", events: "4" }] };
			if (query.includes("SELECT model AS key")) return { err: null, data: [{ key: "", lines: "1000" }] };
			if (query.includes("arrayJoin(ai_models) AS key")) return { err: null, data: [{ key: "", lines: "40", events: "4" }] };
			if (query.includes("SELECT permission_mode AS key")) return { err: null, data: [{ key: "acceptEdits", lines: "600" }, { key: "default", lines: "400" }] };
			if (query.includes("arrayJoin(ai_permission_modes) AS key")) return { err: null, data: [{ key: "acceptEdits", lines: "36", events: "3" }, { key: "default", lines: "4", events: "1" }] };
			return { err: null, data: [] };
		});
		const rows = await scorecardAiCode("db-1", window);
		expect(rows.find((r) => r.dimension === "vendor" && r.key === "claude-code")).toMatchObject({ aiLinesWritten: 800, aiLinesReworked: 40, reworkEvents: 4, reworkRate: 0.05 });
		expect(rows.find((r) => r.dimension === "vendor" && r.key === "cursor")).toMatchObject({ aiLinesWritten: 200, aiLinesReworked: 0, reworkRate: 0 });
		expect(rows.find((r) => r.dimension === "model")?.key).toBe("unknown");
		expect(rows.find((r) => r.dimension === "permission_mode" && r.key === "acceptEdits")?.reworkRate).toBeCloseTo(0.06);
		expect(rows.find((r) => r.dimension === "permission_mode" && r.key === "default")?.reworkRate).toBeCloseTo(0.01);
		for (const [params] of collector.mock.calls) expect(params.query).toContain("database_config_id = 'db-1'");
	});
});
