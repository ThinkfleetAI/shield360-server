/**
 * @jest-environment node
 *
 * SHIELD: Defend — the compiler's sdk_defend layer, the row status it feeds,
 * the signed policy's body, and the report, decide and settings parsers.
 */
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
import { compileAll, compileDefend, defendRulesFor, type LayerResult, type RuleCompilation } from "@/lib/security/rules/compile";
import { emptyEdgeWaf } from "@/lib/platform/edge/waf-settings";
import { emptyGroups, parseRule, type SecurityRule } from "@/lib/security/rules/model";
import { ruleStatus } from "@/lib/security/rules/status";
import { buildDefendClaims, defendPolicyBody, listsOf } from "@/lib/security/defend/policy";
import { DEFEND_DEFAULTS, parseDecide, parseReport, parseSettingsInput } from "@/lib/security/defend/settings";
import { isAddressOrCidr } from "@/lib/platform/edge/waf-settings";
import { appNameOf } from "@/lib/security/app-identity";

const rule = (raw: Record<string, unknown>, id = "r1"): SecurityRule => {
	const p = parseRule({ id, name: "r", ...raw });
	if (!p.ok) throw new Error(p.problem);
	return p.rule;
};
const set = (...rules: SecurityRule[]) => ({ rules, groups: emptyGroups() });
const ctx = (installedApps: string[] = ["shop"]) => ({ ourPeople: [] as string[], installedApps });

describe("compileDefend", () => {
	it("compiles address, path and method rules in order, with the apps they cover", () => {
		const s = set(
			rule({ threat: { kind: "any_request" }, source: { kind: "cidr", cidrs: ["203.0.113.0/24"] }, target: { paths: ["/admin"], methods: ["POST"] }, action: { type: "block" } }, "a"),
			rule({ threat: { kind: "any_request" }, target: { apps: ["blog"], paths: ["/health"] }, action: { type: "allow" } }, "b")
		);
		const { rules, results } = compileDefend(s, ctx());
		expect(rules).toEqual([
			{ id: "a", action: "block", apps: [], cidrs: ["203.0.113.0/24"], paths: ["/admin"], methods: ["POST"] },
			{ id: "b", action: "allow", apps: ["blog"], paths: ["/health"] },
		]);
		expect(results.a.status).toBe("enforced");
		expect(results.b.notes.map((n) => n.code)).toContain("defend_not_installed");
		expect(defendRulesFor(rules, "shop").map((r) => r.id)).toEqual(["a"]);
		expect(defendRulesFor(rules, "blog")[1]).toEqual({ id: "b", action: "allow", paths: ["/health"] });
	});

	it("keeps rate limits with their paths and says they count per instance", () => {
		const { rules, results } = compileDefend(set(rule({ threat: { kind: "rate", requestsPerSecond: 5, burst: 10 }, target: { paths: ["/login"] }, action: { type: "block" } })), ctx());
		expect(rules[0]).toMatchObject({ rate: { rps: 5, burst: 10 }, paths: ["/login"] });
		expect(results.r1.notes.map((n) => n.code)).toContain("defend_rate_per_instance");
	});

	it("checks prompt injection on content only, and leaves the attacks RASP checks to RASP without marking them not enforced", () => {
		const { rules, results } = compileDefend(
			set(rule({ threat: { kind: "attack", category: "prompt_injection" }, action: { type: "block" } }, "pi"), rule({ threat: { kind: "attack", category: "sql_injection" }, action: { type: "block" } }, "sq")),
			ctx()
		);
		expect(rules).toEqual([{ id: "pi", action: "block", apps: [], attacks: ["prompt_injection"] }]);
		expect(results.sq.status).toBe("not_applicable");
		expect(results.sq.notes.map((n) => n.code)).toEqual(["defend_rasp_covers"]);
	});

	it("never sends an 'our people' rule without addresses (an empty list would mean anyone)", () => {
		const r = rule({ threat: { kind: "any_request" }, source: { kind: "our_people" }, action: { type: "allow" } });
		expect(compileDefend(set(r), ctx()).rules).toEqual([]);
		expect(compileDefend(set(r), { ourPeople: ["198.51.100.4"], installedApps: ["shop"] }).rules[0].cidrs).toEqual(["198.51.100.4"]);
	});

	it("leaves pinned, raw, sign-in and off rules to their layers", () => {
		const pinned = rule({ threat: { kind: "any_request" }, source: { kind: "cidr", cidrs: ["203.0.113.1"] }, action: { type: "block" }, enforcedAt: "edge" }, "p");
		const off = rule({ threat: { kind: "any_request" }, action: { type: "block" }, enabled: false }, "o");
		expect(compileDefend(set(pinned, off), ctx()).rules).toEqual([]);
	});
});

