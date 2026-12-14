/**
 * SHIELD: one Live view — the outbound direction's summary sentences and its
 * "only threats" and actor filters.
 */
import type { LiveAgentNode, LiveEdge, LiveTargetNode, OrganisationTraffic } from "@/lib/platform/traffic/live-shared";
import { filterOutbound, outboundCallouts } from "@/lib/security/live/outbound";

const agent = (id: string, service: string, origin: LiveAgentNode["origin"] = "agent"): LiveAgentNode => ({
	id,
	origin,
	service,
	environment: "prod",
	collectorId: "",
	agentKey: "",
	os: "",
	userName: "",
	hostName: "",
	sourceId: "db-1",
	projectId: "p1",
	projectName: "Prod",
	isCurrentProject: true,
	calls: 1,
	errors: 0,
	cost: 0,
	lastSeenMs: 1,
});
const target = (id: string, name: string): LiveTargetNode => ({ id, kind: "service", target: name, provider: "", calls: 1, errors: 0, cost: 0, lastSeenMs: 1 });
const call = (from: string, to: string, calls: number, errors = 0): LiveEdge => ({ id: `${from}->${to}`, from, to, kind: "service", calls, errors, p50Ms: 0, inputTokens: 0, outputTokens: 0, cost: 0, seconds: 0, via: [], lastSeenMs: 1 });

const traffic: OrganisationTraffic = {
	generatedAt: "2026-12-01T00:00:00Z",
	window: "5m",
	replay: false,
	includesComputers: true,
	sources: [],
	agents: [agent("a1", "checkout"), agent("a2", "search"), agent("c1", "laptop", "computer")],
	targets: [target("t1", "api.openai.com"), target("t2", "db.internal"), target("t3", "chat.example")],
	edges: [call("a1", "t1", 50), call("a2", "t2", 4, 3), call("c1", "t3", 2)],
	events: [
		{ id: "e1", timestampMs: 1, from: "a1", to: "t1", kind: "service", target: "api.openai.com", service: "checkout", origin: "agent", projectName: "Prod", spanName: "", error: false, isCurrentProject: true, spanId: "" },
		{ id: "e2", timestampMs: 2, from: "a2", to: "t2", kind: "service", target: "db.internal", service: "search", origin: "agent", projectName: "Prod", spanName: "", error: true, isCurrentProject: true, spanId: "" },
	],
	eventsTruncated: false,
	violations: [{ id: "v1", timestampMs: 1, source: "guard", category: "credential", severity: "high", action: "", from: "c1", to: "t3", originName: "laptop", projectName: "Prod", isCurrentProject: true, spanId: "", eventId: "" }],
	fanout: [
		{ id: "f2", parentId: "f1", level: 2, kind: "service", label: "/v1/chat", calls: 1, errors: 0 },
		{ id: "f1", parentId: "t1", level: 1, kind: "service", label: "POST", calls: 1, errors: 0 },
	],
};

describe("outboundCallouts", () => {
	it("says what matters: violations, then failed calls, then the busiest connection", () => {
		const c = outboundCallouts(traffic);
		expect(c.map((x) => [x.kind, x.subject, x.target, x.count, x.selectId])).toEqual([
			["violations", "laptop", "", 1, "c1"],
			["errors", "search", "db.internal", 3, "a2->t2"],
			["busiest", "checkout", "api.openai.com", 50, "a1->t1"],
		]);
	});
	it("says nothing without data", () => {
		expect(outboundCallouts(null)).toEqual([]);
		expect(outboundCallouts({ ...traffic, agents: [], edges: [], violations: [] })).toEqual([]);
	});
});

describe("filterOutbound", () => {
	it("returns the same answer without filters", () => {
		expect(filterOutbound(traffic, { threatsOnly: false, actor: null })).toBe(traffic);
	});
	it("keeps one actor, what it reached, its calls and its branches", () => {
		const f = filterOutbound(traffic, { threatsOnly: false, actor: "a1" });
		expect(f.agents.map((a) => a.id)).toEqual(["a1"]);
		expect(f.targets.map((t) => t.id)).toEqual(["t1"]);
		expect(f.edges.map((e) => e.id)).toEqual(["a1->t1"]);
		expect(f.events.map((e) => e.id)).toEqual(["e1"]);
		expect(f.fanout.map((b) => b.id)).toEqual(["f1", "f2"]);
		expect(f.violations).toEqual([]);
	});
	it("keeps only connections with failed calls or violations under 'only threats'", () => {
		const f = filterOutbound(traffic, { threatsOnly: true, actor: null });
		expect(f.edges.map((e) => e.id)).toEqual(["a2->t2", "c1->t3"]);
		expect(f.agents.map((a) => a.id).sort()).toEqual(["a2", "c1"]);
		expect(f.events.map((e) => e.id)).toEqual(["e2"]);
		expect(f.violations.map((v) => v.id)).toEqual(["v1"]);
	});
});
