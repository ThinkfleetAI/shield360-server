/**
 * @jest-environment node
 *
 * SHIELD: response rules — the pure parts: trigger evaluation over the
 * window rows, allow-list precedence, protected addresses, monitor and
 * enforce, approval, the AI threshold (above, below, unavailable), the
 * window SQL's bounds, input parsing, the judge's answer, and what reaches
 * Edge's lists.
 */

import { allowListed, covers, decide, inCooldown, protectionOf, trippedHits, wantsJudge, type Guard, type Hit, type RuleForDecision } from "@/lib/platform/response-rules/decide";
import { judgeBrief, maskTarget, parseVerdict } from "@/lib/platform/response-rules/judge";
import { buildAgentKeyQuery, buildRequestQuery, MAX_GROUPS, metricColumns, toWindowRow, type WindowRow } from "@/lib/platform/response-rules/query";
import { withResponseDecisions } from "@/lib/platform/response-rules/policy";
import { parseAllowValue, parseRuleBody, parseSettingsBody, ttlRemainingSeconds, type ResponseSettingsView } from "@/lib/platform/response-rules/shared";
import { edgeWafPolicy } from "@/lib/platform/edge/waf-policy";
import { emptyEdgeWaf } from "@/lib/platform/edge/waf-settings";

const rule = (over: Partial<RuleForDecision> = {}): RuleForDecision => ({
	id: "r1",
	name: "Scanners",
	mode: "enforce",
	trigger: "path_scan",
	groupBy: "client_ip",
	threshold: 30,
	windowSeconds: 60,
	action: "block",
	blockTtlMinutes: 60,
	cooldownMinutes: 15,
	requireApproval: false,
	...over,
});
const row = (target: string, m0 = 40): WindowRow => ({ target, metrics: { m0 }, summary: { requests: 100, not_found: 60 }, labels: { kind: "scanner" } });
const hit = (over: Partial<RuleForDecision> = {}, target = "203.0.113.7"): Hit => ({ rule: rule(over), row: row(target), observed: 40 });
const guard = (over: Partial<Guard> = {}): Guard => ({ allow: [], protectedAddresses: new Set(), ...over });
const off: ResponseSettingsView = { aiAutoBlock: false, aiThreshold: 0.9, aiActions: ["block"], updatedAt: null };
const on: ResponseSettingsView = { ...off, aiAutoBlock: true };
const verdict = (confidence: number, isAttack = true) => ({ isAttack, confidence, category: "T1595.002", reasoning: "Walks many missing paths." });

describe("trigger evaluation", () => {
	it("trips each rule on the targets at or over its own threshold, with one column per trigger and window", () => {
		const rules = [rule(), rule({ id: "r2", threshold: 50 }), rule({ id: "r3", trigger: "request_rate", threshold: 500 })];
		const columns = metricColumns(rules);
		expect(columns).toHaveLength(2);
		expect(columns[0]).toMatchObject({ trigger: "path_scan", windowSeconds: 60, minThreshold: 30 });
		const rows = [
			{ target: "203.0.113.7", metrics: { m0: 40, m1: 10 }, summary: {}, labels: {} },
			{ target: "203.0.113.8", metrics: { m0: 55, m1: 900 }, summary: {}, labels: {} },
		];
		const hits = trippedHits(rules, columns, rows).map((h) => `${h.rule.id}:${h.row.target}`);
		expect(hits.sort()).toEqual(["r1:203.0.113.7", "r1:203.0.113.8", "r2:203.0.113.8", "r3:203.0.113.8"]);
	});

	it("reads one bounded window: time-limited, grouped, filtered by threshold and capped", () => {
		const columns = metricColumns([rule(), rule({ id: "r2", trigger: "waf_matches", windowSeconds: 120, threshold: 5 })]);
		const now = new Date("2026-11-17T12:00:00Z");
		const q = buildRequestQuery("db.otel_traces", "client_ip", columns, now);
		expect(q.sql).toMatch(/Timestamp >= toDateTime64\(\{start:UInt64\}, 9\) AND Timestamp <= toDateTime64\(\{end:UInt64\}, 9\)/);
		expect(q.sql).toContain(`LIMIT ${MAX_GROUPS}`);
		expect(q.sql).toContain("HAVING target != '' AND (m0 >= {t0:Float64} OR m1 >= {t1:Float64})");
		expect(q.params.end).toBe(now.getTime() / 1000);
		expect(q.params.start).toBe(now.getTime() / 1000 - 120);
		expect(q.params.s0).toBe(now.getTime() / 1000 - 60);
		expect(q.sql).not.toMatch(/SELECT \*/);
		const k = buildAgentKeyQuery("db.otel_traces", metricColumns([rule({ trigger: "ai_tokens", groupBy: "agent_key", threshold: 1000 })]), now);
		expect(k.sql).toContain("has(Events.Name, 'shield360.edge.ai.usage')");
		expect(k.sql).toContain("ev_ts >= toDateTime64({s0:UInt64}, 9)");
	});

	it("reads rows defensively", () => {
		const columns = metricColumns([rule()]);
		const r = toWindowRow({ target: "203.0.113.7", m0: "41", requests: "100", kind: "scanner", country: 7 }, columns);
		expect(r).toEqual({ target: "203.0.113.7", metrics: { m0: 41 }, summary: { requests: 100 }, labels: { kind: "scanner" } });
	});
});

