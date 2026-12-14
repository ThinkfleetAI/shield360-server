/**
 * @jest-environment node
 */
// SHIELD: runtime protection (RASP) — custom rules on the platform
// (sdk/rasp/README.md "Custom rules"): the expression language is a
// byte-identical copy of the TypeScript SDK's and passes the shared
// conformance corpus, so a rule the platform accepts is one the SDKs run;
// rules are checked all or nothing; only enabled rules for the app are
// signed; a `monitor` rule records without alerting; the editor's sample
// test evaluates as the SDKs would.
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn(async () => undefined) }));

import { generateKeyPairSync } from "crypto";
import { readFileSync } from "fs";
import { join } from "path";
import getMessage from "@/constants/messages";
import { parseJws, signatureValid } from "@/lib/platform/agent-authorization/signing";
import { buildRaspClaims, DEFAULT_RULES, raspConfigBody, signRaspConfig, RASP_CONFIG_TYPE, type RaspConfigClaims } from "@/lib/security/rasp/config";
import {
	alertableRaspRows,
	customRuleIdFor,
	customRulesInputMessage,
	parseCustomRule,
	parseCustomRulesInput,
	sampleSubject,
	signedCustomRules,
	storedCustomRules,
	testCustomRule,
	RASP_CUSTOM_RULE_LIMITS,
	type RaspCustomRule,
} from "@/lib/security/rasp/custom-rules";
import { raspAlertSeverity } from "@/lib/security/rasp/alerts";
import { buildRoutePatch } from "@/lib/security/rasp/route-patches";
import { ruleBelongsTo } from "@/lib/security/rasp/events";
import { compileRuleExpr, evaluateRuleExpr, RULE_EXPR_LIMITS, type RuleSubject } from "@/lib/security/rasp/rule-expr";
import { defaultRaspSettings } from "@/lib/security/rasp/types";

const REPO = join(__dirname, "../../../../../../..");
const m = getMessage();
const rule = (over: Record<string, unknown> = {}) => ({ id: "admin", name: "Admin from outside", expression: 'request.path.startsWith("/admin") && !request.ip.inCidr("10.0.0.0/8")', action: "block", enabled: true, apps: [], ...over });

describe("the expression language", () => {
	it("is a byte-identical copy of the TypeScript SDK's rule-expr.ts", () => {
		const sdk = readFileSync(join(REPO, "sdk/typescript/src/rasp/rule-expr.ts"));
		const platform = readFileSync(join(REPO, "src/client/src/lib/security/rasp/rule-expr.ts"));
		expect(platform.equals(sdk)).toBe(true);
	});

	const corpus = JSON.parse(readFileSync(join(REPO, "sdk/rasp/testdata/custom-rules.json"), "utf8"));
	const subjectOf = (s: string | RuleSubject): RuleSubject => (typeof s === "string" ? corpus.subjects[s] : s);

	it("states the corpus limits", () => {
		expect(corpus.limits).toEqual({ ...RULE_EXPR_LIMITS });
	});

	it("passes every valid case of the shared corpus", () => {
		const failures: string[] = [];
		for (const c of corpus.valid) {
			const r = compileRuleExpr(c.expression);
			if (!r.ok) {
				failures.push(`${c.name}: ${r.error.code}`);
				continue;
			}
			for (const k of c.cases) if (evaluateRuleExpr(r.expr, subjectOf(k.subject)).matched !== k.expect) failures.push(`${c.name} on ${JSON.stringify(k.subject).slice(0, 40)}`);
		}
		expect(failures).toEqual([]);
	});

	it("refuses every invalid case of the shared corpus with its error", () => {
		const failures = corpus.invalid
			.map((c: { name: string; expression: string; error: string }) => ({ c, r: compileRuleExpr(c.expression) }))
			.filter(({ c, r }: { c: { error: string }; r: ReturnType<typeof compileRuleExpr> }) => (r.ok ? "ok" : r.error.code) !== c.error)
			.map(({ c }: { c: { name: string } }) => c.name);
		expect(failures).toEqual([]);
	});
});

