/**
 * @jest-environment node
 */
import { checkGuardrails, refusedAtEdge } from "@/lib/security/rules/guardrails";
import { evaluate } from "@/lib/security/rules/evaluate";
import { normalisePath, parseRule, parseRuleSet, pathUnder, RULE_LIMITS, stampChanges, storedRuleSet, type SecurityRule, type SecurityRuleSet } from "@/lib/security/rules/model";
import { buildEdgeHitsQuery, buildEdgeSampleQuery, buildRaspHitsQuery, firstSegment, HITS_MAX_RULES, SAMPLE_LIMIT } from "@/lib/security/rules/traffic";
import { tenantPredicate } from "@/lib/platform/collector/tenant";

const base = { id: "r1", name: "Rule", threat: { kind: "attack", category: "sql_injection" }, action: { type: "block" } };
const ok = (raw: Record<string, unknown>): SecurityRule => {
	const p = parseRule({ ...base, ...raw });
	if (!p.ok) throw new Error(p.problem);
	return p.rule;
};

describe("rule model", () => {
	it("defaults a rule to anyone, every app, enabled, enforced wherever it can be", () => {
		expect(ok({})).toMatchObject({ source: { kind: "any" }, target: { apps: [], paths: [], methods: [] }, enabled: true, enforcedAt: "auto", note: "" });
	});

	it("refuses kinds it does not know, never ignores them", () => {
		expect(parseRule({ ...base, source: { kind: "device_posture", managed: true } })).toEqual({ ok: false, problem: "unsupported_kind", field: "source" });
		expect(parseRule({ ...base, action: { type: "quarantine" } })).toEqual({ ok: false, problem: "unsupported_kind", field: "action" });
		// SHIELD: identity-aware access — the identity source and sign-in action exist now, and are checked in full.
		expect(parseRule({ ...base, source: { kind: "identity", provider: "okta", groups: ["eng"] } })).toEqual({ ok: false, problem: "identity", field: "source" });
		expect(parseRule({ ...base, action: { type: "require_sign_in", providers: ["okta"] } })).toEqual({ ok: false, problem: "sign_in", field: "action" });
		expect(parseRule({ ...base, threat: { kind: "anomaly" } })).toEqual({ ok: false, problem: "unsupported_kind", field: "threat" });
	});

	it("checks every field", () => {
		const bad: [Record<string, unknown>, string][] = [
			[{ id: "Bad Id" }, "id"],
			[{ name: "" }, "name"],
			[{ name: "x".repeat(121) }, "name"],
			[{ threat: { kind: "attack", category: "nope" } }, "category"],
			[{ threat: { kind: "managed_rule", ruleId: 12 }, action: { type: "disable" } }, "managed_rule"],
			[{ threat: { kind: "rate", requestsPerSecond: 0 }, action: { type: "block" } }, "rate"],
			[{ source: { kind: "cidr", cidrs: ["300.1.1.1"] } }, "cidr"],
			[{ source: { kind: "cidr", cidrs: [] } }, "cidr"],
			[{ source: { kind: "geo", countries: ["USA"] } }, "country"],
			[{ target: { paths: ["api"] } }, "path"],
			[{ target: { paths: ['/a"b'] } }, "path"],
			[{ target: { methods: ["get me"] } }, "method"],
			[{ target: { apps: ["bad\"app"] } }, "app"],
			[{ action: { type: "disable" } }, "action_threat"],
			[{ threat: { kind: "rate", requestsPerSecond: 5 }, action: { type: "allow" } }, "action_threat"],
			[{ enforcedAt: "everywhere" }, "enforced_at"],
		];
		for (const [raw, problem] of bad) {
			const p = parseRule({ ...base, ...raw });
			expect(p.ok ? "ok" : p.problem).toBe(problem);
		}
	});

	it("normalizes paths, methods, countries and addresses", () => {
		expect(normalisePath("/api/chat/*")).toBe("/api/chat");
		expect(normalisePath("/legacy/")).toBe("/legacy");
		expect(normalisePath("/../etc")).toBeNull();
		const r = ok({ source: { kind: "geo", countries: ["us", "DE"], asns: [15169] }, target: { paths: ["/a/*", "/a"], methods: ["post"] } });
		expect(r.source).toEqual({ kind: "geo", countries: ["US", "DE"], asns: [15169], except: false });
		expect(r.target).toEqual({ apps: [], paths: ["/a"], methods: ["POST"] });
		expect(ok({ source: { kind: "cidr", cidrs: ["0.0.0.0/0", "::/0"] } }).source).toEqual({ kind: "any" });
		expect(ok({ source: { kind: "cidr", cidrs: ["2001:DB8::/32", "198.51.100.1/32"] } }).source).toEqual({ kind: "cidr", cidrs: ["2001:db8::/32", "198.51.100.1"] });
		expect(ok({ target: { paths: ["/"] } }).target.paths).toEqual([]);
	});

	it("a rule set is all or nothing, names the first bad rule, and keeps ids unique", () => {
		expect(parseRuleSet({ rules: [base, { ...base }] })).toMatchObject({ ok: false, index: 1, problem: "duplicate_id" });
		expect(parseRuleSet({ rules: [base, { ...base, id: "r2", name: "" }] })).toMatchObject({ ok: false, index: 1, problem: "name" });
		expect(parseRuleSet({ rules: Array.from({ length: RULE_LIMITS.rules + 1 }, (_, i) => ({ ...base, id: `r${i}` })) })).toMatchObject({ ok: false, problem: "too_many" });
		expect(parseRuleSet({ rules: [], groups: { packs: { log4shell: "yes" } } })).toMatchObject({ ok: false, problem: "groups" });
		const fresh = parseRuleSet({ rules: [{ ...base, id: undefined }] }, () => "generated");
		expect(fresh.ok && fresh.set.rules[0].id).toBe("generated");
	});

	it("stored rule sets drop what no longer validates, never the rest", () => {
		const set = storedRuleSet({ rules: [base, { ...base, id: "r2", threat: { kind: "gone" } }, { ...base, id: "r3" }] });
		expect(set.rules.map((r) => r.id)).toEqual(["r1", "r3"]);
	});

	it("stamps only rules that changed", () => {
		const before: SecurityRuleSet = { rules: [{ ...ok({}), changedAt: "2026-11-01T00:00:00.000Z", changedByUserId: "u1" }, { ...ok({ id: "r2" }), changedAt: "2026-11-01T00:00:00.000Z", changedByUserId: "u1" }], groups: { packs: {}, crawlerVerify: null } };
		const next: SecurityRuleSet = { ...before, rules: [before.rules[0], { ...before.rules[1], name: "Renamed" }, ok({ id: "r3" })] };
		const stamped = stampChanges(before, next, "u2", new Date("2026-11-18T00:00:00Z"));
		expect(stamped.rules.map((r) => r.changedByUserId)).toEqual(["u1", "u2", "u2"]);
		expect(stamped.rules[0].changedAt).toBe("2026-11-01T00:00:00.000Z");
	});

	it("paths match on a segment boundary, as Edge's pathUnder", () => {
		expect(pathUnder("/api", "/api")).toBe(true);
		expect(pathUnder("/api/x", "/api")).toBe(true);
		expect(pathUnder("/apiary", "/api")).toBe(false);
	});

	it("first match wins: allow /health above a block of everything under /", () => {
		const rules = [
			ok({ id: "health", threat: { kind: "any_request" }, target: { paths: ["/health"] }, action: { type: "allow" } }),
			ok({ id: "admin", threat: { kind: "any_request" }, target: { paths: ["/"] }, source: { kind: "cidr", cidrs: ["198.51.100.0/24"] }, action: { type: "block" } }),
		];
		expect(evaluate(rules, { app: "a", path: "/health", method: "GET", ip: "198.51.100.4" }).action).toBe("allow");
		expect(evaluate(rules, { app: "a", path: "/orders", method: "GET", ip: "198.51.100.4" }).action).toBe("block");
		expect(evaluate(rules, { app: "a", path: "/orders", method: "GET", ip: "192.0.2.4" }).action).toBe("none");
		expect(evaluate([{ ...rules[0], enabled: false }, rules[1]], { app: "a", path: "/health", method: "GET", ip: "198.51.100.4" }).action).toBe("block");
	});
});

