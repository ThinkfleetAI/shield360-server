/**
 * @jest-environment node
 *
 * SHIELD: AI attack story — the story from its records alone: the seven
 * stages, MITRE ATT&CK mapping, confidence, the estimated cost line, address
 * masking and the path graph.
 */
import { assembleStory, bucketRecords, confidenceOf, costOf, maskAddress, maskAddressesIn } from "@/lib/platform/analyst/case-investigation/attack-story/assemble";
import { layoutPath } from "@/lib/platform/analyst/case-investigation/attack-story/layout";
import { mitreFor, techniqueRefs, TECHNIQUES, TACTICS } from "@/lib/platform/analyst/case-investigation/attack-story/mitre";
import type { ClientRow, RequestRecord, SpanRecord, StoryRecord } from "@/lib/platform/analyst/case-investigation/attack-story/records";

const T1 = "a".repeat(32);
const T2 = "b".repeat(32);
const T3 = "c".repeat(32);

const req = (over: Partial<RequestRecord>): RequestRecord => ({
	kind: "request",
	ref: `request:${over.traceId ?? T1}:${"1".repeat(16)}`,
	at: "2026-11-17T10:00:00.000Z",
	traceId: T1,
	spanId: "1".repeat(16),
	service: "edge",
	method: "GET",
	route: "/",
	path: "/",
	status: 200,
	durationMs: 10,
	answered: false,
	clientKind: "tool",
	country: "NL",
	agentKey: false,
	edgeRules: [],
	edgeDecisions: [],
	attacks: [],
	aiUsd: 0,
	aiTokens: 0,
	...over,
});
const span = (over: Partial<SpanRecord>): SpanRecord => ({
	kind: "span",
	ref: `span:${over.traceId ?? T1}:${over.spanId ?? "2".repeat(16)}`,
	at: "2026-11-17T10:00:01.000Z",
	traceId: T1,
	spanId: "2".repeat(16),
	service: "shop-api",
	name: "GET /orders",
	server: false,
	durationMs: 20,
	error: false,
	dbSystem: "",
	dbOperation: "",
	aiOperation: "",
	tool: "",
	mcpMethod: "",
	mcpServer: "",
	agentName: "",
	agentKey: false,
	model: "",
	aiTokens: 0,
	aiUsd: 0,
	...over,
});

const client: ClientRow = { client: "203.0.113.45", network: "203.0.113.0/24", byAddress: true, requests: 5, notFound: 1, authFailures: 1, waf: 1, edgeEvents: 2, kind: "tool", country: "NL", score: 10 };

export const fixture: StoryRecord[] = [
	req({ ref: `request:${T1}:0000000000000001`, at: "2026-11-17T10:00:00.000Z", status: 404, path: "/.env", route: "" }),
	req({ ref: `request:${T2}:0000000000000002`, traceId: T2, at: "2026-11-17T10:01:00.000Z", status: 403, answered: true, edgeRules: ["waf.blocked"], edgeDecisions: ["blocked"], attacks: ["sqli"], route: "/login" }),
	req({ ref: `request:${T3}:0000000000000003`, traceId: T3, at: "2026-11-17T10:02:00.000Z", status: 200, edgeRules: ["waf.matched"], attacks: ["sqli"], route: "/search" }),
	span({ ref: `span:${T3}:00000000000000a1`, traceId: T3, spanId: "00000000000000a1", server: true, durationMs: 120, at: "2026-11-17T10:02:00.100Z" }),
	span({ ref: `span:${T3}:00000000000000a2`, traceId: T3, spanId: "00000000000000a2", dbSystem: "postgresql", dbOperation: "SELECT", at: "2026-11-17T10:02:00.200Z" }),
	span({ ref: `span:${T3}:00000000000000a3`, traceId: T3, spanId: "00000000000000a3", tool: "search_orders", mcpServer: "orders-mcp", model: "gpt-x", aiTokens: 500, aiUsd: 0.002, at: "2026-11-17T10:02:00.300Z" }),
	{ kind: "rasp", ref: `rasp:${"d".repeat(32)}`, at: "2026-11-17T10:02:00.250Z", traceId: T3, app: "shop-api", attack: "sqli", rule: "sqli.tautology", decision: "monitored", sink: "pg.query", route: "/search", method: "GET", count: 1 },
	{ kind: "ai_security", ref: `ai_security:${"e".repeat(32)}`, at: "2026-11-17T10:02:00.400Z", traceId: T3, app: "shop-api", check: "output", finding: "sensitive_data", action: "allowed", tool: "", server: "", count: 2 },
	{ kind: "response_action", ref: "response_action:ra1", at: "2026-11-17T10:05:00.000Z", outcome: "blocked", intended: "block", trigger: "waf_matches", decidedBy: "rule", ruleName: "WAF burst" },
];

