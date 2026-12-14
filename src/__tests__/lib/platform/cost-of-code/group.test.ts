import { codeLocation, groupPaths, traceHref } from "@/lib/platform/cost-of-code/group";
import type { CodePath } from "@/lib/platform/cost-of-code/types";

function p(overrides: Partial<CodePath>): CodePath {
	return {
		service: "api", entry: "GET /a", entryKind: "route", operation: "chat", codeFunction: "", codeFile: "", model: "m1", provider: "openai",
		calls: 10, traces: 5, errors: 0, toolCalls: 0, cost: 1, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cachedCalls: 0,
		inputP05: 0, inputP50: 0, outputP90: 0, callsFirst: 0, callsSecond: 0, inputAvgFirst: 0, inputAvgSecond: 0, outputAvgFirst: 0, outputAvgSecond: 0,
		costWithVersion: 0, versions: 0, repository: "", revision: "", codeLine: 0, example: null, ...overrides,
	};
}

const rows = [
	p({ cost: 6, example: { traceId: "t6", spanId: "s6" } }),
	p({ entry: "POST /b", cost: 3, model: "m2" }),
	p({ service: "worker", entry: "", entryKind: "self", cost: 1, codeFile: "jobs.py", codeFunction: "run" }),
];

describe("groupPaths", () => {
	it("keeps the finest grain by default, costliest first, with shares", () => {
		const out = groupPaths(rows, "path");
		expect(out.map((r) => r.cost)).toEqual([6, 3, 1]);
		expect(out[0].share).toBeCloseTo(0.6);
		expect(out[2].code).toBe("jobs.py:run");
	});
	it("adds up by service and keeps the costliest example", () => {
		const out = groupPaths(rows, "service");
		expect(out).toHaveLength(2);
		expect(out[0]).toMatchObject({ service: "api", cost: 9, calls: 20, entry: "", model: "", example: { traceId: "t6", spanId: "s6" } });
	});
	it("adds up by model across services", () => {
		const out = groupPaths(rows, "model");
		expect(out.find((r) => r.model === "m1")).toMatchObject({ cost: 7, service: "" });
	});
	it("handles nothing", () => {
		expect(groupPaths([], "entry")).toEqual([]);
	});
});

describe("codeLocation", () => {
	it("joins whichever halves exist", () => {
		expect(codeLocation({ codeFile: "a.py", codeFunction: "" })).toBe("a.py");
		expect(codeLocation({ codeFile: "", codeFunction: "f" })).toBe("f");
		expect(codeLocation({ codeFile: "", codeFunction: "" })).toBe("");
	});
});

describe("traceHref", () => {
	it("opens the span in the trace view and encodes both ids", () => {
		expect(traceHref({ traceId: "t 1", spanId: "s/1" })).toBe("/telemetry/traces/s%2F1?traceId=t+1&from=%2Fcosts%3Ftab%3Dcode");
	});
});