describe("guardrails", () => {
	const blockFrom = (cidr: string, extra: Record<string, unknown> = {}): SecurityRuleSet => ({ rules: [ok({ threat: { kind: "any_request" }, source: { kind: "cidr", cidrs: [cidr] }, ...extra })], groups: { packs: {}, crawlerVerify: null } });
	const none = new Set<string>();
	it("refuses blocks of private, reserved and wide ranges", () => {
		expect(checkGuardrails(blockFrom("192.168.0.0/24"), none, null)?.reason).toBe("private");
		expect(checkGuardrails(blockFrom("127.0.0.1"), none, null)?.reason).toBe("private");
		expect(checkGuardrails(blockFrom("fd00::/8"), none, null)?.reason).toBe("private");
		expect(checkGuardrails(blockFrom("44.0.0.0/12"), none, null)?.reason).toBe("too_wide");
		expect(checkGuardrails(blockFrom("44.10.0.0/16"), none, null)).toBeNull();
	});
	it("refuses the caller's address and our people's, also when a range covers them", () => {
		expect(checkGuardrails(blockFrom("203.0.113.0/24"), none, "203.0.113.9")?.reason).toBe("caller_address");
		expect(checkGuardrails(blockFrom("203.0.113.0/24"), new Set(["203.0.113.50"]), null)?.reason).toBe("console_address");
		expect(checkGuardrails(blockFrom("203.0.113.0/24", { action: { type: "challenge" } }), new Set(["203.0.113.50"]), null)?.reason).toBe("console_address");
	});
	it("checks only enabled blocks and challenges", () => {
		expect(checkGuardrails(blockFrom("10.0.0.0/8", { action: { type: "allow" } }), none, null)).toBeNull();
		expect(checkGuardrails(blockFrom("10.0.0.0/8", { enabled: false }), none, null)).toBeNull();
		expect(checkGuardrails(blockFrom("10.0.0.0/8", { action: { type: "monitor" } }), none, null)).toBeNull();
	});
	it("an attack rule from everywhere is fine; every request from everyone is not", () => {
		const attack: SecurityRuleSet = { rules: [ok({ source: { kind: "cidr", cidrs: ["0.0.0.0/0"] } })], groups: { packs: {}, crawlerVerify: null } };
		expect(checkGuardrails(attack, none, null)).toBeNull();
		expect(checkGuardrails(blockFrom("0.0.0.0/0"), none, null)?.reason).toBe("too_broad");
		expect(checkGuardrails(blockFrom("0.0.0.0/0", { target: { paths: ["/admin"] } }), none, null)).toBeNull();
	});
	it("refuses private addresses on the way out to Edge too", () => {
		expect(refusedAtEdge("10.1.2.3")).toBe(true);
		expect(refusedAtEdge("198.51.100.1")).toBe(false);
	});
});