describe("allow list and protection come first", () => {
	it("an allow-listed address or network is skipped, even when AI is sure", () => {
		expect(decide(hit(), guard({ allow: ["203.0.113.0/24"] }), on, verdict(0.99))).toMatchObject({ outcome: "skipped", reason: "allow_listed" });
		expect(decide(hit(), guard({ allow: ["203.0.113.7"] }), off, null).outcome).toBe("skipped");
		expect(decide(hit({ groupBy: "agent_key", action: "alert", trigger: "ai_tokens" }, "key_1"), guard({ allow: ["key:key_1"] }), off, null).outcome).toBe("skipped");
		expect(decide(hit({ groupBy: "asn", action: "alert" }, "15169"), guard({ allow: ["as:15169"] }), off, null).outcome).toBe("skipped");
	});

	it("never challenges or blocks private, loopback or wide targets, or a console address; it alerts instead", () => {
		for (const target of ["10.0.0.5", "127.0.0.1", "192.168.1.9", "::1", "fd00::1"]) {
			expect(decide(hit({}, target), guard(), on, verdict(0.99))).toMatchObject({ outcome: "alerted", action: "alert", reason: "private" });
		}
		expect(decide(hit({}, "203.0.0.0/16"), guard(), off, null)).toMatchObject({ outcome: "alerted", reason: "too_wide" });
		expect(decide(hit({}, "198.51.100.0/24"), guard(), off, null).outcome).toBe("blocked");
		expect(decide(hit(), guard({ protectedAddresses: new Set(["203.0.113.7"]) }), on, verdict(0.99))).toMatchObject({ outcome: "alerted", reason: "console_address" });
		// A network that holds a console address is protected too.
		expect(protectionOf("203.0.113.0/24", new Set(["203.0.113.7"]))).toBe("console_address");
	});

	it("matches networks and addresses in both families", () => {
		expect(covers("203.0.113.0/24", "203.0.113.200")).toBe(true);
		expect(covers("203.0.113.0/24", "203.0.112.1")).toBe(false);
		expect(covers("203.0.113.7", "203.0.113.0/24")).toBe(false);
		expect(covers("2001:db8::/32", "2001:db8:1::5")).toBe(true);
		expect(covers("2001:db8::/32", "203.0.113.7")).toBe(false);
		expect(allowListed("client_ip", "203.0.113.7", ["key:x", "as:1"])).toBe(false);
	});
});

describe("monitor, enforce and approval", () => {
	it("monitor mode only records what would have happened", () => {
		expect(decide(hit({ mode: "monitor" }), guard(), off, null)).toEqual({ outcome: "monitored", decidedBy: "rule", action: "block", reason: null });
		expect(decide(hit({ mode: "monitor", action: "alert" }), guard(), on, verdict(0.95))).toMatchObject({ outcome: "monitored", decidedBy: "ai", action: "block" });
	});

	it("enforce mode acts, or waits for approval when the rule asks for it", () => {
		expect(decide(hit(), guard(), off, null).outcome).toBe("blocked");
		expect(decide(hit({ action: "challenge" }), guard(), off, null).outcome).toBe("challenged");
		expect(decide(hit({ action: "alert" }), guard(), off, null).outcome).toBe("alerted");
		expect(decide(hit({ requireApproval: true }), guard(), off, null).outcome).toBe("pending_approval");
		expect(decide(hit({ requireApproval: true, action: "alert" }), guard(), off, null).outcome).toBe("alerted");
	});

	it("a network owner or agent key never reaches Edge's lists", () => {
		expect(decide(hit({ groupBy: "asn", action: "block" }, "15169"), guard(), on, verdict(0.99))).toMatchObject({ outcome: "alerted", reason: "not_an_address" });
	});
});

