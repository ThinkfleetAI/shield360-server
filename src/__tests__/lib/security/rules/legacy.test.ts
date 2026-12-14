/**
 * SHIELD: security rules engine — importing the old custom rules changes
 * nothing they did. For a set of fixture RASP custom rules and WAF settings
 * lists, every app's signed RASP config (its version: what the SDK is sent)
 * and the WAF settings Edge is sent are the same before the import (old
 * stores merged after the compiled rules) and after it (the rule set alone).
 */

// The signed config's body and version only; not its signing key.
jest.mock("@/lib/platform/ai-code/attestation", () => {
	const sorted = (v: unknown): unknown =>
		Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])])) : v;
	return { canonicalJson: (v: unknown) => JSON.stringify(sorted(v)) };
});

import { emptyEdgeWaf, type EdgeWafSettings } from "@/lib/platform/edge/waf-settings";
import { raspConfigBody, raspConfigVersion } from "@/lib/security/rasp/config";
import type { RaspCustomRule } from "@/lib/security/rasp/custom-rules";
import { defaultRaspSettings, type RaspSettings } from "@/lib/security/rasp/types";
import { applyEdge, applyRasp, compileEdge, compileRaspForApp } from "@/lib/security/rules/compile";
import { refusedAtEdge } from "@/lib/security/rules/guardrails";
import { changesEngineLists, expressionRulesAsCustom, hasEdgeRules, importedRules, wafWithoutRules } from "@/lib/security/rules/legacy";
import { emptyGroups, parseRuleSet, type SecurityRuleSet } from "@/lib/security/rules/model";
import { settingChangesFor } from "@/lib/security/rules/overrides";

const LEGACY: RaspCustomRule[] = [
	{ id: "admin-block", name: "Block admin from outside", expression: 'request.path.startsWith("/admin") && !request.ip.inCidr("10.0.0.0/8")', action: "block", enabled: true, apps: ["base316-app"] },
	{ id: "curl-alert", name: "Alert on curl", expression: 'request.headers["user-agent"].startsWith("curl/")', action: "alert", enabled: true, apps: [] },
	{ id: "sqli-admin", name: "SQLi on admin", expression: 'attack.type == "sql_injection" && request.path.startsWith("/admin")', action: "block", enabled: true, apps: ["base316-api", "orders"] },
	{ id: "old-monitor", name: "Old monitor", expression: 'request.method == "TRACE"', action: "monitor", enabled: false, apps: [] },
	{ id: "a-very-long-custom-rule-id-of-forty-eight-chars", name: "Long id", expression: 'request.path == "/x"', action: "monitor", enabled: true, apps: [] },
];

const WAF: EdgeWafSettings = {
	...emptyEdgeWaf(),
	access: { allow: ["198.51.100.0/24"], deny: ["203.0.113.5", "10.9.9.9"] },
	geo: {
		source: "dbip",
		maxmindAccountId: null,
		rules: [
			{ action: "block", countries: ["KP"], asns: [], except: false, routes: [] },
			{ action: "block", countries: ["IR"], asns: [], except: false, routes: ["web"] },
			{ action: "challenge", countries: [], asns: [64500], except: false, routes: [] },
			{ action: "block", countries: ["US", "CA"], asns: [], except: true, routes: ["admin"] },
		],
	},
	exclusions: [{ route: "*", rules: [942100, 942110], pathPrefix: "/forum", note: "forum posts" }],
	bots: { verify: null, fakeAction: null, challengePaths: { "*": ["/login"], web: ["/signup"] } },
};

/** What the engine held before the import: a rule people wrote. */
const ENGINE: SecurityRuleSet = (() => {
	const parsed = parseRuleSet({ rules: [{ id: "bad-range", name: "Bad range", threat: { kind: "any_attack" }, source: { kind: "cidr", cidrs: ["203.0.113.0/24"] }, action: { type: "block" } }], groups: emptyGroups() });
	if (!parsed.ok) throw new Error("fixture");
	return parsed.set;
})();

function imported(): SecurityRuleSet {
	const rules = importedRules({ rasp: LEGACY, waf: WAF }, new Set(ENGINE.rules.map((r) => r.id)));
	const parsed = parseRuleSet({ ...ENGINE, rules: [...ENGINE.rules, ...rules] });
	if (!parsed.ok) throw new Error(`imported set invalid: ${parsed.problem} at ${parsed.index}`);
	return parsed.set;
}

