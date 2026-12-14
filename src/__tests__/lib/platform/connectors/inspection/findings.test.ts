jest.mock("@/lib/platform/common", () => ({
	connectorDataCollector: jest.fn(),
}));

import { connectorDataCollector } from "@/lib/platform/common";
import {
	getFindingContext,
	INSPECTION_FINDINGS_DDL,
	listFindings,
	parseSeverityFilter,
	summariseFindings,
	writeFindings,
} from "@/lib/platform/connectors/inspection/findings";

const collector = connectorDataCollector as jest.Mock;
const queries = () => collector.mock.calls.map(([params]) => params.query as string);

beforeEach(() => {
	jest.clearAllMocks();
	collector.mockResolvedValue({ data: [], err: null });
});

describe("the findings table", () => {
	it("leads its sort key with the tenant, like every other collector table", () => {
		expect(INSPECTION_FINDINGS_DDL).toContain("ORDER BY (database_config_id,");
	});

	it("has somewhere for a hash and a redacted excerpt, and nowhere for a value", () => {
		expect(INSPECTION_FINDINGS_DDL).toContain("match_hash String");
		expect(INSPECTION_FINDINGS_DDL).toContain("excerpt String");
		expect(INSPECTION_FINDINGS_DDL).not.toMatch(/\bmatch(ed)?_value\b/);
	});

	it("expires findings rather than keeping them forever", () => {
		expect(INSPECTION_FINDINGS_DDL).toMatch(/TTL .+ INTERVAL \d+ DAY DELETE/);
	});
});

describe("reads", () => {
	// The ClickHouse client rejects with an Error, not a string. Deriving the
	// message with `typeof err === "string" ? err : ""` threw that away, so the
	// missing-table guard below never matched and a tenant who had never run an
	// inspection was shown a database error instead of an empty page.
	it.each([
		["summary", () => summariseFindings("db-1")],
		["detail", () => listFindings("db-1")],
	])("reads %s as empty when nothing has been inspected yet", async (_name, run) => {
		collector.mockResolvedValue({
			err: new Error(
				"Unknown table expression identifier 'shield360_inspection_findings' in scope SELECT ..."
			),
			data: null,
		});
		await expect(run()).resolves.toEqual([]);
	});

	it.each([
		["summary", () => summariseFindings("db-1")],
		["detail", () => listFindings("db-1")],
	])("still surfaces a real %s failure", async (_name, run) => {
		collector.mockResolvedValue({ err: new Error("Connection refused"), data: null });
		await expect(run()).rejects.toThrow(/Connection refused/);
	});

	it.each([
		["summary", () => summariseFindings("db-1")],
		["detail", () => listFindings("db-1")],
	])("scopes the %s query to the tenant", async (_name, run) => {
		await run();
		for (const query of queries()) {
			expect(query).toContain("database_config_id = 'db-1'");
		}
	});

	it.each([
		["summary", () => summariseFindings("")],
		["detail", () => listFindings("")],
	])("refuses the %s query without a tenant", async (_name, run) => {
		await expect(run()).rejects.toThrow(/tenant/i);
		expect(collector).not.toHaveBeenCalled();
	});

	// ClickHouse reads %M as the month name, which produced timestamps like
	// "16:September:46" until this was pinned down.
	it("formats minutes as minutes", async () => {
		await listFindings("db-1");
		expect(queries()[0]).toContain("'%Y-%m-%d %H:%i:%S'");
	});

	it("puts the worst findings first", async () => {
		await listFindings("db-1");
		expect(queries()[0]).toContain("severity = 'critical', 0");
	});

	it("reads nothing yet as no findings rather than an error", async () => {
		collector.mockResolvedValue({ data: null, err: "UNKNOWN_TABLE" });
		await expect(summariseFindings("db-1")).resolves.toEqual([]);
		await expect(listFindings("db-1")).resolves.toEqual([]);
	});

	it("surfaces a real failure", async () => {
		collector.mockResolvedValue({ data: null, err: "connection refused" });
		await expect(listFindings("db-1")).rejects.toThrow(/connection refused/);
	});
});

describe("filters", () => {
	it("accepts the severities it knows and ignores anything else", () => {
		expect(parseSeverityFilter("critical")).toBe("critical");
		expect(parseSeverityFilter("HIGH")).toBe("high");
		expect(parseSeverityFilter("catastrophic")).toBe("all");
		expect(parseSeverityFilter(undefined)).toBe("all");
	});

	it("applies each filter it is given", async () => {
		await listFindings("db-1", {
			scanId: "scan-1",
			severity: "critical",
			entity: "payment_card",
			userName: "ada",
			limit: 50,
		});
		const query = queries()[0];
		expect(query).toContain("scan_id = 'scan-1'");
		expect(query).toContain("severity = 'critical'");
		expect(query).toContain("entity = 'payment_card'");
		expect(query).toContain("user_name = 'ada'");
		expect(query).toContain("LIMIT 50");
	});

	// Filters come from a request, so a value that tries to be SQL is stripped
	// rather than escaped.
	it("strips anything that tries to be SQL", async () => {
		await listFindings("db-1", { entity: "card' OR '1'='1", userName: "a\"; DROP TABLE x --" });
		const query = queries()[0];
		expect(query).not.toContain("OR '1'='1");
		expect(query).not.toContain("DROP TABLE");
	});

	it("keeps the page bounded however large a limit is asked for", async () => {
		await listFindings("db-1", { limit: 10_000_000 });
		expect(queries()[0]).toContain("LIMIT 1000");
	});
});