describe("AI auto-block threshold", () => {
	const approval = { requireApproval: true, action: "challenge" as const };
	it("at or above the threshold the judge acts at once, past approval", () => {
		expect(decide(hit(approval), guard(), on, verdict(0.9))).toEqual({ outcome: "blocked", decidedBy: "ai", action: "block", reason: null });
		expect(decide(hit({ action: "alert" }), guard(), on, verdict(0.97))).toMatchObject({ outcome: "blocked", decidedBy: "ai" });
	});
	it("below the threshold, or not an attack, the rule's own action applies", () => {
		expect(decide(hit(approval), guard(), on, verdict(0.89))).toMatchObject({ outcome: "pending_approval", decidedBy: "rule", action: "challenge" });
		expect(decide(hit(approval), guard(), on, verdict(0.99, false))).toMatchObject({ outcome: "pending_approval", decidedBy: "rule" });
	});
	it("an unavailable model never blocks on AI", () => {
		expect(decide(hit(approval), guard(), on, { unavailable: "no_model" })).toMatchObject({ outcome: "pending_approval", decidedBy: "rule" });
		expect(decide(hit({ action: "alert" }), guard(), on, { unavailable: "timeout" })).toMatchObject({ outcome: "alerted", decidedBy: "rule" });
	});
	it("turned off, or with no action allowed, the verdict is advisory", () => {
		expect(decide(hit({ action: "alert" }), guard(), off, verdict(0.99))).toMatchObject({ outcome: "alerted", decidedBy: "rule" });
		expect(decide(hit({ action: "alert" }), guard(), { ...on, aiActions: [] }, verdict(0.99)).outcome).toBe("alerted");
		expect(decide(hit({ action: "alert" }), guard(), { ...on, aiActions: ["challenge"] }, verdict(0.99))).toMatchObject({ outcome: "challenged", decidedBy: "ai" });
		expect(wantsJudge(hit(), off)).toBe(false);
		expect(wantsJudge(hit(), on)).toBe(true);
		expect(wantsJudge(hit({ groupBy: "asn" }), on)).toBe(false);
	});
});

describe("cooldown and TTL", () => {
	const now = new Date("2026-11-17T12:00:00Z");
	it("holds within the cooldown only", () => {
		expect(inCooldown(new Date(now.getTime() - 60_000), 15, now)).toBe(true);
		expect(inCooldown(new Date(now.getTime() - 16 * 60_000), 15, now)).toBe(false);
		expect(inCooldown(null, 15, now)).toBe(false);
	});
	it("counts down active actions only", () => {
		const expiresAt = new Date(now.getTime() + 90_000).toISOString();
		expect(ttlRemainingSeconds({ outcome: "blocked", expiresAt }, now.getTime())).toBe(90);
		expect(ttlRemainingSeconds({ outcome: "undone", expiresAt }, now.getTime())).toBeNull();
		expect(ttlRemainingSeconds({ outcome: "blocked", expiresAt: new Date(now.getTime() - 1).toISOString() }, now.getTime())).toBe(0);
	});
});

