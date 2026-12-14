/**
 * @jest-environment node
 */
import { emptyEdgeWaf, type EdgeWafSettings } from "@/lib/platform/edge/waf-settings";
import { compileRuleExpr, evaluateRuleExpr, type RuleSubject } from "@/lib/security/rasp/rule-expr";
import type { RaspCustomRule } from "@/lib/security/rasp/custom-rules";
import type { RaspSettings } from "@/lib/security/rasp/types";

type RaspSettingsLike = Pick<RaspSettings, "attacks">;
import {
	applyEdge,
	applyRasp,
	compileAll,
	compileEdge,
	compileRaspForApp,
	crsRuleIds,
	defaultRuleId,
	evaluatedOrder,
	type RaspAppContext,
} from "@/lib/security/rules/compile";
import { evaluate, type RequestSample } from "@/lib/security/rules/evaluate";
import { parseRule, type SecurityRule, type SecurityRuleSet } from "@/lib/security/rules/model";

const rule = (raw: Record<string, unknown>): SecurityRule => {
	const parsed = parseRule({ name: String(raw.id), ...raw });
	if (!parsed.ok) throw new Error(`bad rule ${String(raw.id)}: ${parsed.problem}`);
	return parsed.rule;
};
const set = (...rules: SecurityRule[]): SecurityRuleSet => ({ rules, groups: { packs: {}, crawlerVerify: null } });

// The owner's examples (2026-11-18).
const blockSqliEverywhere = rule({ id: "sqli-block", threat: { kind: "attack", category: "sql_injection" }, source: { kind: "cidr", cidrs: ["0.0.0.0/0", "::/0"] }, action: { type: "block" } });
const scannerException = rule({
	id: "scanner",
	threat: { kind: "attack", category: "sql_injection" },
	source: { kind: "cidr", cidrs: ["10.20.0.0/16"] },
	target: { apps: ["base316-api"] },
	action: { type: "allow" },
});
const blockAnyAttackFromRange = rule({ id: "bad-range", threat: { kind: "any_attack" }, source: { kind: "cidr", cidrs: ["203.0.113.0/24"] }, action: { type: "block" } });
const blockPromptInjection = rule({ id: "chat-pi", threat: { kind: "attack", category: "prompt_injection" }, target: { paths: ["/api/chat/*"] }, action: { type: "block" } });
const disableCrsOnLegacy = rule({ id: "legacy-942100", threat: { kind: "managed_rule", ruleId: 942100 }, target: { paths: ["/legacy/*"] }, action: { type: "disable" } });

const edgeCtx = (settings: EdgeWafSettings = emptyEdgeWaf()) => ({ settings, appRoutes: { "base316-api": ["api"], "base316-app": ["web"] }, ourPeople: [] });
const app = (name: string, extra: Partial<RaspAppContext> = {}): RaspAppContext => ({ app: name, mode: "monitor", attacks: {}, enabled: true, killSwitch: false, active: true, ...extra });

/** A RASP finding as the SDK judges custom rules on it. */
function finding(appName: string, attack: string, ip: string, path = "/orders"): RuleSubject {
	return { app: appName, request: { method: "GET", path, route: path, ip, headers: {}, query: {}, body: {} }, inputs: [], sink: "pg.query", attack: { type: attack, rule: "sqli.userinput" } };
}

/**
 * What RASP does with a finding, as the SDK would: the built-in check's mode,
 * then the custom rules in order (the first that blocks wins), capped by the
 * custom-rule mode.
 */
function raspDecision(attacks: Record<string, string>, mode: string, rules: RaspCustomRule[], subject: RuleSubject): "blocked" | "monitored" {
	const attack = subject.attack?.type as string;
	if ((attacks[attack] ?? mode) === "block") return "blocked";
	const customMode = attacks.custom_rule ?? mode;
	for (const r of rules) {
		const compiled = compileRuleExpr(r.expression);
		if (!compiled.ok) throw new Error(`expression did not compile: ${r.expression}`);
		if (compiled.expr.phase !== "finding") continue;
		if (evaluateRuleExpr(compiled.expr, subject).matched && r.action === "block" && customMode === "block") return "blocked";
	}
	return "monitored";
}

