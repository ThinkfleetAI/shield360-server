// SHIELD: log triage — the reads stay bounded: every set is sampled with a
// LIMIT, the window is clamped, every key and value is a bound parameter, the
// query budget stops further reads, and partial results say why.
const mockRun = jest.fn();
const mockReader = jest.fn();
const mockBuiltIn = jest.fn();

jest.mock("@/lib/platform/filter-query/counts", () => ({
	reader: (...args: unknown[]) => mockReader(...args),
	builtInDbConfig: (...args: unknown[]) => mockBuiltIn(...args),
}));
jest.mock("@/lib/platform/connectors/datasource/facade", () => ({ facadeErrorMessage: (e: unknown) => String(e) }));

import { MODE_SETTINGS, MODE_WINDOW_MS, QueryBudget, readLogGroups, readTriage, modeWindow, TRIAGE_SAMPLE_ROWS, GROUP_SAMPLE_ROWS, TRIAGE_FIELD_CAP, TRIAGE_TOP_PER_FIELD } from "@/lib/platform/triage/read";
import type { MetricParams } from "@/lib/platform/common";

const EVIL = "x') OR 1=1 --";
const timeLimit = { type: "CUSTOM", start: "2026-11-01T00:00:00.000Z", end: "2026-11-08T00:00:00.000Z" };
const params = (clauses: unknown[] = []) => ({ timeLimit, selectedConfig: { filterClauses: clauses } }) as unknown as MetricParams;
let bound: Record<string, unknown>;

beforeEach(() => {
	mockRun.mockReset();
	mockBuiltIn.mockReset().mockResolvedValue({ dbConfigId: "cfg-1" });
	mockReader.mockReset().mockImplementation(async (_signal: string, p: MetricParams, b: Record<string, unknown>) => {
		bound = b;
		b.start = (p.timeLimit as any).start;
		b.end = (p.timeLimit as any).end;
		const clauses = (p.selectedConfig as any).filterClauses as unknown[];
		b.filter_clauses = clauses;
		return { from: "otel_logs", where: "Timestamp >= {start:String} AND Timestamp <= {end:String}", run: (q: string) => mockRun(q) };
	});
});

const queries = () => mockRun.mock.calls.map((c) => String(c[0]));

describe("modeWindow", () => {
	it("keeps the newest 24 hours of a longer range and says so", () => {
		const w = modeWindow(timeLimit as any);
		expect(w.clamped).toBe(true);
		expect(new Date(w.end).getTime() - new Date(w.start).getTime()).toBe(MODE_WINDOW_MS);
		expect(w.end).toBe(timeLimit.end);
		expect(modeWindow({ start: "2026-11-07T23:00:00.000Z", end: timeLimit.end } as any).clamped).toBe(false);
	});
});