describe("parseCustomRule", () => {
	it("accepts a well-formed rule, trimming the name and de-duplicating apps", () => {
		expect(parseCustomRule(rule({ name: "  Admin  ", apps: ["orders-api", "orders-api", "billing"] }))).toEqual({
			ok: true,
			rule: { ...rule(), name: "Admin", apps: ["orders-api", "billing"] },
		});
		expect(parseCustomRule({ ...rule(), enabled: undefined })).toMatchObject({ ok: true, rule: { enabled: true } });
	});

	it.each([
		["not an object", "x", "invalid"],
		["upper-case id", rule({ id: "Admin" }), "id"],
		["id too long", rule({ id: "a".repeat(49) }), "id"],
		["empty name", rule({ name: " " }), "name"],
		["control character in the name", rule({ name: "a\u0000b" }), "name"],
		["long name", rule({ name: "n".repeat(121) }), "name"],
		["unknown action", rule({ action: "allow" }), "action"],
		["enabled as text", rule({ enabled: "true" }), "enabled"],
		["apps not a list", rule({ apps: "orders-api" }), "apps"],
		["bad app name", rule({ apps: ["bad'app"] }), "apps"],
		["too many apps", rule({ apps: Array.from({ length: 33 }, (_, i) => `app${i}`) }), "apps"],
		["expression missing", rule({ expression: undefined }), "expression"],
		["expression syntax", rule({ expression: 'request.path = "/x"' }), "expression"],
		["unsafe regex", rule({ expression: 'request.path.matches("(a+)+")' }), "expression"],
	])("refuses %s", (_name, raw, reason) => {
		expect(parseCustomRule(raw)).toMatchObject({ ok: false, reason });
	});
});

describe("parseCustomRulesInput", () => {
	it("is all or nothing and names the first problem", () => {
		const bad = parseCustomRulesInput([rule(), rule({ id: "two", expression: "request.method == " })]);
		expect(bad).toMatchObject({ ok: false, index: 1, reason: "expression", exprError: { code: "syntax" } });
		if (!bad.ok) expect(customRulesInputMessage(bad)).toBe(m.RASP_RULE_INVALID(2, m.RASP_RULE_EXPR_ERROR(m.RASP_RULE_EXPR_ERRORS.syntax, 18)));
		const dup = parseCustomRulesInput([rule(), rule()]);
		expect(dup).toMatchObject({ ok: false, index: 1, reason: "duplicate" });
		if (!dup.ok) expect(customRulesInputMessage(dup)).toBe(m.RASP_RULE_INVALID(2, m.RASP_RULE_PROBLEMS.duplicate));
	});

	it("refuses anything but a list, and more than 64 rules", () => {
		const notList = parseCustomRulesInput({});
		expect(notList).toMatchObject({ ok: false, reason: "not_list" });
		if (!notList.ok) expect(customRulesInputMessage(notList)).toBe(m.RASP_RULES_NOT_LIST);
		const many = parseCustomRulesInput(Array.from({ length: 65 }, (_, i) => rule({ id: `r${i}` })));
		expect(many).toMatchObject({ ok: false, reason: "too_many" });
		if (!many.ok) expect(customRulesInputMessage(many)).toBe(m.RASP_RULES_TOO_MANY(64));
		expect(parseCustomRulesInput(Array.from({ length: 64 }, (_, i) => rule({ id: `r${i}` })))).toMatchObject({ ok: true });
		expect(parseCustomRulesInput([])).toEqual({ ok: true, rules: [] });
	});
});