describe("security rules compiler: the owner's examples", () => {
	it("blocks SQL injection from everywhere on every app: RASP's SQL check blocks, Edge says its WAF mode decides", () => {
		const rs = set(blockSqliEverywhere);
		const { rasp, results } = compileRaspForApp(rs, app("orders"));
		expect(rasp.attacks.sql_injection).toBe("block");
		expect(rasp.customRules).toEqual([]);
		expect(results["sqli-block"].status).toBe("enforced");
		const edge = compileEdge(rs, edgeCtx());
		expect(edge.results["sqli-block"].notes.map((n) => n.code)).toEqual(expect.arrayContaining(["edge_waf_mode", "edge_waf_local"]));
		// Nothing is written to Edge for a category block: Edge's rule set scores every category together.
		expect(edge.edge.deny).toEqual([]);
		expect(edge.edge.exclusions).toEqual([]);
	});

	it("puts the scanner exception above the block on base316-api only, and RASP agrees with the rule order", () => {
		const rs = set(scannerException, blockSqliEverywhere);
		// The custom-rule mode is monitor: the compiler never raises it, it asks for the change.
		const asked = compileRaspForApp(rs, app("base316-api"));
		expect(asked.rasp.attacks.custom_rule).toBeUndefined();
		expect(asked.rasp.settingChanges).toEqual([{ attack: "custom_rule", from: "monitor", to: "block", ruleIds: ["sqli-block"] }]);
		expect(asked.results["sqli-block"].status).toBe("report_only");
		expect(asked.results["sqli-block"].notes.map((n) => n.code)).toContain("rasp_custom_mode_needed");
		// Once the person confirmed it (the app's custom-rule mode is block):
		const api = compileRaspForApp(rs, app("base316-api", { attacks: { custom_rule: "block" } }));
		expect(api.rasp.settingChanges).toEqual([]);
		// The built-in check reports, the block is a custom rule that leaves the scanner out.
		expect(api.rasp.attacks.sql_injection ?? "monitor").toBe("monitor");
		const block = api.rasp.customRules.find((r) => r.id === "s360-sqli-block");
		expect(block?.expression).toBe('attack.type == "sql_injection" && !(attack.type == "sql_injection" && request.ip.inCidr("10.20.0.0/16"))');
		expect(api.results["sqli-block"].status).toBe("enforced");
		// Other apps: the scanner exception is not theirs, so the plain block stays.
		const other = compileRaspForApp(rs, app("orders"));
		expect(other.rasp.attacks.sql_injection).toBe("block");
		expect(other.rasp.customRules).toEqual([]);

		// What RASP will do equals what the rule set says, request by request.
		const cases: [string, string, "blocked" | "monitored"][] = [
			["base316-api", "10.20.3.4", "monitored"],
			["base316-api", "198.51.100.7", "blocked"],
			["orders", "10.20.3.4", "blocked"],
		];
		for (const [appName, ip, expected] of cases) {
			const c = appName === "base316-api" ? api : other;
			expect(raspDecision({ custom_rule: "block", ...(c.rasp.attacks as Record<string, string>) }, "monitor", c.rasp.customRules, finding(appName, "sql_injection", ip))).toBe(expected);
			const sample: RequestSample = { app: appName, path: "/orders", method: "GET", ip, attack: "sql_injection" };
			const verdict = evaluate(rs.rules, sample);
			expect(verdict.action === "block" ? "blocked" : "monitored").toBe(expected);
		}
		// Edge cannot except a category by source: said, not widened.
		const edge = compileEdge(rs, edgeCtx());
		expect(edge.results.scanner.status).toBe("not_enforced");
		expect(edge.results.scanner.notes.map((n) => n.code)).toContain("edge_no_source");
		expect(edge.edge.allow).toEqual([]);
	});

	it("an exception placed below the block is shadowed: first match wins", () => {
		const rs = set(blockSqliEverywhere, scannerException);
		const api = compileRaspForApp(rs, app("base316-api"));
		expect(api.rasp.attacks.sql_injection).toBe("block");
		expect(api.results.scanner.notes.map((n) => n.code)).toContain("shadowed");
		expect(evaluate(rs.rules, { app: "base316-api", path: "/", method: "GET", ip: "10.20.0.9", attack: "sql_injection" }).action).toBe("block");
	});

	it("lowers a settings block so the exception wins, and keeps blocking everyone else", () => {
		const rs = set(scannerException);
		// Under a custom-rule mode of monitor the re-expressed block could not block: the built-in block stays, and the change is asked for.
		const asked = compileRaspForApp(rs, app("base316-api", { attacks: { sql_injection: "block" } }));
		expect(asked.rasp.attacks.sql_injection).toBeUndefined();
		expect(asked.rasp.customRules).toEqual([]);
		expect(asked.results.scanner.status).toBe("not_enforced");
		expect(asked.rasp.settingChanges.map((c) => c.attack)).toEqual(["custom_rule"]);
		const api = compileRaspForApp(rs, app("base316-api", { attacks: { sql_injection: "block", custom_rule: "block" } }));
		expect(api.rasp.attacks.sql_injection).toBe("monitor");
		const fallback = api.rasp.customRules.find((r) => r.id === defaultRuleId("sql_injection"));
		expect(fallback).toBeDefined();
		const attacks = { custom_rule: "block", ...api.rasp.attacks } as Record<string, string>;
		expect(raspDecision(attacks, "monitor", api.rasp.customRules, finding("base316-api", "sql_injection", "10.20.1.1"))).toBe("monitored");
		expect(raspDecision(attacks, "monitor", api.rasp.customRules, finding("base316-api", "sql_injection", "192.0.2.10"))).toBe("blocked");
		expect(api.results.scanner.notes.map((n) => n.code)).toContain("rasp_builtin_lowered");
	});

	it("blocks any attack from a range in RASP (a finding rule), and says Edge cannot scope its rule set by source", () => {
		const rs = set(blockAnyAttackFromRange);
		const c = compileRaspForApp(rs, app("orders", { attacks: { custom_rule: "block" } }));
		const r = c.rasp.customRules.find((x) => x.id === "s360-bad-range");
		expect(r?.action).toBe("block");
		expect(compileRuleExpr(r?.expression).ok).toBe(true);
		const attacks = { custom_rule: "block", ...c.rasp.attacks } as Record<string, string>;
		expect(raspDecision(attacks, "monitor", c.rasp.customRules, finding("orders", "command_injection", "203.0.113.9"))).toBe("blocked");
		expect(raspDecision(attacks, "monitor", c.rasp.customRules, finding("orders", "command_injection", "198.51.100.9"))).toBe("monitored");
		const edge = compileEdge(rs, edgeCtx());
		expect(edge.results["bad-range"].notes.map((n) => n.code)).toContain("edge_no_source");
		// Never widened to a deny of every request from the range.
		expect(edge.edge.deny).toEqual([]);
	});

	it("blocks prompt injection with Edge's AI app checks on the app routes, warning that they cover the whole route", () => {
		const rs = set(blockPromptInjection);
		const all = compileAll(rs, edgeCtx(), [app("base316-api")]);
		expect(all.edge.routes.api.aiApp).toEqual({ mode: "block", injection: true });
		expect(all.edge.routes.web.aiApp).toEqual({ mode: "block", injection: true });
		const compiled = all.rules[0];
		expect(compiled.edge.status).toBe("enforced");
		expect(compiled.edge.notes.map((n) => n.code)).toContain("edge_whole_route");
		expect(compiled.sdkGuard.notes.map((n) => n.code)).toEqual(["sdk_guard_in_code"]);
		// RASP has no prompt injection check: nothing compiled there.
		expect(compileRaspForApp(rs, app("base316-api")).rasp.customRules).toEqual([]);
		// The route keeps the defaults it had, with the AI checks on.
		const settings = emptyEdgeWaf();
		settings.defaults.mode = "block";
		const applied = applyEdge(settings, all.edge);
		expect(applied.routes.api.mode).toBe("block");
		expect(applied.routes.api.aiApp?.enabled).toBe(true);
		expect(applied.routes.api.aiApp?.injection).toBe(true);
	});

	it("disables CRS 942100 under /legacy as an Edge exclusion", () => {
		const rs = set(disableCrsOnLegacy);
		const edge = compileEdge(rs, edgeCtx());
		expect(edge.edge.exclusions).toEqual([{ route: "*", rules: [942100], pathPrefix: "/legacy", note: "rules engine: legacy-942100" }]);
		expect(edge.results["legacy-942100"].status).toBe("enforced");
		const applied = applyEdge(emptyEdgeWaf(), edge.edge);
		expect(applied.exclusions).toHaveLength(1);
	});
});