describe("input", () => {
	const base = { name: "Scanners", trigger: "path_scan", groupBy: "client_ip", threshold: 30, action: "block" };
	it("defaults to monitor mode with a 60 minute TTL", () => {
		const r = parseRuleBody(base);
		expect(r.ok && r.rule).toMatchObject({ mode: "monitor", blockTtlMinutes: 60, cooldownMinutes: 15, windowSeconds: 60, requireApproval: false, enabled: true });
	});
	it("refuses a missing or unbounded TTL, bad fields, and enforcing actions on non-addresses", () => {
		expect(parseRuleBody({ ...base, blockTtlMinutes: 0 })).toEqual({ ok: false, field: "blockTtlMinutes" });
		expect(parseRuleBody({ ...base, blockTtlMinutes: 99_999 })).toEqual({ ok: false, field: "blockTtlMinutes" });
		expect(parseRuleBody({ ...base, blockTtlMinutes: null })).toEqual({ ok: false, field: "blockTtlMinutes" });
		expect(parseRuleBody({ ...base, windowSeconds: 3600 })).toEqual({ ok: false, field: "windowSeconds" });
		expect(parseRuleBody({ ...base, trigger: "nope" })).toEqual({ ok: false, field: "trigger" });
		expect(parseRuleBody({ ...base, groupBy: "agent_key" })).toEqual({ ok: false, field: "groupBy" });
		expect(parseRuleBody({ ...base, groupBy: "asn" })).toEqual({ ok: false, field: "action" });
		expect(parseRuleBody({ ...base, threshold: -1 })).toEqual({ ok: false, field: "threshold" });
		expect(parseRuleBody({ ...base, name: "" })).toEqual({ ok: false, field: "name" });
		expect(parseRuleBody([])).toEqual({ ok: false, field: "body" });
	});
	it("bounds the AI threshold and actions", () => {
		expect(parseSettingsBody({ aiAutoBlock: true })).toEqual({ ok: true, settings: { aiAutoBlock: true, aiThreshold: 0.9, aiActions: ["block"] } });
		expect(parseSettingsBody({ aiAutoBlock: true, aiThreshold: 0.4 })).toEqual({ ok: false, field: "aiThreshold" });
		expect(parseSettingsBody({ aiAutoBlock: true, aiThreshold: 1 })).toEqual({ ok: false, field: "aiThreshold" });
		expect(parseSettingsBody({ aiAutoBlock: true, aiActions: ["revoke"] })).toEqual({ ok: false, field: "aiActions" });
		expect(parseSettingsBody({ aiAutoBlock: "yes" })).toEqual({ ok: false, field: "aiAutoBlock" });
	});
	it("reads allow-list values", () => {
		expect(parseAllowValue(" 203.0.113.7/32 ")).toBe("203.0.113.7");
		expect(parseAllowValue("AS:15169")).toBe("as:15169");
		expect(parseAllowValue("key:abc_1")).toBe("key:abc_1");
		expect(parseAllowValue("key:../x")).toBeNull();
		expect(parseAllowValue("example.com")).toBeNull();
	});
});

describe("the judge", () => {
	it("reads only the verdict object, bounded", () => {
		expect(parseVerdict('Sure: {"isAttack": true, "confidence": 0.93, "category": "T1595.002", "reasoning": "Scanning."}')).toEqual({ isAttack: true, confidence: 0.93, category: "T1595.002", reasoning: "Scanning." });
		expect(parseVerdict('{"isAttack": "yes", "confidence": 0.9}')).toBeNull();
		expect(parseVerdict('{"isAttack": true, "confidence": 1.5}')).toBeNull();
		expect(parseVerdict("no json")).toBeNull();
		expect(parseVerdict('{"isAttack": false, "confidence": 0.2, "category": "<script>"}')?.category).toBe("script");
	});
	it("never sends the model a full client address or an agent key", () => {
		expect(maskTarget("client_ip", "203.0.113.7")).toBe("203.0.113.0/24");
		expect(maskTarget("client_ip", "2001:db8:1:2::5")).toBe("2001:db8:1::/48");
		expect(maskTarget("agent_key", "key_123")).toBe("agent key");
		const brief = judgeBrief({ trigger: "path_scan", targetKind: "client_ip", target: maskTarget("client_ip", "203.0.113.7"), observed: 40, threshold: 30, windowSeconds: 60, summary: { requests: 100 }, labels: {} });
		expect(brief).not.toContain("203.0.113.7");
		expect(brief).toContain("requests=100");
	});
});

describe("what reaches Edge", () => {
	it("adds active blocks and challenges to the served lists without touching the stored ones", () => {
		const waf = emptyEdgeWaf();
		waf.access.deny = ["198.51.100.1"];
		const merged = withResponseDecisions(waf, { deny: ["203.0.113.7"], challenge: ["203.0.113.8", "203.0.113.7"] });
		expect(waf.access.deny).toEqual(["198.51.100.1"]);
		const policy = edgeWafPolicy(merged) as { access: { deny: string[]; challenge?: string[] } };
		expect(policy.access.deny).toEqual(["198.51.100.1", "203.0.113.7"]);
		expect(policy.access.challenge).toEqual(["203.0.113.8"]);
		expect(withResponseDecisions(waf, { deny: [], challenge: [] })).toBe(waf);
		expect(edgeWafPolicy(emptyEdgeWaf())).toBeUndefined();
	});
});
