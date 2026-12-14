/**
 * @jest-environment node
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { codeScanFinding: { findMany: jest.fn() }, codeScan: { count: jest.fn() } } }));
jest.mock("@/lib/infrastructure/read", () => ({ read: jest.fn() }));
jest.mock("@/lib/platform/compute-cost/read", () => ({ readComputeCosts: jest.fn() }));
jest.mock("@/helpers/server/platform", () => ({ EXCLUDE_CODING_AGENT_WHERE: "1" }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import prisma from "@/lib/prisma";
import { read } from "@/lib/infrastructure/read";
import { readComputeCosts } from "@/lib/platform/compute-cost/read";
import { MAX_COST_PATTERNS, readCostPatterns } from "@/lib/platform/cost-of-code/patterns";

const findMany = prisma.codeScanFinding.findMany as jest.Mock;
const count = prisma.codeScan.count as jest.Mock;
const ch = read as jest.Mock;
const compute = readComputeCosts as jest.Mock;
const scan = { targetName: "github.com/acme/shop", commit: "abc1234", createdAt: new Date("2026-11-06T10:00:00Z") };
const row = (over: Record<string, unknown>) => ({ fingerprint: "f", app: "shop", ruleId: "cost.select-star", title: "SELECT * reads every column", severity: "LOW", file: "src/a.ts", line: 3, scan, ...over });

beforeEach(() => {
	findMany.mockReset();
	count.mockReset();
	count.mockResolvedValue(1);
	ch.mockReset();
	ch.mockResolvedValue([]);
	compute.mockReset();
	compute.mockResolvedValue({ apps: [] });
});

describe("costly code patterns", () => {
	it("reads only this project's cost findings and puts the higher-impact ones first", async () => {
		findMany.mockResolvedValue([row({ fingerprint: "a" }), row({ fingerprint: "b", ruleId: "cost.db-query-in-loop", title: "N+1", severity: "MEDIUM", line: 9 })]);
		const out = await readCostPatterns("cfg_a");
		expect(findMany.mock.calls[0][0].where).toEqual({ databaseConfigId: "cfg_a", kind: "cost" });
		// Nothing ran: ordered by usual impact.
		expect(out.findings.map((f) => f.fingerprint)).toEqual(["b", "a"]);
		expect(out.byRule).toEqual([
			{ ruleId: "cost.db-query-in-loop", title: "N+1", count: 1 },
			{ ruleId: "cost.select-star", title: "SELECT * reads every column", count: 1 },
		]);
		expect(out.findings[0]).toMatchObject({ target: "github.com/acme/shop", commit: "abc1234", scannedAt: "2026-11-06T10:00:00.000Z" });
		expect(out).toMatchObject({ truncated: false, noScans: false });
	});

	it("says when nothing was scanned, and when there were more than it keeps", async () => {
		count.mockResolvedValue(0);
		findMany.mockResolvedValue([]);
		expect((await readCostPatterns("cfg_a")).noScans).toBe(true);
		findMany.mockResolvedValue(Array.from({ length: MAX_COST_PATTERNS + 1 }, (_, i) => row({ fingerprint: String(i) })));
		const out = await readCostPatterns("cfg_a");
		expect(out.truncated).toBe(true);
		expect(out.findings).toHaveLength(MAX_COST_PATTERNS);
	});

	it("ranks findings by what their call site cost at runtime, before those never seen running", async () => {
		findMany.mockResolvedValue([
			row({ fingerprint: "n1", ruleId: "cost.db-query-in-loop", severity: "MEDIUM", file: "src/a.ts", line: 9 }),
			row({ fingerprint: "s1", file: "src/b.ts", line: 3 }),
		]);
		compute.mockResolvedValue({ apps: [{ app: "shop", cost: 100 }] });
		ch.mockImplementation(async (_t: string, q: { sql: string }) =>
			q.sql.includes("code.file.path")
				? [{ app: "shop", file: "dist/b.js", line: 4, calls: "500", durationNs: "50000000000", aiCost: 0 }]
				: [{ app: "shop", requests: 1000, durationNs: "1000000000000" }]
		);
		const out = await readCostPatterns("cfg_a", new Date("2026-11-08T00:00:00Z"));
		expect(out.findings.map((f) => f.fingerprint)).toEqual(["s1", "n1"]);
		// 50 s of the app's 1,000 s of request time, at $100: $5.
		expect(out.findings[0].runtime).toMatchObject({ calls: 500, seconds: 50, computeCost: 5, cost: 5 });
		expect(out.findings[1].runtime).toBeNull();
		expect(out.runtime).toMatchObject({ matched: 1, cost: 5, unavailable: false });
	});

	it("still lists the findings when the runtime cannot be read", async () => {
		findMany.mockResolvedValue([row({ fingerprint: "a" })]);
		ch.mockRejectedValue(new Error("clickhouse down"));
		const out = await readCostPatterns("cfg_a");
		expect(out.findings).toHaveLength(1);
		expect(out.runtime.unavailable).toBe(true);
	});
});