describe("assembleStory", () => {
	const story = assembleStory({ client, isSubject: false, records: fixture, computeRate: new Map([["shop-api", 0.001]]), window: { start: new Date("2026-11-17T08:00:00Z"), end: new Date("2026-11-17T12:00:00Z") }, truncated: false, now: new Date("2026-11-17T12:00:00Z") });

	it("builds every stage the records support, in order, each with real evidence", () => {
		expect(story.steps.map((s) => s.stage)).toEqual(["entry", "recon", "exploit", "reached", "data", "agents", "outcome"]);
		const refs = new Set(fixture.map((r) => r.ref));
		for (const step of story.steps) {
			expect(step.evidence.length).toBeGreaterThan(0);
			for (const e of step.evidence) expect(refs.has(e.ref)).toBe(true);
			expect(step.at).toBe(step.evidence[0].at);
		}
		expect(story.narratedBy).toBe("records");
	});

	it("maps each stage to an ATT&CK technique from the closed list", () => {
		const by = Object.fromEntries(story.steps.map((s) => [s.stage, s.technique.id]));
		expect(by).toMatchObject({ entry: "T1190", recon: "T1595.003", exploit: "T1190", reached: "T1213", data: "T1041", agents: "T1059" });
		for (const s of story.steps) {
			expect(TECHNIQUES[s.technique.id]).toBeDefined();
			expect(s.tactic.id).toBe(TECHNIQUES[s.technique.id].tactic);
			expect(s.tactic.name).toBe(TACTICS[s.tactic.id as keyof typeof TACTICS]);
		}
	});

	it("stores the client's network only", () => {
		expect(story.client).toEqual({ network: "203.0.113.0/24", kind: "tool", country: "NL", byAddress: true, isSubject: false });
		expect(JSON.stringify(story)).not.toContain("203.0.113.45");
	});

	it("draws client → Edge → service → data and tools", () => {
		const kinds = story.path.nodes.map((n) => n.kind);
		expect(kinds).toEqual(expect.arrayContaining(["client", "edge", "service", "data", "tool"]));
		expect(story.path.edges).toEqual(expect.arrayContaining([{ from: "client", to: "edge", count: 3 }, expect.objectContaining({ from: "service:shop-api", to: "data:postgresql" })]));
		const placed = layoutPath(story.path.nodes, story.path.edges);
		expect(placed.edges.length).toBe(story.path.edges.length);
		expect(placed.width).toBeGreaterThan(0);
	});

	it("estimates cost from the ledger and the app's compute rate", () => {
		expect(story.totals.aiUsd).toBeCloseTo(0.002);
		expect(story.totals.aiTokens).toBe(500);
		expect(story.totals.serverMs).toBe(120);
		expect(story.totals.computeUsd).toBeCloseTo(0.12);
	});

	it("says there is no path when no client was found", () => {
		const empty = assembleStory({ client: null, isSubject: false, records: [], computeRate: null, window: { start: new Date(0), end: new Date(1) }, truncated: false, now: new Date(2) });
		expect(empty.steps).toEqual([]);
		expect(empty.client).toBeNull();
	});
});

describe("costOf", () => {
	it("does not count one AI call twice when Edge and the app both report it", () => {
		const records: StoryRecord[] = [req({ aiUsd: 0.01, aiTokens: 100 }), span({ aiUsd: 0.01, aiTokens: 100 })];
		expect(costOf(records, null)).toEqual({ aiUsd: 0.01, aiTokens: 100, computeUsd: null, serverMs: 0 });
	});
	it("uses Edge's AI usage where the app reported none", () => {
		expect(costOf([req({ aiUsd: 0.5, aiTokens: 9 })], null).aiUsd).toBe(0.5);
	});
});

describe("confidence", () => {
	it("is high on a direct security record, lower on fewer records, and a step lower for a network", () => {
		const rasp = fixture.find((r) => r.kind === "rasp") as StoryRecord;
		expect(confidenceOf([rasp], true)).toBe("high");
		expect(confidenceOf([req({})], true)).toBe("low");
		expect(confidenceOf([req({}), req({})], true)).toBe("medium");
		expect(confidenceOf([rasp], false)).toBe("medium");
	});
});

describe("MITRE", () => {
	it("refuses a technique off the list", () => {
		expect(techniqueRefs("T9999")).toBeNull();
		expect(techniqueRefs("T1190; drop")).toBeNull();
		expect(techniqueRefs("T1110")?.tactic.id).toBe("TA0006");
	});
	it("maps refused logins to brute force and shell attacks to execution", () => {
		const base = { attacks: [], rules: [], authFailures: 0, notFound: 0, dbCalls: 0, toolCalls: 0, agentKey: false, sensitive: 0, exfiltrated: false };
		expect(mitreFor("exploit", { ...base, authFailures: 4 }).technique.id).toBe("T1110");
		expect(mitreFor("exploit", { ...base, attacks: ["shell_spawn"] }).technique.id).toBe("T1059");
		expect(mitreFor("outcome", { ...base, rules: ["ratelimit.exceeded"] }).technique.id).toBe("T1499.002");
		expect(mitreFor("recon", { ...base, rules: ["deception.hit"] }).technique.id).toBe("T1595.002");
	});
});

describe("masking", () => {
	it("masks addresses to /24 and /48", () => {
		expect(maskAddress("198.51.100.7")).toBe("198.51.100.0/24");
		expect(maskAddress("2001:db8:abcd:12::1")).toBe("2001:db8:abcd::/48");
		expect(maskAddress("198.51.100.0/24")).toBe("198.51.100.0/24");
		expect(maskAddressesIn("from 198.51.100.7 and 2001:db8:abcd:12:0:0:0:1 again")).toBe("from 198.51.100.0/24 and 2001:db8:abcd::/48 again");
	});
});

describe("bucketRecords", () => {
	it("keeps ordinary served requests out of 'reached'", () => {
		const b = bucketRecords([req({ ref: "request:x:1" }), req({ ref: "request:x:2", at: "2026-11-17T10:00:05.000Z" })]);
		expect(b.reached).toEqual([]);
		expect(b.entry).toHaveLength(1);
		expect(b.outcome).toHaveLength(1);
	});
});
