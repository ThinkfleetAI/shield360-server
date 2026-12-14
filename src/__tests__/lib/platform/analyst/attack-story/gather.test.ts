/**
 * @jest-environment node
 *
 * SHIELD: AI attack story — the reads around a case: bounded by the window and
 * a LIMIT, values bound as parameters, the tenant's predicate on collector
 * tables, the client the case is about found by its keyed hash (never by
 * unsealing it), and failed reads left out rather than fatal.
 */
import { gatherStory, type StoryReader } from "@/lib/platform/analyst/case-investigation/attack-story/gather";
import { buildClientRequestsQuery, buildClientsQuery, buildRaspQuery, buildTraceSpansQuery, storyWindow, STORY_READ_LIMITS } from "@/lib/platform/analyst/case-investigation/attack-story/queries";
import type { CaseDetail } from "@/lib/platform/cases/types";

const TENANT = "cfg00000000000000000000001";
const W = { start: new Date("2026-11-17T08:00:00Z"), end: new Date("2026-11-17T12:00:00Z") };
const T = "a".repeat(32);

const detail = {
	id: "case00000000000000000000001",
	title: "WAF burst",
	createdAt: "2026-11-17T10:00:00.000Z",
	evidence: [{ id: "ev1", kind: "detection", ref: "rule:r1:h:w", occurredAt: "2026-11-17T10:03:00.000Z", facts: { rule: "r1", severity: "high", count: 4 }, addedByUserId: null, createdAt: "" }],
	events: [],
} as unknown as CaseDetail;

describe("queries", () => {
	it("bound every read by the window and a LIMIT, with values as parameters", () => {
		const client = buildClientsQuery("db.otel_traces", W);
		expect(client.sql).toContain("Timestamp >= toDateTime64({start:UInt64}, 9)");
		expect(client.sql).toContain(`LIMIT ${STORY_READ_LIMITS.clients}`);
		expect(client.params).toEqual({ start: W.start.getTime() / 1000, end: W.end.getTime() / 1000 });

		const reqs = buildClientRequestsQuery("db.otel_traces", W, { value: "203.0.113.9' OR 1=1", byAddress: true });
		expect(reqs.sql).toContain("= {client:String}");
		expect(reqs.sql).not.toContain("OR 1=1");
		expect(reqs.params.client).toBe("203.0.113.9' OR 1=1");
		expect(reqs.sql).toContain(`LIMIT ${STORY_READ_LIMITS.requests}`);

		const many = Array.from({ length: 150 }, (_, i) => i.toString(16).padStart(32, "0"));
		const spans = buildTraceSpansQuery("db.otel_traces", W, many);
		expect((spans.params.traces as string[]).length).toBe(STORY_READ_LIMITS.traces);
		expect(spans.sql).toContain("TraceId IN {traces:Array(String)}");
		for (const q of [client.sql, reqs.sql, spans.sql]) expect(q).not.toMatch(/http\.request\.body|db\.statement|db\.query\.text|gen_ai\.prompt|input\.messages/);

		const rasp = buildRaspQuery(TENANT, W, [T]);
		expect(rasp.sql).toContain(TENANT);
		expect(rasp.sql).toContain(`LIMIT ${STORY_READ_LIMITS.events}`);
	});

	it("never reads past now", () => {
		const now = new Date("2026-11-17T10:30:00Z");
		const w = storyWindow(new Date("2026-11-17T10:00:00Z"), 2, now);
		expect(w.start.toISOString()).toBe("2026-11-17T08:00:00.000Z");
		expect(w.end.toISOString()).toBe("2026-11-17T10:30:00.000Z");
	});
});

const rowsFor = (sql: string) => {
	if (sql.includes("GROUP BY client"))
		return [
			{ client: "198.51.100.1", network: "198.51.100.0/24", requests: 900, waf: 9, edge_events: 9, auth_failures: 0, not_found: 0, paths_404: 0 },
			{ client: "203.0.113.9", network: "203.0.113.0/24", requests: 3, waf: 1, edge_events: 1, auth_failures: 0, not_found: 0, paths_404: 0 },
		];
	if (sql.includes("{client:String}"))
		return [{ time: "2026-11-17 10:01:00.000000000", trace_id: T, span_id: "1".repeat(16), status: "200", edge_rules: ["waf.matched"], edge_attacks: ["sqli"], answered: "false" }];
	if (sql.includes("TraceId IN")) return [{ time: "2026-11-17 10:01:00.100000000", trace_id: T, span_id: "2".repeat(16), service: "shop-api", span_kind: "SPAN_KIND_SERVER", duration: 50_000_000 }];
	if (sql.includes("GROUP BY service")) return [{ service: "shop-api", duration_ns: 1_000_000_000 }];
	return [];
};

const reader = (over: Partial<StoryReader> = {}): StoryReader => ({
	traces: jest.fn(async (_cfg, build) => rowsFor(build("t").sql)),
	collector: jest.fn(async () => []),
	actions: jest.fn(async () => []),
	appCosts: jest.fn(async () => new Map([["shop-api", 2]])),
	isSubject: jest.fn(async (_cfg, _case, c) => c.client === "203.0.113.9"),
	...over,
});

describe("gatherStory", () => {
	it("follows the client the case is about over the noisiest one", async () => {
		const r = reader();
		const g = await gatherStory(r, detail, TENANT, W);
		expect(g.client?.client).toBe("203.0.113.9");
		expect(g.isSubject).toBe(true);
		const kinds = g.records.map((x) => x.kind);
		expect(kinds).toEqual(expect.arrayContaining(["detection", "request", "span"]));
		// Compute rate: $2 over 1000 ms of server time.
		expect(g.computeRate?.get("shop-api")).toBeCloseTo(0.002);
	});

	it("falls back to the most suspicious client", async () => {
		const g = await gatherStory(reader({ isSubject: jest.fn(async () => false) }), detail, TENANT, W);
		expect(g.client?.client).toBe("198.51.100.1");
		expect(g.isSubject).toBe(false);
	});

	it("leaves out what could not be read", async () => {
		const g = await gatherStory(reader({ collector: jest.fn(async () => Promise.reject(new Error("down"))), appCosts: jest.fn(async () => Promise.reject(new Error("x"))) }), detail, TENANT, W);
		expect(g.failed).toEqual(expect.arrayContaining(["rasp", "ai_security", "compute"]));
		expect(g.computeRate).toBeNull();
		expect(g.records.some((x) => x.kind === "request")).toBe(true);
	});

	it("is the case's detections alone when no client came through Edge", async () => {
		const g = await gatherStory(reader({ traces: jest.fn(async () => []) }), detail, TENANT, W);
		expect(g.client).toBeNull();
		expect(g.records).toEqual([{ kind: "detection", ref: "detection:ev1", at: "2026-11-17T10:03:00.000Z", title: "r1", severity: "high", count: 4 }]);
	});
});