describe("security rules compiler: Edge", () => {
	it("access lists: block, challenge and allow by range, environment-wide only", () => {
		const rs = set(
			rule({ id: "deny", threat: { kind: "any_request" }, source: { kind: "cidr", cidrs: ["198.51.100.0/24"] }, action: { type: "block" } }),
			rule({ id: "chal", threat: { kind: "any_request" }, source: { kind: "cidr", cidrs: ["192.0.2.7"] }, action: { type: "challenge" } }),
			rule({ id: "scoped", threat: { kind: "any_request" }, source: { kind: "cidr", cidrs: ["192.0.2.8"] }, target: { apps: ["base316-api"] }, action: { type: "block" } })
		);
		const { edge, results } = compileEdge(rs, edgeCtx());
		expect(edge.deny).toEqual(["198.51.100.0/24"]);
		expect(edge.challenge).toEqual(["192.0.2.7"]);
		// Edge's lists are environment-wide: a rule for one app is not widened to every app.
		expect(results.scoped.notes.map((n) => n.code)).toContain("edge_env_wide");
		const applied = applyEdge(emptyEdgeWaf(), edge, (a) => a === "192.0.2.7");
		expect(applied.access.deny).toEqual(["198.51.100.0/24"]);
		expect((applied.access as { challenge?: string[] }).challenge).toBeUndefined();
	});

	it("an allow above a deny of the same range says Edge's deny list wins", () => {
		const rs = set(
			rule({ id: "ok", threat: { kind: "any_request" }, source: { kind: "cidr", cidrs: ["198.51.100.5"] }, action: { type: "allow" } }),
			rule({ id: "deny", threat: { kind: "any_request" }, source: { kind: "cidr", cidrs: ["198.51.100.0/24"] }, action: { type: "block" } })
		);
		expect(compileEdge(rs, edgeCtx()).results.ok.notes.map((n) => n.code)).toContain("edge_deny_wins");
	});

	it("country rules keep their priority order and come before the settings' own", () => {
		const settings = emptyEdgeWaf();
		settings.geo.rules = [{ action: "block", countries: ["KP"], asns: [], except: false, routes: [] }];
		const rs = set(
			rule({ id: "allow-us", threat: { kind: "any_request" }, source: { kind: "geo", countries: ["US"] }, action: { type: "allow" } }),
			rule({ id: "challenge-rest", threat: { kind: "any_request" }, source: { kind: "geo", countries: ["US"], except: true }, target: { apps: ["base316-app"] }, action: { type: "challenge" } })
		);
		const { edge } = compileEdge(rs, edgeCtx(settings));
		const applied = applyEdge(settings, edge);
		expect(applied.geo.rules?.map((r) => r.action)).toEqual(["allow", "challenge", "block"]);
		expect(applied.geo.rules?.[1].routes).toEqual(["web"]);
	});

	it("category exceptions become exclusions of that category's CRS rules", () => {
		const rs = set(rule({ id: "xss-cms", threat: { kind: "attack", category: "xss" }, target: { paths: ["/cms"], methods: ["POST"] }, action: { type: "allow" } }));
		const { edge } = compileEdge(rs, edgeCtx());
		const ids = crsRuleIds(["xss"]);
		expect(ids.length).toBeGreaterThan(0);
		expect(edge.exclusions.flatMap((e) => e.rules)).toEqual(ids);
		expect(edge.exclusions.every((e) => e.pathPrefix === "/cms" && e.methods?.[0] === "POST" && e.rules.length <= 50)).toBe(true);
	});

	it("rate rules set the route's rate limit, copying its defaults so nothing else changes", () => {
		const settings = emptyEdgeWaf();
		settings.defaults.mode = "block";
		settings.defaults.paranoiaLevel = 2;
		const rs = set(rule({ id: "rate", threat: { kind: "rate", requestsPerSecond: 20, burst: 40 }, target: { apps: ["base316-api"] }, action: { type: "block" } }));
		const applied = applyEdge(settings, compileEdge(rs, edgeCtx(settings)).edge);
		expect(applied.routes.api).toMatchObject({ mode: "block", paranoiaLevel: 2, rateLimit: { requestsPerSecond: 20, burst: 40 } });
	});

	it("managed groups turn rule packs on and off over the settings", () => {
		const settings = emptyEdgeWaf();
		settings.rulePacks = ["log4shell"];
		const rs: SecurityRuleSet = { rules: [], groups: { packs: { log4shell: false, spring4shell: true, unknown: true }, crawlerVerify: true } };
		const applied = applyEdge(settings, compileEdge(rs, edgeCtx(settings)).edge);
		expect(applied.rulePacks).toEqual(["spring4shell"]);
		expect(applied.bots.verify).toBe(true);
	});

	it("a rule pinned to RASP compiles nothing at Edge, and a disabled rule compiles nowhere", () => {
		const pinned = rule({ ...blockAnyAttackFromRange, id: "pinned", enforcedAt: "rasp", threat: { kind: "any_request" }, source: { kind: "cidr", cidrs: ["203.0.113.0/24"] } });
		const off = rule({ id: "off", enabled: false, threat: { kind: "any_request" }, source: { kind: "cidr", cidrs: ["198.51.100.1"] }, action: { type: "block" } });
		const { edge } = compileEdge(set(pinned, off), edgeCtx());
		expect(edge.deny).toEqual([]);
		expect(compileRaspForApp(set(off), app("orders")).rasp.customRules).toEqual([]);
	});
});

