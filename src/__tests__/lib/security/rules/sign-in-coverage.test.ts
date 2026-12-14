/**
 * @jest-environment node
 *
 * SHIELD: identity-aware access — which active Edge instances cannot enforce a
 * sign-in rule, from what their heartbeats report.
 */
import { emptyEdgeWaf } from "@/lib/platform/edge/waf-settings";
import { compileEdge } from "@/lib/security/rules/compile";
import { parseRule, type SecurityRule, type SecurityRuleSet } from "@/lib/security/rules/model";
import { compileView } from "@/lib/security/rules/read";
import { gapInstances, gapsFingerprint, reasonOf, signInGaps, type CoverageInstance } from "@/lib/security/rules/sign-in-coverage";

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ traceReadScope: jest.fn(), queryScopedTracesSql: jest.fn() }));

const rule = (raw: Record<string, unknown>): SecurityRule => {
	const p = parseRule({ name: String(raw.id), ...raw });
	if (!p.ok) throw new Error(p.problem);
	return p.rule;
};
const set = (...rules: SecurityRule[]): SecurityRuleSet => ({ rules, groups: { packs: {}, crawlerVerify: null } });
const requireShop = rule({ id: "signin", threat: { kind: "any_request" }, target: { apps: ["shop"] }, action: { type: "require_sign_in", signIn: { providers: ["okta"] } } });
const inst = (over: Partial<CoverageInstance>): CoverageInstance => ({ id: "i1", name: "edge-1", version: "1.1.0", status: "active", edition: "commercial", capabilities: ["auth_proxy"], routes: [{ name: "web" }], ...over });
const appRoutes = { shop: ["web"], api: ["api"] };

it("names why an instance cannot enforce sign-in", () => {
	expect(reasonOf(inst({}))).toBeNull();
	expect(reasonOf(inst({ edition: "", capabilities: [] }))).toBe("old_version");
	expect(reasonOf(inst({ edition: "community", capabilities: [] }))).toBe("community");
	expect(reasonOf(inst({ capabilities: [] }))).toBe("not_licensed");
});

it("finds active instances on the rule's routes that lack the capability", () => {
	const instances = [inst({}), inst({ id: "old", name: "old", version: "1.0.12", edition: "", capabilities: [] }), inst({ id: "api", name: "api-only", edition: "community", capabilities: [], routes: [{ name: "api" }] }), inst({ id: "stale", status: "stale", edition: "", capabilities: [] })];
	const gaps = signInGaps(set(requireShop), appRoutes, instances);
	expect(gaps).toEqual([{ ruleId: "signin", ruleName: "signin", instances: [{ id: "old", name: "old", version: "1.0.12", reason: "old_version", routes: ["web"] }] }]);
	// A rule for every app (or an app whose routes are not known yet) covers every instance.
	const all = rule({ id: "all", threat: { kind: "any_request" }, action: { type: "require_sign_in", signIn: { providers: ["okta"] } } });
	const unknown = rule({ id: "unknown", threat: { kind: "any_request" }, target: { apps: ["new-app"] }, action: { type: "require_sign_in", signIn: { providers: ["okta"] } } });
	expect(gapInstances(signInGaps(set(all, unknown), appRoutes, instances)).map((i) => i.id).sort()).toEqual(["api", "old"]);
	// Blocks by who is signed in need the auth proxy too; allows and disabled rules do not.
	const block = rule({ id: "nocontractors", threat: { kind: "any_request" }, source: { kind: "identity", groups: ["contractors"] }, action: { type: "block" } });
	const allow = rule({ id: "staff", threat: { kind: "any_request" }, source: { kind: "identity", groups: ["staff"] }, action: { type: "allow" } });
	expect(signInGaps(set(block, allow, { ...requireShop, enabled: false }), appRoutes, instances).map((g) => g.ruleId)).toEqual(["nocontractors"]);
	expect(signInGaps(set(requireShop), appRoutes, [inst({})])).toEqual([]);
});

it("the fingerprint changes when an instance or a rule joins", () => {
	const old = inst({ id: "old", edition: "", capabilities: [] });
	const a = gapsFingerprint(signInGaps(set(requireShop), appRoutes, [old]));
	const b = gapsFingerprint(signInGaps(set(requireShop), appRoutes, [old, inst({ id: "c", edition: "community", capabilities: [] })]));
	expect(a).not.toBe(b);
});

it("marks the rule NOT ENFORCED on those instances in what it compiles to", () => {
	const { results } = compileEdge(set(requireShop), { settings: emptyEdgeWaf(), appRoutes, ourPeople: [], providers: ["okta"], gapCounts: { signin: 2 } });
	expect(results.signin.notes).toContainEqual({ code: "edge_not_enforced_instances", detail: "2" });
	const inv = { apps: new Map([["shop", { routes: new Set(["web"]), raspActive: false }]]), unavailable: [] };
	const view = compileView(set(requireShop), { waf: emptyEdgeWaf(), raspRows: [], raspDefaults: null, raspRules: null }, inv, ["shop"], [], { providers: ["okta"], instances: [inst({ id: "old", edition: "", capabilities: [] })] });
	expect(view.signInGaps.map((g) => g.ruleId)).toEqual(["signin"]);
	expect(view.compiled[0].edge.notes).toContainEqual({ code: "edge_not_enforced_instances", detail: "1" });
});
