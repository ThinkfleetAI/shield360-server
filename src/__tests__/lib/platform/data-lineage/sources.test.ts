/**
 * @jest-environment node
 *
 * SHIELD: data lineage readers — every query is scoped to the caller's
 * environment, selects identifiers and counts only (never findings, subjects,
 * search text, arguments, prompts, purposes or reasons), resolves resource
 * names within the environment only, and an origin that cannot be read is
 * reported as unavailable rather than failing the report.
 */
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		dataAccessRecord: { findMany: jest.fn(async () => []) },
		toolResource: { findMany: jest.fn(async () => []) },
	},
}));
jest.mock("@/lib/platform/common", () => ({
	OTEL_TRACES_TABLE_NAME: "otel_traces",
	dataCollector: jest.fn(async () => ({ data: [] })),
	intelligenceDataCollector: jest.fn(async () => ({ data: [] })),
}));
jest.mock("@/lib/platform/data-gateway/store", () => ({ listDictionary: jest.fn(async () => []) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
// SHIELD: dataset registry — the declared origin reads the environment's registered datasets.
jest.mock("@/lib/platform/datasets/store", () => ({ listDatasets: jest.fn(async () => []) }));

import prisma from "@/lib/prisma";
import { dataCollector, intelligenceDataCollector } from "@/lib/platform/common";
import { guardQueries, readLineageFlows, toolCallQuery, traceQuery } from "@/lib/platform/data-lineage/sources";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const window = { start: new Date("2026-10-01T00:00:00.000Z"), end: new Date("2026-10-10T00:00:00.000Z") };

beforeEach(() => jest.clearAllMocks());

describe("queries", () => {
	it("scope guard and tool-call reads to the tenant and the window, and never select a value column", () => {
		const { flows, kinds } = guardQueries("cfg_a", window);
		const tools = toolCallQuery("cfg_a", window);
		for (const sql of [flows, kinds, tools]) {
			expect(sql).toContain("database_config_id = 'cfg_a'");
			expect(sql).toContain("2026-10-01 00:00:00");
			expect(sql).toContain("2026-10-10 00:00:00");
		}
		for (const column of ["findings", "fingerprints", "subject", "override_reason", "session_id", "host_name"]) {
			expect(flows).not.toMatch(new RegExp(`\\b${column}\\b`));
			expect(kinds).not.toMatch(new RegExp(`\\b${column}\\b`));
		}
		// The user name is only counted, never selected.
		expect(flows).toMatch(/uniqExactIf\(user_name, user_name != ''\) AS people/);
		expect(flows).toContain("GROUP BY source, target, client, model ORDER BY");
		expect(flows.match(/\buser_name\b/g)).toHaveLength(2);
		for (const column of ["query", "error", "args"]) expect(tools).not.toMatch(new RegExp(`\\b${column}\\b`));
		expect(tools).toContain("resource_kind != 'data'");
	});

	it("refuse to build a query for a malformed tenant", () => {
		expect(() => guardQueries("cfg' OR 1=1 --", window)).toThrow();
		expect(() => toolCallQuery("", window)).toThrow();
	});

	it("read only names from spans: no prompt, completion or tool arguments", () => {
		const sql = traceQuery(window);
		for (const attr of ["gen_ai.prompt", "gen_ai.completion", "gen_ai.tool.call.arguments", "gen_ai.input.messages", "gen_ai.output.messages", "db.statement", "db.query.text"]) {
			expect(sql).not.toContain(attr);
		}
		expect(sql).toContain("x.1 IN ('model', 'tool', 'database')");
	});
});

describe("readLineageFlows", () => {
	it("reads access records of the tenant only, without purpose, reason or filter fields", async () => {
		await readLineageFlows("cfg_a", window, { origins: ["data_gateway"] });
		const args = mocked(prisma.dataAccessRecord.findMany).mock.calls[0][0];
		expect(args.where).toEqual({ databaseConfigId: "cfg_a", createdAt: { gte: window.start, lte: window.end } });
		expect(Object.keys(args.select)).not.toEqual(expect.arrayContaining(["purpose"]));
		for (const field of ["purpose", "reason", "filterFields", "userId", "authorizationId"]) expect(args.select[field]).toBeUndefined();
	});

	it("names gateway resources from the tenant's own resources only", async () => {
		mocked(dataCollector).mockResolvedValueOnce({
			data: [{ agent_id: "a1", agent_name: "Bot", tool: "crm.get", resource_kind: "tool_resource", resource_id: "r_other", events: 1, ok: 1, redacted: 0, denied: 0, errors: 0, first_seen: "", last_seen: "" }],
		});
		const { flows } = await readLineageFlows("cfg_a", window, { origins: ["mcp_gateway"] });
		expect(mocked(prisma.toolResource.findMany).mock.calls[0][0].where).toEqual({ databaseConfigId: "cfg_a", id: { in: ["r_other"] } });
		expect(flows[0].source).toEqual({ type: "connected_system", name: "r_other" });
	});

	it("reports an origin that fails as unavailable and keeps the rest; a missing table reads as no flows", async () => {
		mocked(intelligenceDataCollector).mockImplementation(async (params: { query: string }) =>
			params.query.includes("otel_traces") ? { err: "connection refused" } : { err: "Code: 60. UNKNOWN_TABLE shield360_guard_events" }
		);
		const result = await readLineageFlows("cfg_a", window);
		expect(result.unavailable).toEqual(["traces"]);
		expect(result.flows).toEqual([]);
	});

	// SHIELD: dataset registry.
	it("reads the environment's registered datasets as declared flows, and only that environment's", async () => {
		const { listDatasets } = jest.requireMock("@/lib/platform/datasets/store");
		listDatasets.mockResolvedValueOnce([
			{ id: "ds_1", name: "Tickets", status: "approved", usage: "grounds", dataClasses: ["pii"], sensitiveKinds: ["email"], systems: [{ key: "otel:support", name: "Support bot" }], dictionaryTables: ["tickets"], lineageSources: [], createdAt: "2026-09-01T00:00:00.000Z", updatedAt: "2026-09-02T00:00:00.000Z" },
		]);
		const { flows, unavailable } = await readLineageFlows("cfg_a", window, { origins: ["registry"] });
		expect(listDatasets).toHaveBeenCalledWith("cfg_a");
		expect(unavailable).toEqual([]);
		expect(flows).toEqual([
			expect.objectContaining({ origin: "registry", declared: true, usage: "grounds", events: 0, source: { type: "registered_dataset", name: "Tickets" }, consumer: { type: "ai_system", name: "Support bot" }, corresponds: ["dataset:tickets"] }),
		]);
	});
});
