/**
 * @jest-environment node
 *
 * SHIELD: collector protection — collector rules are checked with the
 * collector's own grammar for their context, all or nothing; decoy paths stay
 * below the home folder; decoy values are derived per device exactly as the
 * collector verifies them (the vector is shared with
 * cli/internal/coding/guard canary tests).
 */
import getMessage from "@/constants/messages";
import {
	canaryInputMessage,
	canaryLocations,
	collectorRuleIdFor,
	collectorRulesInputMessage,
	deviceCollectorRules,
	parseCanaryInput,
	parseCollectorRulesInput,
	storedCanary,
	storedCollectorRules,
	validEnvPath,
	type CollectorRule,
} from "@/lib/platform/collector/protection";
import { canaryDeviceTag, canaryToken, canaryWire } from "@/lib/platform/collector/canary-tokens";

const m = getMessage();
const RULE: CollectorRule = { id: "no-prod-deletes", name: "No prod deletes", context: "agent_tool", expression: 'tool.command.contains("kubectl delete") && tool.command.contains("prod")', action: "block", enabled: true };
const PROXY: CollectorRule = { id: "big-prompts", name: "Big prompts", context: "ai_proxy", expression: 'ai.tokens.matches("^[0-9]{6,}$")', action: "alert", enabled: true };

describe("collector rules", () => {
	it("accepts rules for each context", () => {
		const r = parseCollectorRulesInput([RULE, PROXY]);
		expect(r).toEqual({ ok: true, rules: [RULE, PROXY] });
	});

	it.each([
		["not a list", { a: 1 }, m.COLLECTOR_RULES_NOT_LIST],
		["bad id", [{ ...RULE, id: "Bad Id" }], m.COLLECTOR_RULE_INVALID(1, m.COLLECTOR_RULE_PROBLEMS.id)],
		["bad context", [{ ...RULE, context: "app" }], m.COLLECTOR_RULE_INVALID(1, m.COLLECTOR_RULE_PROBLEMS.context)],
		["bad action", [RULE, { ...PROXY, action: "monitor" }], m.COLLECTOR_RULE_INVALID(2, m.COLLECTOR_RULE_PROBLEMS.action)],
		["duplicate", [RULE, RULE], m.COLLECTOR_RULE_INVALID(2, m.COLLECTOR_RULE_PROBLEMS.duplicate)],
		["control character in the name", [{ ...RULE, name: "a\u0000b" }], m.COLLECTOR_RULE_INVALID(1, m.COLLECTOR_RULE_PROBLEMS.name)],
		["a field of the other context", [{ ...RULE, expression: 'ai.model == "gpt-4o"' }], m.COLLECTOR_RULE_INVALID(1, m.RASP_RULE_EXPR_ERROR(m.RASP_RULE_EXPR_ERRORS.unknown_field, 0))],
		["an app field", [{ ...PROXY, expression: 'request.path == "/"' }], m.COLLECTOR_RULE_INVALID(1, m.RASP_RULE_EXPR_ERROR(m.RASP_RULE_EXPR_ERRORS.unknown_field, 0))],
		["an unsafe regex", [{ ...PROXY, expression: 'ai.model.matches("(a*)*")' }], m.COLLECTOR_RULE_INVALID(1, m.RASP_RULE_EXPR_ERROR(m.RASP_RULE_EXPR_ERRORS.regex, 9))],
		["too many", Array.from({ length: 65 }, (_, i) => ({ ...RULE, id: `r${i}` })), m.COLLECTOR_RULES_TOO_MANY(64)],
	])("refuses %s, naming the rule", (_name, raw, message) => {
		const r = parseCollectorRulesInput(raw);
		expect(r.ok).toBe(false);
		if (!r.ok) expect(collectorRulesInputMessage(r)).toBe(message);
	});

	it("reads stored rules back, dropping only the invalid ones", () => {
		expect(storedCollectorRules([RULE, { ...PROXY, expression: "nope(" }, PROXY, RULE])).toEqual([RULE, PROXY]);
		expect(storedCollectorRules("x")).toEqual([]);
	});

	it("sends machines the enabled rules only, without the enabled flag", () => {
		expect(deviceCollectorRules([RULE, { ...PROXY, enabled: false }])).toEqual([{ id: RULE.id, name: RULE.name, context: RULE.context, expression: RULE.expression, action: RULE.action }]);
	});

	it("makes unique ids from names", () => {
		expect(collectorRuleIdFor("No prod deletes!", ["no-prod-deletes"])).toBe("no-prod-deletes-2");
	});
});