describe("stored and signed rules", () => {
	const rules: RaspCustomRule[] = [
		{ ...rule(), apps: [] } as RaspCustomRule,
		{ ...rule({ id: "billing-only", apps: ["billing"] }) } as RaspCustomRule,
		{ ...rule({ id: "off", enabled: false }) } as RaspCustomRule,
		{ ...rule({ id: "orders", action: "alert", apps: ["orders-api"] }) } as RaspCustomRule,
	];

	it("drops stored rows a later change made invalid, never the rest", () => {
		const rows = [
			{ ruleId: "ok", name: "OK", expression: "true", action: "monitor", enabled: true, apps: null },
			{ ruleId: "ok", name: "Dup", expression: "true", action: "monitor", enabled: true, apps: [] },
			{ ruleId: "bad", name: "Bad", expression: "nope", action: "monitor", enabled: true, apps: [] },
		];
		expect(storedCustomRules(rows).map((r) => r.id)).toEqual(["ok"]);
	});

	it("signs only enabled rules that apply to the app, in order", () => {
		expect(signedCustomRules(rules, "orders-api").map((r) => r.id)).toEqual(["admin", "orders"]);
		expect(signedCustomRules(rules, "billing").map((r) => r.id)).toEqual(["admin", "billing-only"]);
		expect(signedCustomRules(rules, "orders-api")[1]).toEqual({ id: "orders", name: "Admin from outside", expression: rule().expression, action: "alert", enabled: true });
	});

	it("puts them in the config body when the module is held, and the round trip through the JWS keeps them", () => {
		const body = raspConfigBody(defaultRaspSettings("orders-api"), { managed: true, storesContent: false }, rules);
		expect(body.customRules?.map((r) => r.id)).toEqual(["admin", "orders"]);
		expect(raspConfigBody(defaultRaspSettings("orders-api"), { managed: false, storesContent: false }, rules).customRules).toBeNull();
		const { publicKey, privateKey } = generateKeyPairSync("ed25519");
		const token = signRaspConfig(buildRaspClaims("orders-api", body), { keyId: "k1", privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString() });
		const parsed = parseJws<RaspConfigClaims>(token, RASP_CONFIG_TYPE);
		expect(parsed.ok && signatureValid(parsed.jws, publicKey.export({ type: "spki", format: "pem" }).toString())).toBe(true);
		if (!parsed.ok) return;
		expect(parsed.jws.claims.customRules).toEqual(body.customRules);
		for (const r of parsed.jws.claims.customRules || []) expect(compileRuleExpr(r.expression).ok).toBe(true);
	});

	it("send each app only the rules for it, without the other apps' names", () => {
		const scoped = [{ ...rule({ apps: ["orders-api", "billing", "search"] }) } as RaspCustomRule];
		expect(signedCustomRules(scoped, "orders-api")).toEqual([{ id: "admin", name: "Admin from outside", expression: rule().expression, action: "block", enabled: true }]);
	});

	it("keep the signed config within what an SDK accepts, even at every limit", () => {
		// The largest set a save accepts: 64 rules, long names, 32 long app names each, expressions near the byte limit full of escaped quotes.
		const longApp = (i: number) => `a${String(i).padStart(3, "0")}${"x".repeat(124)}`;
		const apps = Array.from({ length: 32 }, (_, i) => longApp(i));
		const quoted = `request.path == "${'\\"'.repeat(400)}"`;
		const many = Array.from({ length: 64 }, (_, i) => rule({ id: `r${i}`, name: "n".repeat(120), apps: [...apps], expression: quoted }));
		const input = parseCustomRulesInput(many);
		if (input.ok) {
			const body = raspConfigBody(defaultRaspSettings(apps[0]), { managed: true, storesContent: false }, input.rules);
			const { privateKey } = generateKeyPairSync("ed25519");
			const token = signRaspConfig(buildRaspClaims(apps[0], body), { keyId: "k1", privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString() });
			// The TypeScript SDK refuses a token longer than 256 KiB (config-client.ts MAX_TOKEN).
			expect(token.length).toBeLessThan(256 * 1024);
		} else {
			expect(input).toMatchObject({ ok: false, reason: "too_large" });
			expect(customRulesInputMessage(input)).toBe(m.RASP_RULES_TOO_LARGE(RASP_CUSTOM_RULE_LIMITS.totalBytes));
		}
		// The largest set that fits the budget, with JSON-escape-heavy expressions, still signs small enough.
		const heavy = (i: number) => rule({ id: `h${i}`, name: "n".repeat(120), expression: `request.path == "${'\\\\'.repeat(200)}"` });
		const fitting: ReturnType<typeof rule>[] = [];
		while (fitting.length < 64 && parseCustomRulesInput([...fitting, heavy(fitting.length)]).ok) fitting.push(heavy(fitting.length));
		expect(fitting.length).toBeGreaterThan(10);
		const accepted = parseCustomRulesInput(fitting);
		if (!accepted.ok) throw new Error("expected the fitting set to be accepted");
		const body = raspConfigBody(defaultRaspSettings("orders-api"), { managed: true, storesContent: false }, accepted.rules);
		const { privateKey } = generateKeyPairSync("ed25519");
		const token = signRaspConfig(buildRaspClaims("orders-api", body), { keyId: "k1", privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString() });
		expect(token.length).toBeLessThan(256 * 1024);
	});

	it("refuse a save whose rules together exceed the size budget", () => {
		const big = Array.from({ length: 64 }, (_, i) => rule({ id: `r${i}`, expression: `request.path == "${"a".repeat(1000)}"` }));
		expect(parseCustomRulesInput(big)).toMatchObject({ ok: false, reason: "too_large" });
	});

	it("carry the decision queue's route patches and the custom rules side by side", () => {
		const patch = buildRoutePatch({ app: "orders-api", route: "/api/orders/:id", methods: ["GET"], markers: [], title: "Patch the orders route" });
		const settings = { ...defaultRaspSettings("orders-api"), patches: [patch] };
		const body = raspConfigBody(settings, { managed: true, storesContent: false }, rules);
		expect(body.rules).toEqual([...DEFAULT_RULES.rules, patch]);
		expect(body.customRules?.map((r) => r.id)).toEqual(["admin", "orders"]);
		const claims = buildRaspClaims("orders-api", body);
		expect(claims.rules).toContainEqual(patch);
		expect(claims.customRules).toHaveLength(2);
		// Neither is sent without the module.
		const unmanaged = raspConfigBody(settings, { managed: false, storesContent: false }, rules);
		expect([unmanaged.rules, unmanaged.customRules]).toEqual([null, null]);
	});

	it("change the config version when a rule changes", () => {
		const a = buildRaspClaims("orders-api", raspConfigBody(defaultRaspSettings("orders-api"), { managed: true, storesContent: false }, rules));
		const b = buildRaspClaims("orders-api", raspConfigBody(defaultRaspSettings("orders-api"), { managed: true, storesContent: false }, [{ ...rules[0], expression: "true" }]));
		expect(a.version).not.toBe(b.version);
	});
});