const ctx = (s: RaspSettings) => ({ app: s.app, mode: s.mode, attacks: s.attacks, enabled: s.enabled, killSwitch: s.killSwitch, active: true });

/** The app's signed config version, as /api/rasp/config builds it. */
function version(set: SecurityRuleSet, own: RaspCustomRule[], settings: RaspSettings): string {
	const merged = applyRasp(settings, own, compileRaspForApp(set, ctx(settings)).rasp);
	return raspConfigVersion(settings.app, raspConfigBody(merged.settings, { managed: true, storesContent: false }, merged.customRules));
}

const APPS: RaspSettings[] = [
	{ ...defaultRaspSettings("base316-app") },
	{ ...defaultRaspSettings("base316-api"), attacks: { custom_rule: "block" } },
	{ ...defaultRaspSettings("orders"), mode: "block" },
	{ ...defaultRaspSettings("billing"), attacks: { custom_rule: "off", sql_injection: "block" } },
];

describe("importing the old custom rules", () => {
	it("keeps every app's signed RASP config exactly as it was", () => {
		const after = imported();
		for (const settings of APPS) {
			expect({ app: settings.app, v: version(after, [], settings) }).toEqual({ app: settings.app, v: version(ENGINE, LEGACY, settings) });
		}
	});

	it("keeps what Edge is sent: lists, country rule order, exclusions and browser check paths, a private deny entry included", () => {
		const ectx = (waf: EdgeWafSettings) => ({ settings: waf, appRoutes: { "base316-app": ["web"] }, ourPeople: [] });
		const before = applyEdge(WAF, compileEdge(ENGINE, ectx(WAF)).edge, refusedAtEdge);
		const without = wafWithoutRules(WAF);
		const after = applyEdge(without, compileEdge(imported(), ectx(without)).edge, refusedAtEdge);
		const sorted = (xs: string[]) => [...xs].sort();
		expect(sorted(after.access.deny)).toEqual(sorted(before.access.deny));
		expect(after.access.deny).toContain("10.9.9.9");
		expect(sorted(after.access.allow)).toEqual(sorted(before.access.allow));
		expect(after.geo.rules).toEqual(before.geo.rules);
		expect(after.exclusions).toEqual(expect.arrayContaining(before.exclusions));
		expect(after.exclusions).toHaveLength(before.exclusions.length);
		expect(after.bots.challengePaths).toEqual(before.bots.challengePaths);
		expect(after.geo.source).toBe("dbip");
	});

	it("keeps ids, order and on/off; splits mixed country rules into runs of one action; leaves the WAF settings without lists", () => {
		const set = imported();
		const rasp = expressionRulesAsCustom(set.rules);
		expect(rasp).toEqual(LEGACY);
		expect(set.rules.map((r) => r.id)).toEqual([
			"bad-range",
			"admin-block",
			"curl-alert",
			"sqli-admin",
			"old-monitor",
			"a-very-long-custom-rule-id-o",
			"edge-deny-list",
			"edge-allow-list",
			"edge-country-rules",
			"edge-country-rules-2",
			"edge-country-rules-3",
			"edge-exclusions",
			"edge-browser-check",
		]);
		const without = wafWithoutRules(WAF);
		expect(hasEdgeRules(without)).toBe(false);
		expect(without.geo.rules).toEqual([]);
		expect(changesEngineLists(without, without)).toBe(false);
		expect(changesEngineLists(without, { ...without, access: { allow: [], deny: ["203.0.113.9"] } })).toBe(true);
	});

	it("an imported block expression keeps following the app's custom-rule mode: it asks for no change by itself", () => {
		const set = imported();
		const app = APPS[0];
		const c = compileRaspForApp(set, ctx(app));
		expect(c.rasp.settingChanges.filter((x) => x.ruleIds.includes("admin-block"))).toEqual([]);
		expect(c.results["admin-block"].status).toBe("report_only");
		expect(c.results["admin-block"].notes.map((n) => n.code)).toContain("rasp_custom_mode_monitor");
		// The engine rule that needs block asks, and lists the imported block among the rules that would start blocking.
		const changes = settingChangesFor(set, [ctx(app)]);
		expect(changes).toEqual([expect.objectContaining({ app: "base316-app", attack: "custom_rule", from: "monitor", to: "block", ruleIds: ["bad-range"] })]);
		expect(changes[0].startsBlocking.map((r) => r.id).sort()).toEqual(["admin-block", "bad-range"]);
	});
});
