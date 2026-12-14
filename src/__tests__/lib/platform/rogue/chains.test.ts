/**
 * @jest-environment node
 *
 * SHIELD: AI Defense — attack chains: counts from ingest rows and RASP
 * reports, stage, pace, breadth, mutation, likelihood and fast paths; and
 * the two bounded ClickHouse reads.
 */
import { classify, emptyState, isConfirmed, mergeState, parseState, type ChainState } from "@/lib/platform/rogue/chains/classify";
import { raspDelta, raspFindingsOf, spanDeltas, timeOf } from "@/lib/platform/rogue/chains/ingest";
import { backstopRow, backstopWindow, buildBackstopQuery, buildTraceActorQuery, MAX_ACTORS, MAX_STEP_MS, MAX_TRACES } from "@/lib/platform/rogue/chains/query";

const T0 = Date.parse("2026-11-19T12:00:00Z");
const ts = (ms: number) => `${new Date(ms).toISOString().slice(0, 19).replace("T", " ")}.000000000`;
const trace = (i: number) => i.toString(16).padStart(32, "a");
const span = (i: number, over: Record<string, string> = {}, events: { name: string; attrs: Record<string, string> }[] = []) => ({
	Timestamp: ts(T0 + i * 100),
	TraceId: trace(i + 1),
	SpanAttributes: { "shield360.edge.request_id": `r${i}`, "shield360.edge.client.ip": "203.0.113.7", "http.response.status_code": "404", "shield360.edge.path": `/p${i}`, "shield360.edge.client.kind": "tool", ...over },
	"Events.Name": events.map((e) => e.name),
	"Events.Attributes": events.map((e) => e.attrs),
});
const state = (over: Partial<ChainState>): ChainState => ({ ...emptyState(), ...over });

describe("spanDeltas", () => {
	it("counts an actor's Edge requests, 404s, paths, WAF rules and decoys, and remembers traces", () => {
		const rows = [
			span(0),
			span(1, {}, [{ name: "shield360.edge.event", attrs: { "shield360.edge.rule": "waf.blocked", "shield360.edge.waf.rules": "942100,942200", "shield360.edge.waf.attacks": "sqli" } }]),
			span(2, { "http.response.status_code": "200" }, [{ name: "shield360.edge.event", attrs: { "shield360.edge.rule": "deception.hit" } }]),
			{ Timestamp: ts(T0), TraceId: trace(99), SpanAttributes: { "service.name": "api" } },
		];
		const { deltas, traces } = spanDeltas(rows);
		const s = deltas.get("203.0.113.7")!;
		expect(s).toMatchObject({ requests: 3, notFound: 2, wafEvents: 1, wafBlocked: 1, decoyHits: 1 });
		expect(s.wafRules).toEqual(["942100", "942200"]);
		expect(s.paths).toEqual(["/p0", "/p1", "/p2"]);
		expect(traces.get(trace(2))).toBe("203.0.113.7");
		expect(deltas.size).toBe(1);
	});

	it("falls back to the network when Edge hides the address, and keeps no unshaped value", () => {
		const { deltas } = spanDeltas([span(0, { "shield360.edge.client.ip": "", "shield360.edge.client.network": "203.0.113.0/24", "shield360.edge.path": "/a b<script>" })]);
		expect(deltas.get("203.0.113.0/24")!.paths).toEqual([]);
	});

	it("reads DateTime64 literals", () => {
		expect(timeOf("2026-11-19 12:00:00.123456789")).toBe(T0 + 123);
	});
});

describe("RASP findings", () => {
	it("keeps findings with a trace, turns SDK decoys into trap hits, and counts unblocked data access", () => {
		const f = raspFindingsOf(
			[
				{ name: "shield360.rasp.event", time: T0, attrs: { "shield360.rasp.trace_id": trace(1), "shield360.rasp.attack": "path_traversal", "shield360.rasp.rule": "path.outside_root", "shield360.rasp.decision": "monitored" } },
				{ name: "shield360.rasp.event", time: T0, attrs: { "shield360.rasp.trace_id": trace(2), "shield360.rasp.attack": "deception", "shield360.rasp.decision": "monitored" } },
				{ name: "shield360.rasp.event", time: T0, attrs: { "shield360.rasp.attack": "sql_injection" } },
				{ name: "shield360.rasp.component", attrs: {} },
			],
			"shield360.rasp.event"
		);
		expect(f).toHaveLength(2);
		expect(raspDelta(f[0])).toMatchObject({ raspFindings: 1, dataAccess: 1, raspRules: ["path.outside_root"] });
		expect(raspDelta(f[1])).toMatchObject({ decoyHits: 1, raspFindings: 0 });
	});
});