describe("security rules compiler: RASP", () => {
	it("request rules carry path, method and range, matching on a segment boundary like Edge", () => {
		const rs = set(rule({ id: "admin", threat: { kind: "any_request" }, source: { kind: "cidr", cidrs: ["198.51.100.0/24"] }, target: { paths: ["/admin"], methods: ["POST"] }, action: { type: "block" } }));
		const c = compileRaspForApp(rs, app("orders"));
		const expr = c.rasp.customRules[0].expression;
		const compiled = compileRuleExpr(expr);
		expect(compiled.ok && compiled.expr.phase).toBe("request");
		const subject = (path: string, method = "POST", ip = "198.51.100.3"): RuleSubject => ({ app: "orders", request: { method, path, route: path, ip, headers: {}, query: {}, body: {} }, inputs: [], sink: null, attack: null });
		const run = (s: RuleSubject) => (compiled.ok ? evaluateRuleExpr(compiled.expr, s).matched : false);
		expect(run(subject("/admin"))).toBe(true);
		expect(run(subject("/admin/users"))).toBe(true);
		expect(run(subject("/administrator"))).toBe(false);
		expect(run(subject("/admin", "GET"))).toBe(false);
		expect(run(subject("/admin", "POST", "192.0.2.1"))).toBe(false);
	});

	it("says what RASP cannot do: countries, challenges, our people; and when the layer is off", () => {
		const rs = set(
			rule({ id: "geo", threat: { kind: "any_attack" }, source: { kind: "geo", countries: ["RU"] }, action: { type: "block" } }),
			rule({ id: "chal", threat: { kind: "attack", category: "ssrf" }, action: { type: "challenge" } }),
			rule({ id: "sqli", threat: { kind: "attack", category: "sql_injection" }, action: { type: "block" } })
		);
		const off = compileRaspForApp(rs, app("orders", { killSwitch: true }));
		expect(off.results.geo.notes.map((n) => n.code)).toContain("rasp_no_geo");
		expect(off.results.chal.notes.map((n) => n.code)).toContain("rasp_no_challenge");
		expect(off.results.sqli.status).toBe("not_enforced");
		expect(off.results.sqli.notes.map((n) => n.code)).toContain("rasp_off");
	});

	it("a conditional rule turns on a check that is off, so its findings exist", () => {
		// Turning the check on is a setting change the save asks for; the compiler never does it.
		const c = compileRaspForApp(set(blockAnyAttackFromRange), app("orders", { attacks: { ssrf: "off" } }));
		expect(c.rasp.attacks.ssrf).toBeUndefined();
		expect(c.rasp.settingChanges).toEqual(expect.arrayContaining([{ attack: "ssrf", from: "off", to: "monitor", ruleIds: ["bad-range"] }]));
		expect(c.results["bad-range"].notes.map((n) => n.code)).toContain("rasp_check_off");
	});

	it("XSS never blocks in RASP: a block reports, and says so", () => {
		const c = compileRaspForApp(set(rule({ id: "xss", threat: { kind: "attack", category: "xss" }, action: { type: "block" } })), app("orders"));
		expect(c.rasp.attacks.xss).toBe("monitor");
		expect(c.results.xss.status).toBe("report_only");
		expect(c.results.xss.notes.map((n) => n.code)).toContain("rasp_never_blocks");
	});

	it("every compiled expression compiles under the SDKs' grammar", () => {
		const rs = set(scannerException, blockAnyAttackFromRange, blockSqliEverywhere, rule({ id: "req", threat: { kind: "any_request" }, source: { kind: "cidr", cidrs: ["2001:db8::/32"] }, target: { paths: ["/a", "/b"] }, action: { type: "monitor" } }));
		for (const name of ["base316-api", "orders"]) {
			for (const r of compileRaspForApp(rs, app(name, { attacks: { command_injection: "block" } })).rasp.customRules) expect(compileRuleExpr(r.expression).ok).toBe(true);
		}
	});

	it("applyRasp puts the engine's rules first and keeps the SDK limits", () => {
		const own: RaspCustomRule[] = Array.from({ length: 64 }, (_, i) => ({ id: `own-${i}`, name: "x", expression: 'request.path == "/x"', action: "monitor", enabled: true, apps: [] }));
		const c = compileRaspForApp(set(blockAnyAttackFromRange), app("orders"));
		const base: RaspSettingsLike = { attacks: { xss: "monitor" } };
		const merged = applyRasp(base, own, c.rasp);
		expect(merged.customRules[0].id).toBe("s360-bad-range");
		expect(merged.customRules).toHaveLength(64);
		// The app's settings are never raised when served: the save asked for that.
		expect(merged.settings.attacks.custom_rule).toBeUndefined();
	});
});

describe("security rules compiler: evaluated order", () => {
	it("lists Edge rules by Edge's phases, then priority; RASP by priority", () => {
		const rs = set(
			rule({ id: "geo", threat: { kind: "any_request" }, source: { kind: "geo", countries: ["KP"] }, action: { type: "block" } }),
			rule({ id: "deny", threat: { kind: "any_request" }, source: { kind: "cidr", cidrs: ["198.51.100.0/24"] }, action: { type: "block" } }),
			disableCrsOnLegacy,
			blockAnyAttackFromRange
		);
		const all = compileAll(rs, edgeCtx(), [app("orders")]);
		const order = evaluatedOrder(rs, all.rules);
		expect(order.filter((o) => o.layer === "edge").map((o) => o.ruleId)).toEqual(["deny", "geo", "legacy-942100"]);
		expect(order.filter((o) => o.layer === "rasp").map((o) => o.ruleId)).toEqual(["deny", "bad-range"]);
	});
});