describe("decoy settings", () => {
	it.each(["projects/legacy/.env", ".env", "a/b.env", "work/app/.env.env"])("accepts %s", (p) => expect(validEnvPath(p)).toBe(true));
	it.each(["/etc/.env", "../.env", "a/../../.env", "./.env", "a//.env", "a/.envrc", "~/.env", "a\\.env", "x".repeat(201) + ".env", ""])("refuses %s", (p) => expect(validEnvPath(p)).toBe(false));

	it("keeps presets in order and de-duplicates paths", () => {
		expect(parseCanaryInput({ enabled: true, presets: ["git_credentials", "aws_credentials"], envPaths: ["a/.env", "a/.env"] })).toEqual({
			ok: true,
			canary: { enabled: true, presets: ["aws_credentials", "git_credentials"], envPaths: ["a/.env"] },
		});
	});

	it.each([
		["not an object", null, m.CANARY_INVALID],
		["no switch", { presets: [] }, m.CANARY_INVALID],
		["unknown preset", { enabled: true, presets: ["ssh_key"] }, m.CANARY_INVALID],
		["too many paths", { enabled: true, envPaths: ["a.env", "b.env", "c.env", "d.env", "e.env", "f.env"] }, m.CANARY_TOO_MANY_PATHS(5)],
		["a path that leaves home", { enabled: true, envPaths: ["../../etc/.env"] }, m.CANARY_INVALID_PATH("../../etc/.env")],
	])("refuses %s", (_name, raw, message) => {
		const r = parseCanaryInput(raw);
		expect(r.ok).toBe(false);
		if (!r.ok) expect(canaryInputMessage(r)).toBe(message);
	});

	it("reads unreadable stored settings as off", () => {
		expect(storedCanary(true, { presets: ["nope"] })).toMatchObject({ enabled: false });
		expect(storedCanary(true, { presets: ["home_env"], envPaths: ["x/.env"] })).toEqual({ enabled: true, presets: ["home_env"], envPaths: ["x/.env"] });
	});

	it("names each location below the home folder", () => {
		expect(canaryLocations({ enabled: true, presets: ["aws_credentials", "home_env", "git_credentials"], envPaths: ["p/.env", ".env"] })).toEqual([
			{ kind: "aws_credentials", path: ".aws/credentials" },
			{ kind: "dotenv", path: ".env" },
			{ kind: "git_credentials", path: ".git-credentials" },
			{ kind: "dotenv", path: "p/.env" },
		]);
	});
});

describe("decoy values", () => {
	const KEY = "test-fingerprint-key";
	it("derives the shared vector", () => {
		const tag = canaryDeviceTag(KEY, "col_123");
		expect(tag).toBe("77595f5510d3");
		expect(canaryToken(KEY, "a", tag)).toBe("s360cnrya77595f5510d397a4e43fabb24c4b9780");
		expect(canaryToken(KEY, "e", tag)).toBe("s360cnrye77595f5510d30260f0f31af2d85aa5b1");
		expect(canaryToken(KEY, "g", tag)).toBe("s360cnryg77595f5510d302ca71bc4cba4b52039f");
	});

	it("differs per device and per key", () => {
		expect(canaryDeviceTag(KEY, "col_124")).not.toBe(canaryDeviceTag(KEY, "col_123"));
		expect(canaryDeviceTag("other", "col_123")).not.toBe(canaryDeviceTag(KEY, "col_123"));
	});

	it("sends disabled settings as off, and enabled ones with this device's values", () => {
		expect(canaryWire({ enabled: false, presets: ["home_env"], envPaths: [] }, KEY, "col_123")).toEqual({ enabled: false });
		expect(canaryWire({ enabled: true, presets: ["aws_credentials"], envPaths: [] }, KEY, "col_123")).toEqual({
			enabled: true,
			deviceTag: "77595f5510d3",
			tokens: { aws: "s360cnrya77595f5510d397a4e43fabb24c4b9780", dotenv: "s360cnrye77595f5510d30260f0f31af2d85aa5b1", git: "s360cnryg77595f5510d302ca71bc4cba4b52039f" },
			locations: [{ kind: "aws_credentials", path: ".aws/credentials" }],
		});
	});
});