describe("classify", () => {
	it("walks the stages", () => {
		expect(classify(state({ notFound: 6 })).stage).toBe("recon");
		expect(classify(state({ notFound: 6, wafEvents: 2 })).stages).toEqual(["recon", "probing"]);
		expect(classify(state({ wafEvents: 2, raspFindings: 1 })).stage).toBe("exploitation");
		expect(classify(state({ raspFindings: 1, dataAccess: 1 })).stage).toBe("data_access");
	});

	it("tells machine pace from human pace", () => {
		expect(classify(state({ requests: 40, seconds: [1, 2, 3, 4, 5], firstMs: 1000, lastMs: 5000 })).pace).toBe("machine");
		expect(classify(state({ requests: 6, seconds: [1, 60, 120, 180, 240, 300], firstMs: 0, lastMs: 300_000 })).pace).toBe("human");
		expect(classify(state({ requests: 2 })).pace).toBe("unknown");
	});

	it("rates an autonomous attacker high, with reasons, and a slow human low", () => {
		const fast = classify(state({ requests: 200, seconds: [1, 2, 3, 4], firstMs: 1000, lastMs: 4000, paths: Array.from({ length: 60 }, (_, i) => `/p${i}`), wafEvents: 30, wafRules: Array.from({ length: 12 }, (_, i) => `r${i}`), raspFindings: 2, kinds: ["tool"] }));
		expect(fast.likelihood).toBe(0.99);
		expect(fast.reasons.map((r) => r.code)).toEqual(expect.arrayContaining(["machine_pace", "very_broad_paths", "heavy_mutation", "stages", "automation_client", "rasp_reached_app"]));
		const slow = classify(state({ requests: 8, seconds: [1, 100, 200, 300, 400, 500, 600, 700], firstMs: 0, lastMs: 700_000, wafEvents: 1, wafRules: ["r1"] }));
		expect(slow.likelihood).toBeLessThan(0.3);
		expect(isConfirmed(slow, 0.85)).toBe(false);
	});

	it("takes the fast path on a trap, RASP plus probing, or machine-speed breadth", () => {
		expect(classify(state({ decoyHits: 1 })).fastPath).toBe("trap_hit");
		expect(classify(state({ raspFindings: 1, wafEvents: 1 })).fastPath).toBe("rasp_plus_probing");
		expect(classify(state({ raspFindings: 1 })).fastPath).toBeNull();
		expect(classify(state({ requests: 50, seconds: [1, 2], firstMs: 1000, lastMs: 2000, paths: Array.from({ length: 25 }, (_, i) => `/${i}`) })).fastPath).toBe("machine_breadth");
		expect(isConfirmed(classify(state({ decoyHits: 1 })), 0.99)).toBe(true);
	});

	it("merges in any order and caps its sets; a stored state round-trips", () => {
		const a = state({ requests: 1, paths: ["/a"], seconds: [1], firstMs: 5, lastMs: 5 });
		const b = state({ requests: 2, paths: ["/b"], seconds: [2], firstMs: 3, lastMs: 9 });
		expect(mergeState(a, b)).toEqual(mergeState(b, a));
		const big = mergeState(emptyState(), { paths: Array.from({ length: 500 }, (_, i) => `/${i}`) });
		expect(big.paths.length).toBe(100);
		expect(parseState(JSON.parse(JSON.stringify(mergeState(a, b))))).toEqual(mergeState(a, b));
		expect(parseState("junk")).toEqual(emptyState());
	});
});

describe("bounded reads", () => {
	const now = new Date(T0);
	it("the backstop reads at most MAX_STEP_MS, refuses an hour+, groups, filters and caps", () => {
		expect(backstopWindow(null, now).start.getTime()).toBe(T0 - MAX_STEP_MS);
		expect(backstopWindow(new Date(T0 - 3_600_000), now).start.getTime()).toBe(T0 - MAX_STEP_MS);
		expect(backstopWindow(new Date(T0 - 30_000), now).start.getTime()).toBe(T0 - 30_000);
		const built = buildBackstopQuery("db.otel_traces", backstopWindow(null, now));
		expect(built.sql).toContain("GROUP BY actor");
		expect(built.sql).toContain("HAVING actor != ''");
		expect(built.sql).toContain(`LIMIT ${MAX_ACTORS}`);
		expect(built.params).toEqual({ start: T0 - MAX_STEP_MS, end: T0 });
		expect(() => buildBackstopQuery("t", { start: new Date(T0 - 3_600_001), end: now })).toThrow();
	});

	it("parses a backstop row", () => {
		expect(backstopRow({ actor: "203.0.113.7", requests: "12", not_found: 7, paths: ["/a", 3], seconds: ["1", 2], traces: [trace(1), "zz"], fake_bot: 1 })).toMatchObject({ actor: "203.0.113.7", state: { requests: 12, notFound: 7, paths: ["/a"], seconds: [1, 2], traces: [trace(1)], fakeBot: true } });
		expect(backstopRow({ actor: "" })).toBeNull();
	});

	it("the trace read names only the traces (bound), within 15 minutes, capped", () => {
		const built = buildTraceActorQuery("db.otel_traces", [trace(1), trace(1), "nope", ...Array.from({ length: 300 }, (_, i) => trace(i + 10))], now)!;
		expect(built.sql).toContain("TraceId IN {traces:Array(String)}");
		expect((built.params.traces as string[]).length).toBe(MAX_TRACES);
		expect(built.params.start).toBe(T0 - 15 * 60_000);
		expect(buildTraceActorQuery("t", ["nope"], now)).toBeNull();
	});
});