describe("readTriage", () => {
	function answers() {
		mockRun.mockImplementation(async (q: string) => {
			if (q.includes("AS target") && q.includes("AS baseline")) return { data: [{ target: 100, baseline: 1000 }] };
			if (q.includes("mapKeys")) return { data: [{ scope: "attribute", key: "http.route", c: 90 }, { scope: "resource", key: "bad key!", c: 5 }] };
			if (q.includes("has({tf_values")) return { data: [{ scope: "attribute", key: "http.route", value: "/pay", c: 40 }] };
			return { data: [{ scope: "attribute", key: "http.route", value: "/pay", c: 62 }, { scope: "field", key: "service", value: "checkout", c: 3 }] };
		});
	}

	it("compares errors with the same filter, sampled and bound, and ranks the values", async () => {
		answers();
		const clauses = [{ scope: "attribute", key: "user.note", op: "is", values: [EVIL] }];
		const res = await readTriage("logs", params(clauses), { kind: "errors" });
		expect(res.err).toBeNull();
		expect(res.rows).toEqual([expect.objectContaining({ key: "http.route", value: "/pay", targetCount: 62, baselineCount: 40, targetShare: 0.62, baselineShare: 0.04 })]);
		expect(res.partial).toEqual(["window"]);
		// The window was clamped before the where clause was built.
		const read = mockReader.mock.calls[0][1] as MetricParams;
		expect(new Date((read.timeLimit as any).end).getTime() - new Date((read.timeLimit as any).start).getTime()).toBe(MODE_WINDOW_MS);
		expect(mockReader.mock.calls[0][4]).toBe(MODE_SETTINGS);
		// Every query: sampled sets, no person-typed text, a LIMIT.
		expect(queries()).toHaveLength(4);
		for (const q of queries()) {
			expect(q).not.toContain(EVIL);
			expect(q).not.toContain("/pay");
			expect(q).toContain(`LIMIT ${TRIAGE_SAMPLE_ROWS}`);
		}
		// The grouped reads end with their own LIMIT too (the first only counts the samples).
		for (const q of queries().slice(1)) expect(q.trim()).toMatch(/LIMIT \d+( BY scope, key)?$/);
		expect(queries()[1]).toContain(`LIMIT ${TRIAGE_FIELD_CAP}`);
		expect(queries()[2]).toContain(`LIMIT ${TRIAGE_TOP_PER_FIELD} BY scope, key`);
		// The target is the error condition; the keys and values are bound.
		expect(queries()[0]).toContain("IN ('error', 'fatal')");
		expect(bound.tf_key).toEqual(["service", "scope_name", "http.route"]);
		expect(bound.tf_values).toEqual(["attribute|http.route|/pay", "field|service|checkout"]);
		// Severity is the target's own field: never a candidate. A key no clause could name is skipped.
		expect(bound.tf_key).not.toContain("severity");
		expect(bound.tf_key).not.toContain("bad key!");
	});

	it("uses a chosen clause as the target and leaves it out of the baseline", async () => {
		answers();
		const target = { scope: "field", key: "service", op: "is", values: ["checkout"] } as const;
		const other = { scope: "attribute", key: "region", op: "is", values: ["eu"] } as const;
		await readTriage("logs", params([target, other]), { kind: "clause", clause: { ...target, values: ["checkout"] } });
		expect((mockReader.mock.calls[0][1] as any).selectedConfig.filterClauses).toEqual([other]);
		expect(queries()[0]).toContain("{tt0_v:Array(String)}");
		expect(bound.tt0_v).toEqual(["checkout"]);
		expect(bound.tf_key).not.toContain("service");
	});

	it("stops at the query budget and labels the result partial", async () => {
		answers();
		const res = await readTriage("logs", params(), { kind: "errors" }, new QueryBudget(2));
		expect(queries()).toHaveLength(2);
		expect(res.rows).toEqual([]);
		expect(res.partial).toEqual(expect.arrayContaining(["budget", "window"]));
	});

	it("stops at the deadline", async () => {
		answers();
		let now = 0;
		const budget = new QueryBudget(4, 1000, () => now);
		mockRun.mockImplementationOnce(async () => {
			now = 5000;
			return { data: [{ target: 10, baseline: 10 }] };
		});
		const res = await readTriage("logs", params(), { kind: "errors" }, budget);
		expect(queries()).toHaveLength(1);
		expect(res.partial).toContain("budget");
	});

	it("labels sampled sets", async () => {
		mockRun.mockImplementation(async (q: string) => (q.includes("AS baseline") ? { data: [{ target: 10, baseline: TRIAGE_SAMPLE_ROWS }] } : { data: [] }));
		const res = await readTriage("logs", params(), { kind: "errors" });
		expect(res.partial).toContain("sampled");
	});

	it("reads error spans against all spans", async () => {
		answers();
		await readTriage("traces", params(), { kind: "errors" });
		expect(queries()[0]).toContain("StatusCode IN ('Error', 'STATUS_CODE_ERROR')");
		expect(queries()[1]).toContain("mapKeys(SpanAttributes)");
		expect(bound.tf_key).toEqual(expect.arrayContaining(["service", "span_name"]));
		expect(bound.tf_key).not.toContain("status");
	});

	it("answers unsupported for a source that is not the built-in database, without reading", async () => {
		mockBuiltIn.mockResolvedValue(null);
		const res = await readTriage("logs", params(), { kind: "errors" });
		expect(res.unsupported).toBe(true);
		expect(mockRun).not.toHaveBeenCalled();
	});

	it("passes a read error on", async () => {
		mockRun.mockResolvedValue({ err: "boom" });
		const res = await readTriage("logs", params(), { kind: "errors" });
		expect(res.err).toBe("boom");
	});
});

describe("readLogGroups", () => {
	it("groups a sample by a bound attribute key, with a LIMIT", async () => {
		mockRun.mockImplementation(async (q: string) =>
			q.includes("withValue") ? { data: [{ total: GROUP_SAMPLE_ROWS, withValue: 900 }] } : { data: [{ value: "/pay", count: 600 }, { value: "/home", count: 300 }] }
		);
		const res = await readLogGroups("logs", params(), { scope: "attribute", key: EVIL.replace(/[^a-z]/g, "") || "k" });
		expect(res.groups).toEqual([{ value: "/pay", count: 600 }, { value: "/home", count: 300 }]);
		expect(res.total).toBe(GROUP_SAMPLE_ROWS);
		expect(res.partial).toEqual(["sampled", "window"]);
		for (const q of queries()) {
			expect(q).toContain(`LIMIT ${GROUP_SAMPLE_ROWS}`);
			expect(q).toContain("LogAttributes[{gr_key:String}]");
		}
		expect(queries()[1]).toMatch(/LIMIT 50$/);
	});

	it("groups by a fixed field through the column map", async () => {
		mockRun.mockResolvedValue({ data: [] });
		await readLogGroups("logs", params(), { scope: "field", key: "severity" });
		expect(queries()[0]).toContain("toString(lower(SeverityText)) AS v");
	});
});
