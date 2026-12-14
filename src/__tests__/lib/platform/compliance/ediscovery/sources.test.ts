/**
 * @jest-environment node
 */
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn() }));

import { intelligenceDataCollector } from "@/lib/platform/common";
import { parseCriteria, type ParsedCriteria } from "@/lib/platform/compliance/ediscovery/criteria";
import {
	excerptOf,
	heldRecordsProvider,
	heldWhere,
	providerOf,
	providersFor,
	registerSearchProvider,
	searchSources,
	type SearchProvider,
} from "@/lib/platform/compliance/ediscovery/sources";

const run = intelligenceDataCollector as jest.Mock;
const ids = () => searchSources().map((s) => s.id);
const criteria = (body: object): ParsedCriteria => {
	const [err, c] = parseCriteria(body, ids());
	if (err) throw new Error(err);
	return c!;
};
const CTX = { tenantId: "tenant-a", holdIds: ["holdaaaaaaaaaa", "holdbbbbbbbbbb"] };

beforeEach(() => {
	run.mockReset();
	run.mockResolvedValue({ data: [], err: null });
});

describe("held-record search", () => {
	it("binds the tenant, holds and every criterion as parameters", () => {
		const hostile = "o'brien') OR 1=1 --";
		const { sql, params } = heldWhere(
			CTX,
			criteria({
				query: `"${hostile}"`,
				custodians: [{ type: "person", name: "Ana" }, { type: "computer", name: hostile }],
				from: "2026-01-01T00:00:00Z",
				to: "2026-02-01T00:00:00Z",
				sources: ["otel_traces"],
				sensitiveTypes: ["email"],
			}),
			ids()
		);
		expect(sql).not.toContain("o'brien");
		expect(sql).not.toContain("tenant-a");
		expect(sql).not.toContain("1=1");
		expect(sql).toContain("database_config_id = {tenant:String}");
		expect(sql).toContain("hold_id IN {holds:Array(String)}");
		expect(sql).toContain("source IN {sources:Array(String)}");
		expect(sql).toContain("occurred_at >= fromUnixTimestamp64Milli({fromMs:Int64})");
		expect(sql).toContain("(lower(user_name) IN {people:Array(String)} OR host_name IN {computers:Array(String)})");
		expect(sql).toContain("match(record, {s0r:String})");
		expect(params).toMatchObject({
			tenant: "tenant-a",
			holds: CTX.holdIds,
			sources: ["otel_traces"],
			people: ["ana"],
			computers: [hostile],
			fromMs: Date.parse("2026-01-01T00:00:00Z"),
			s0a: "[email:",
			s0b: "[email]",
			q0: hostile,
		});
	});

	it("refuses to build a query without a valid tenant", () => {
		expect(() => heldWhere({ tenantId: "x' OR 1=1", holdIds: [] }, criteria({ query: "a" }), ids())).toThrow(/tenant/);
	});

	it("counts by source and custodian, deduplicating records held twice", async () => {
		run.mockResolvedValueOnce({ data: [{ source: "otel_traces", hits: "7" }], err: null }).mockResolvedValueOnce({ data: [{ name: "ana", hits: "7" }], err: null });
		const counts = await heldRecordsProvider.count(CTX, criteria({ query: "acme" }));
		expect(counts).toEqual({ bySource: { otel_traces: 7 }, byCustodian: [{ name: "ana", hits: 7 }] });
		const [first, , tenant] = run.mock.calls[0];
		expect(first.query).toContain("uniqExact(record_hash)");
		expect(first.query_params.q0).toBe("acme");
		expect(tenant).toBe("tenant-a");
	});

	it("searches nothing when the case owns no holds", async () => {
		expect(await heldRecordsProvider.count({ tenantId: "tenant-a", holdIds: [] }, criteria({ query: "a" }))).toEqual({ bySource: {}, byCustodian: [] });
		expect(run).not.toHaveBeenCalled();
	});

	it("reads a hit back only by tenant, hold, source and key, and drops keys it was not asked for", async () => {
		run.mockResolvedValue({
			data: [
				{ source: "otel_traces", record_key: "42", hold_id: "holdaaaaaaaaaa", occurred_ms: "1767225600000", user_name: "ana", host_name: "mac", record: '{"a":1}' },
				{ source: "shield360_guard_events", record_key: "42", hold_id: "holdaaaaaaaaaa", occurred_ms: "1767225600000", user_name: "ana", host_name: "mac", record: "{}" },
			],
			err: null,
		});
		const records = await heldRecordsProvider.fetch(CTX, [
			{ holdId: "holdaaaaaaaaaa", source: "otel_traces", recordKey: "42", occurredAt: "" },
			{ holdId: "holdaaaaaaaaaa", source: "otel_traces", recordKey: "not-a-number", occurredAt: "" },
		]);
		expect(records).toEqual([
			{ holdId: "holdaaaaaaaaaa", source: "otel_traces", recordKey: "42", occurredAt: "2026-01-01T00:00:00.000Z", userName: "ana", hostName: "mac", record: { a: 1 } },
		]);
		const [{ query, query_params }] = run.mock.calls[0];
		expect(query).toContain("database_config_id = {tenant:String}");
		expect(query_params).toEqual({ tenant: "tenant-a", holds: CTX.holdIds, sources: ["otel_traces"], keys: ["42"] });
	});

	it("treats a missing held-records table as nothing held", async () => {
		run.mockResolvedValue({ data: [], err: "Code: 60. DB::Exception: Table default.shield360_legal_hold_records does not exist. (UNKNOWN_TABLE)" });
		expect(await heldRecordsProvider.preview(CTX, criteria({ query: "a" }), 10)).toEqual([]);
	});

	it("cuts an excerpt around the first term", () => {
		const text = `${"x".repeat(500)}ACME${"y".repeat(500)}`;
		const excerpt = excerptOf(text, ["acme"]);
		expect(excerpt.startsWith("…")).toBe(true);
		expect(excerpt).toContain("ACME");
		expect(excerpt.length).toBeLessThan(400);
	});
});

describe("search providers", () => {
	it("lets another source join without changing the search", () => {
		const extra: SearchProvider = {
			id: "test_interactions",
			sources: () => [{ id: "test_interactions", label: "Interactions" }],
			count: async () => ({ bySource: { test_interactions: 1 }, byCustodian: [] }),
			preview: async () => [],
			keys: async () => [],
			fetch: async () => [],
		};
		registerSearchProvider(extra);
		registerSearchProvider(extra);
		expect(searchSources().filter((s) => s.id === "test_interactions")).toEqual([{ id: "test_interactions", label: "Interactions", provider: "test_interactions" }]);
		expect(providerOf("test_interactions")).toBe(extra);
		expect(providerOf("otel_traces")).toBe(heldRecordsProvider);
		expect(providersFor({ sources: ["test_interactions"] })).toEqual([extra]);
		expect(providersFor({ sources: [] })).toContain(heldRecordsProvider);
	});
});
