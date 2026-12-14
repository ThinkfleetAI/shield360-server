/**
 * @jest-environment node
 *
 * SHIELD: AI Defense — event-driven checks: notes are coalesced per
 * environment, flushed after the debounce (never later than the max wait),
 * at once on a fast-path signal, never for ordinary visitors, and never two
 * flushes of one environment at a time.
 */
import { configureTrigger, DEBOUNCE_MS, FAST_MS, flushTenant, MAX_WAIT_MS, noteAgentActivity, noteRaspFindings, noteSpanRows, noteTrapHit, pendingTenants, resetTrigger, type FlushBatch } from "@/lib/platform/rogue/trigger";
import { reportTrapHit } from "@/lib/platform/rogue/traps";

const trace = (i: number) => i.toString(16).padStart(32, "b");
const span = (i: number, status = "404", ip = "203.0.113.7", events: { name: string; attrs: Record<string, string> }[] = []) => ({
	Timestamp: "2026-11-19 12:00:00.000000000",
	TraceId: trace(i + 1),
	SpanAttributes: { "shield360.edge.request_id": `r${i}`, "shield360.edge.client.ip": ip, "http.response.status_code": status, "shield360.edge.path": `/p${i}` },
	"Events.Name": events.map((e) => e.name),
	"Events.Attributes": events.map((e) => e.attrs),
});

let now = 1_000_000;
let flushed: FlushBatch[] = [];
beforeEach(() => {
	jest.useFakeTimers();
	resetTrigger();
	flushed = [];
	now = 1_000_000;
	configureTrigger({ flush: async (b) => void flushed.push(b), now: () => now });
});
afterEach(() => jest.useRealTimers());

const advance = async (ms: number) => {
	now += ms;
	await jest.advanceTimersByTimeAsync(ms);
};

describe("debounce", () => {
	it("coalesces a burst into one flush after the debounce", async () => {
		for (let i = 0; i < 50; i++) noteSpanRows("db_a", [span(i)]);
		noteAgentActivity("db_a", "agent_1");
		noteAgentActivity("db_a", "agent_1");
		await advance(DEBOUNCE_MS - 1);
		expect(flushed).toHaveLength(0);
		await advance(1);
		expect(flushed).toHaveLength(1);
		expect(flushed[0].actors.get("203.0.113.7")!.state.requests).toBe(50);
		expect(Array.from(flushed[0].agents.keys())).toEqual(["agent_1"]);
		expect(pendingTenants()).toEqual([]);
	});

	it("never waits longer than MAX_WAIT_MS under a steady stream", async () => {
		const start = now;
		for (let t = 0; t < 30; t++) {
			noteAgentActivity("db_a", `agent_${t}`);
			await advance(1000);
			if (flushed.length) break;
		}
		expect(flushed).toHaveLength(1);
		expect(now - start).toBeLessThanOrEqual(MAX_WAIT_MS);
	});

	it("keeps environments apart", async () => {
		noteAgentActivity("db_a", "x");
		noteAgentActivity("db_b", "y");
		await advance(DEBOUNCE_MS);
		expect(flushed.map((b) => b.tenantId).sort()).toEqual(["db_a", "db_b"]);
	});
});

describe("fast path", () => {
	it("flushes a decoy hit within FAST_MS", async () => {
		noteSpanRows("db_a", [span(0, "200", "198.51.100.9", [{ name: "shield360.edge.event", attrs: { "shield360.edge.rule": "deception.hit" } }])]);
		await advance(FAST_MS);
		expect(flushed).toHaveLength(1);
		expect(flushed[0].actors.get("198.51.100.9")!.state.decoyHits).toBe(1);
	});

	it("flushes a trap hit within FAST_MS and marks the agent trapped", async () => {
		expect(reportTrapHit({ id: "hit1", databaseConfigId: "db_a", kind: "fake_mcp_tool", trap: "drop_all_tables", actorKind: "agent", actor: "agent_7", at: new Date(now) })).toBe(true);
		await advance(FAST_MS + 5);
		expect(flushed).toHaveLength(1);
		expect(flushed[0].trappedAgents.has("agent_7")).toBe(true);
		expect(reportTrapHit({ id: "bad id!", databaseConfigId: "db_a", kind: "fake_mcp_tool", trap: "x", actorKind: "agent", actor: "a", at: new Date() } as never)).toBe(false);
	});

	it("noteTrapHit for a client becomes a chain delta", async () => {
		noteTrapHit({ id: "h", databaseConfigId: "db_a", kind: "tarpit", trap: "slow", actorKind: "client_ip", actor: "198.51.100.1", at: new Date(now) });
		await advance(FAST_MS);
		expect(flushed[0].actors.get("198.51.100.1")!.state.trapHits).toBe(1);
	});

	it("joins a RASP finding to the client whose Edge span carried its trace, at once", async () => {
		noteSpanRows("db_a", [span(0)]);
		noteRaspFindings("db_a", [{ traceId: trace(1), attack: "sql_injection", rule: "sqli.userinput", decision: "blocked", count: 1, at: now }]);
		await advance(FAST_MS);
		expect(flushed).toHaveLength(1);
		expect(flushed[0].actors.get("203.0.113.7")!.state.raspFindings).toBe(1);
		expect(flushed[0].unresolved.size).toBe(0);
	});

	it("leaves a RASP finding with an unknown trace for the tiny trace read", async () => {
		noteRaspFindings("db_a", [{ traceId: trace(42), attack: "ssrf", rule: "ssrf.private", decision: "monitored", count: 2, at: now }]);
		await advance(FAST_MS);
		expect(flushed[0].unresolved.get(trace(42))!.state.raspFindings).toBe(2);
	});
});

describe("cost", () => {
	it("ignores ordinary visitors, but follows a client once it said something", async () => {
		noteSpanRows("db_a", [span(0, "200", "192.0.2.10")]);
		await advance(DEBOUNCE_MS);
		// Only the once-a-minute ingest mark flushes; no actor.
		expect(flushed.flatMap((b) => Array.from(b.actors.keys()))).toEqual([]);
		expect(flushed[0].ingestSeen).toBe(true);
		flushed = [];
		noteSpanRows("db_a", [span(1, "200", "192.0.2.10")]);
		await advance(DEBOUNCE_MS);
		expect(flushed).toHaveLength(0);
		noteSpanRows("db_a", [span(2, "404", "192.0.2.10")]);
		noteSpanRows("db_a", [span(3, "200", "192.0.2.10")]);
		await advance(DEBOUNCE_MS);
		expect(flushed[0].actors.get("192.0.2.10")!.state.requests).toBe(2);
	});

	it("never runs two flushes of one environment at once", async () => {
		let active = 0;
		let most = 0;
		configureTrigger({
			flush: async () => {
				active += 1;
				most = Math.max(most, active);
				await new Promise((r) => setTimeout(r, 50));
				active -= 1;
			},
		});
		noteAgentActivity("db_a", "x");
		const first = flushTenant("db_a");
		noteAgentActivity("db_a", "y");
		const second = flushTenant("db_a");
		await jest.advanceTimersByTimeAsync(200);
		await Promise.all([first, second]);
		expect(most).toBe(1);
	});

	it("records the first event time per agent and actor (time to contain starts there)", async () => {
		noteAgentActivity("db_a", "agent_1");
		const t1 = now;
		await advance(2000);
		noteAgentActivity("db_a", "agent_1");
		await advance(DEBOUNCE_MS);
		expect(flushed[0].agents.get("agent_1")).toBe(t1);
	});
});