describe("writes", () => {
	const finding = {
		subjectId: "span-1",
		source: "otel_traces",
		field: "gen_ai.output.messages",
		entity: "payment_card" as const,
		severity: "critical" as const,
		confidence: 0.9,
		start: 4,
		length: 16,
		matchHash: "abc123",
		excerpt: "41************11",
		ruleId: "builtin.payment_card",
		scanId: "scan-1",
		connectorType: "builtin-inspection",
		userName: "ada",
		hostName: "mac-1",
		foundAt: new Date("2026-09-17T10:00:00Z"),
	};

	it("stamps the tenant on every row", async () => {
		await writeFindings("db-1", [finding]);
		const [params, queryType, dbConfigId] = collector.mock.calls[0];
		expect(queryType).toBe("insert");
		expect(dbConfigId).toBe("db-1");
		expect(params.values[0]).toMatchObject({
			database_config_id: "db-1",
			entity: "payment_card",
			match_hash: "abc123",
			excerpt: "41************11",
		});
	});

	it("writes nothing when there is nothing to write", async () => {
		await expect(writeFindings("db-1", [])).resolves.toBe(0);
		expect(collector).not.toHaveBeenCalled();
	});

	it("reports a failed write", async () => {
		collector.mockResolvedValue({ err: "disk full" });
		await expect(writeFindings("db-1", [finding])).rejects.toThrow(/disk full/);
	});
});

describe("opening a finding", () => {
	const args = { matchHash: "f4c9c884fdf3957f812975774564cc33", subjectId: "f3ac86c21c596b5c" };

	it("scopes the spread to the tenant and keys it on the hash", async () => {
		await getFindingContext("db-1", args);
		const spread = queries()[0];
		expect(spread).toContain("database_config_id = 'db-1'");
		expect(spread).toContain(`match_hash = '${args.matchHash}'`);
	});

	it("reports how far the value reached", async () => {
		collector
			.mockResolvedValueOnce({
				data: [
					{
						occurrences: 11,
						texts: 4,
						people: ["ada", "bob"],
						machines: ["mac-1"],
						fields: ["gen_ai.output.messages"],
						first_seen: "2026-09-01 10:00:00",
						last_seen: "2026-09-17 16:39:46",
					},
				],
				err: null,
			})
			.mockResolvedValueOnce({ data: [], err: null });

		const context = await getFindingContext("db-1", args);
		expect(context.spread).toMatchObject({
			occurrences: 11,
			texts: 4,
			people: ["ada", "bob"],
		});
	});

	it("finds the span the text came from", async () => {
		collector.mockResolvedValueOnce({ data: [], err: null }).mockResolvedValueOnce({
			data: [
				{
					trace_id: "76c1c09e21ffc7fc993e7ec3dd66662c",
					span_id: args.subjectId,
					service: "claude-code",
					span_name: "coding_agent.llm.turn",
					model: "claude-opus-5",
					session: "abc",
					repository: "https://github.com/x/y",
					timestamp: "2026-09-17 16:39:46",
				},
			],
			err: null,
		});

		const context = await getFindingContext("db-1", args);
		expect(context.origin).toMatchObject({
			traceId: "76c1c09e21ffc7fc993e7ec3dd66662c",
			service: "claude-code",
			model: "claude-opus-5",
		});
	});

	// Both ids come from a request and go into a query, so anything that is not
	// the hex they are supposed to be is refused rather than escaped.
	it.each(["'; DROP TABLE x --", "../etc", "zz zz", "x".repeat(65)])(
		"refuses the malformed identifier %s",
		async (bad) => {
			const context = await getFindingContext("db-1", {
				matchHash: bad,
				subjectId: bad,
			});
			expect(context.spread.occurrences).toBe(0);
			expect(context.origin).toBeNull();
			expect(collector).not.toHaveBeenCalled();
		}
	);

	it("says so when the span is no longer retained", async () => {
		collector.mockResolvedValue({ data: [], err: null });
		const context = await getFindingContext("db-1", args);
		expect(context.origin).toBeNull();
	});
});

// SHIELD: security per app — which app's span a finding came from.
describe("app", () => {
	it("writes the app of the span, keeping only a well-formed name", async () => {
		const base = { subjectId: "s1", source: "otel_traces", field: "gen_ai.prompt", entity: "email", severity: "medium", confidence: 0.9, start: 0, length: 5, matchHash: "ab", ruleId: "r", scanId: "x", connectorType: "builtin-inspection", foundAt: new Date("2026-10-01T00:00:00Z") };
		await writeFindings("tenant-a", [
			{ ...base, serviceName: "checkout-api" },
			{ ...base, serviceName: "bad'name" },
		] as never);
		const values = collector.mock.calls[0][0].values;
		expect(values.map((v: Record<string, unknown>) => v.service_name)).toEqual(["checkout-api", ""]);
		expect(INSPECTION_FINDINGS_DDL).toContain("service_name LowCardinality(String)");
	});

	it("filters by app with a bound parameter, and ignores a malformed one", async () => {
		await listFindings("tenant-a", { app: "checkout-api" });
		await summariseFindings("tenant-a", undefined, "checkout-api");
		for (const [params] of collector.mock.calls) {
			expect(params.query).toContain("service_name = {app:String}");
			expect(params.query).not.toContain("checkout-api");
			expect(params.query_params).toEqual({ app: "checkout-api" });
		}
		collector.mockClear();
		await listFindings("tenant-a", { app: "x' OR 1=1" });
		expect(collector.mock.calls[0][0].query).not.toContain("service_name =");
		expect(collector.mock.calls[0][0].query_params).toBeUndefined();
	});
});