describe("test-against-traffic reads", () => {
	const now = new Date("2026-11-18T12:00:00Z");
	const rules = [ok({ source: { kind: "cidr", cidrs: ["198.51.100.0/24"] }, target: { apps: ["api"], paths: ["/api/chat"], methods: ["POST"] } })];
	it("Edge: one column per rule, every value bound, the last day only", () => {
		const q = buildEdgeHitsQuery("otel_traces", rules, now);
		expect(q?.columns).toEqual({ r1: "h0" });
		expect(q?.built.sql).not.toContain("198.51.100");
		expect(q?.built.sql).not.toContain("/api");
		expect(q?.built.params).toMatchObject({ r0c: ["198.51.100.0/24"], r0a: ["api"], r0s: ["/api"], r0x: ["POST"], r0k: ["sqli"] });
		expect((q?.built.params.end as number) - (q?.built.params.start as number)).toBe(86_400);
		expect(firstSegment("/api/chat/x")).toBe("/api");
	});
	it("caps the rules counted in one read", () => {
		const many = Array.from({ length: 150 }, (_, i) => ok({ id: `r${i}` }));
		expect(Object.keys(buildEdgeHitsQuery("t", many, now)?.columns ?? {})).toHaveLength(HITS_MAX_RULES);
	});
	it("RASP: tenant-scoped, a rule with a source is not counted (events carry no address)", () => {
		const q = buildRaspHitsQuery("db_a", [...rules, ok({ id: "r2", target: { apps: ["api"] } })], ["custom-x"], now);
		expect(q?.built.sql).toContain(tenantPredicate("db_a"));
		expect(q?.columns).toEqual({ r2: "h1" });
		expect(q?.reported).toEqual({ "custom-x": "e0" });
	});
	it("samples are few and masked to the client's network", () => {
		const q = buildEdgeSampleQuery("t", rules[0], now);
		expect(q?.sql).toContain(`LIMIT ${SAMPLE_LIMIT}`);
		expect(q?.sql).not.toContain("shield360.edge.client.ip') AS");
	});
});