describe("alerts", () => {
	const rules = [rule({ id: "quiet", action: "monitor" }), rule({ id: "loud", action: "alert" })] as RaspCustomRule[];
	it("a monitor rule records without alerting; alert rules and blocks alert; built-in attacks always alert", () => {
		const rows = [
			{ attack: "custom_rule", rule: "custom.quiet", decision: "monitored" },
			{ attack: "custom_rule", rule: "custom.loud", decision: "monitored" },
			{ attack: "custom_rule", rule: "custom.quiet", decision: "blocked" },
			{ attack: "custom_rule", rule: "custom.deleted", decision: "monitored" },
			{ attack: "sql_injection", rule: "sqli.userinput", decision: "monitored" },
		];
		expect(alertableRaspRows(rows, rules).map((r) => `${r.rule}/${r.decision}`)).toEqual(["custom.loud/monitored", "custom.quiet/blocked", "sqli.userinput/monitored"]);
	});

	it("an alert rule's alert is a warning, like a block", () => {
		expect(raspAlertSeverity({ attack: "custom_rule", rule: "custom.loud", decision: "monitored" })).toBe("warning");
		expect(raspAlertSeverity({ attack: "custom_rule", rule: "custom.loud", decision: "blocked" })).toBe("warning");
		expect(raspAlertSeverity({ attack: "sql_injection", rule: "sqli.userinput", decision: "monitored" })).toBe("critical");
	});

	it("event rules custom.<id> are accepted at ingest", () => {
		expect(ruleBelongsTo("custom.admin-from_outside", "custom_rule")).toBe(true);
		expect(ruleBelongsTo("custom.admin", "virtual_patch")).toBe(false);
	});
});

describe("the editor's helpers", () => {
	it("tests an expression against a sample as the SDKs would", () => {
		const sample = { request: { method: "get", path: "/admin/x", ip: "203.0.113.7", headers: { "User-Agent": "curl/8" } }, inputs: [{ key: "query.id", value: "1 OR 1=1" }] };
		expect(testCustomRule(rule().expression, sample, "orders-api")).toEqual({ ok: true, matched: true, phase: "request" });
		expect(testCustomRule('request.headers["user-agent"].startsWith("curl/") && request.method == "GET"', sample, "a")).toMatchObject({ matched: true });
		expect(testCustomRule('input.value.contains(" OR ")', sample, "a")).toEqual({ ok: true, matched: true, phase: "request", inputKey: "query.id" });
		expect(testCustomRule('attack.type == "sql_injection"', { ...sample, attack: { type: "sql_injection" } }, "a")).toEqual({ ok: true, matched: true, phase: "finding" });
		expect(testCustomRule("request.path ==", sample, "a")).toMatchObject({ ok: false, reason: "expression" });
		expect(testCustomRule("true", [], "a")).toEqual({ ok: false, reason: "sample" });
		expect(sampleSubject({}, "orders-api")).toMatchObject({ app: "orders-api", request: null, inputs: [] });
	});

	it("makes a unique id from a name", () => {
		expect(customRuleIdFor("Block admin from outside!", [])).toBe("block-admin-from-outside");
		expect(customRuleIdFor("New rule", ["new-rule", "new-rule-2"])).toBe("new-rule-3");
		expect(customRuleIdFor("***", [])).toBe("rule");
	});
});