describe("row status with Defend", () => {
	const lr = (layer: LayerResult["layer"], status: LayerResult["status"], notes: string[] = []): LayerResult => ({ layer, status, notes: notes.map((code) => ({ code }) as LayerResult["notes"][number]), outputs: [] });
	const comp = (edge: LayerResult, defend: LayerResult): RuleCompilation => ({ id: "r1", edge, rasp: [], sdkGuard: lr("sdk_guard", "not_applicable"), network: lr("network", "not_applicable"), defend });
	const r = rule({ threat: { kind: "rate", requestsPerSecond: 5, burst: 0 }, target: { paths: ["/login"] }, action: { type: "block" } });
	const here = { edgeInstances: 1, raspKnown: true };

	it("counts Defend where an app runs it", () => {
		expect(ruleStatus(r, comp(lr("edge", "not_enforced", ["edge_no_path"]), lr("sdk_defend", "enforced")), null, here)?.status).toBe("partial");
		expect(ruleStatus(r, comp(lr("edge", "not_applicable"), lr("sdk_defend", "enforced")), null, here)).toEqual({ status: "enforced", needs: [] });
	});

	it("says Defend is needed when it is the only layer for the rule and no app runs it", () => {
		expect(ruleStatus(r, comp(lr("edge", "not_applicable"), lr("sdk_defend", "enforced", ["defend_not_installed"])), null, here)).toEqual({ status: "not_installed", needs: ["sdk_defend"] });
	});

	it("does not turn an Edge-enforced rule partial because Defend is not installed", () => {
		expect(ruleStatus(r, comp(lr("edge", "enforced"), lr("sdk_defend", "enforced", ["defend_not_installed"])), null, here)).toEqual({ status: "enforced", needs: [] });
	});

	it("compileAll carries the Defend result per rule", () => {
		const all = compileAll(set(r), { settings: emptyEdgeWaf(), appRoutes: {}, ourPeople: [] }, [], undefined, undefined, ctx([]));
		expect(all.rules[0].defend?.notes.map((n) => n.code)).toContain("defend_not_installed");
	});
});

describe("Defend policy body", () => {
	const settings = { ...DEFEND_DEFAULTS, updatedAt: null };

	it("carries the app's rules, the lists Edge is sent and their version, and trap settings", () => {
		const s = set(rule({ threat: { kind: "any_request" }, source: { kind: "cidr", cidrs: ["203.0.113.9"] }, action: { type: "block" } }));
		const body = defendPolicyBody({ app: "shop", managed: true, set: s, ourPeople: [], lists: listsOf({ access: { deny: ["198.51.100.1"], allow: [], challenge: ["198.51.100.2"] } }, "v9"), settings });
		expect(body).toMatchObject({ killSwitch: false, deny: ["198.51.100.1"], challenge: ["198.51.100.2"], listsVersion: "v9", traps: { action: "block", ttlSeconds: 3600 } });
		expect(body.rules).toEqual([{ id: "r1", action: "block", cidrs: ["203.0.113.9"] }]);
		const claims = buildDefendClaims("shop", body, new Date("2026-11-19T00:00:00Z"));
		expect(claims).toMatchObject({ v: 1, app: "shop", exp: claims.iat + 7 * 86400 });
		expect(claims.version).toMatch(/^[0-9a-f]{64}$/);
	});

	it("manages nothing without the Security module", () => {
		const body = defendPolicyBody({ app: "shop", managed: false, set: null, ourPeople: [], lists: null, settings: { ...settings, killSwitch: true } });
		expect(body).toMatchObject({ killSwitch: false, rules: [], deny: [], traps: { action: "block" } });
	});
});

describe("parsers", () => {
	const now = new Date("2026-11-19T12:00:00Z");
	const report = (events: unknown[]) => parseReport({ app: "shop", sdk: "typescript", sdkVersion: "1.2.3", events }, isAddressOrCidr, appNameOf, now);

	it("accepts a valid report and drops a query string from the path", () => {
		const r = report([{ kind: "trap_hit", ip: "203.0.113.5", path: "/.env?x=secret", method: "GET", reasons: ["trap:llm_tripwire"], at: now.toISOString() }]);
		expect(r.ok && r.events[0]).toMatchObject({ kind: "trap_hit", clientIp: "203.0.113.5", path: "/.env", reasons: ["trap:llm_tripwire"] });
	});

	it("refuses the whole batch on any bad field, naming it", () => {
		expect(report([{ kind: "nope" }])).toEqual({ ok: false, error: "kind", index: 0 });
		expect(report([{ kind: "decision", ip: "not-an-ip" }])).toEqual({ ok: false, error: "ip", index: 0 });
		expect(report([{ kind: "decision", reasons: ["Free text, with spaces"] }])).toEqual({ ok: false, error: "reasons", index: 0 });
		expect(report(new Array(101).fill({ kind: "decision" }))).toEqual({ ok: false, error: "batch" });
		expect(parseReport({ app: "bad app\"", events: [] }, isAddressOrCidr, appNameOf)).toEqual({ ok: false, error: "app" });
	});

	it("clamps a time far off to now", () => {
		const r = report([{ kind: "decision", at: "2001-01-01T00:00:00Z" }]);
		expect(r.ok && r.events[0].occurredAt).toEqual(now);
	});

	it("checks decide and settings input", () => {
		expect(parseDecide({ app: "shop", ip: "203.0.113.5", ruleIds: ["a", "a"] }, isAddressOrCidr, appNameOf)).toEqual({ ok: true, app: "shop", ip: "203.0.113.5", ruleIds: ["a"] });
		expect(parseDecide({ app: "shop", ip: "203.0.113.0/24", ruleIds: ["a"] }, isAddressOrCidr, appNameOf)).toEqual({ ok: false, error: "ip" });
		expect(parseSettingsInput({ trapAction: "block", trapTtlMinutes: 30 })).toEqual({ trapAction: "block", trapTtlMinutes: 30 });
		expect(parseSettingsInput({ trapAction: "explode" })).toBeNull();
		expect(parseSettingsInput({ trapTtlMinutes: 0 })).toBeNull();
		expect(parseSettingsInput({})).toBeNull();
	});
});
