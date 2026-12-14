/**
 * @jest-environment node
 *
 * SHIELD: identity-aware access — the rule model's identity source and
 * require-sign-in action, what they compile to (Edge only, in rule order),
 * and the policy's edgeAuth section.
 */
import { emptyEdgeWaf } from "@/lib/platform/edge/waf-settings";
import { compileAll, compileEdge, compileRaspForApp, evaluatedOrder, type RaspAppContext } from "@/lib/security/rules/compile";
import { buildEdgeAuthSection } from "@/lib/security/rules/edge-auth";
import { evaluate } from "@/lib/security/rules/evaluate";
import { parseRule, providersNamed, type SecurityRule, type SecurityRuleSet } from "@/lib/security/rules/model";
import type { StoredRuleSet } from "@/lib/security/rules/store";

const rule = (raw: Record<string, unknown>): SecurityRule => {
	const parsed = parseRule({ name: String(raw.id), ...raw });
	if (!parsed.ok) throw new Error(`bad rule ${String(raw.id)}: ${parsed.problem}`);
	return parsed.rule;
};
const set = (...rules: SecurityRule[]): SecurityRuleSet => ({ rules, groups: { packs: {}, crawlerVerify: null } });
const ctx = (extra: Record<string, unknown> = {}) => ({ settings: emptyEdgeWaf(), appRoutes: { shop: ["web"], api: ["api"] }, ourPeople: [], providers: ["okta", "google"], ...extra });
const app = (name: string): RaspAppContext => ({ app: name, mode: "block", attacks: {}, enabled: true, killSwitch: false, active: true });

const signIn = { providers: ["okta"], groups: ["eng"], sessionMinutes: 30 };
const requireShop = rule({ id: "signin", threat: { kind: "any_request" }, target: { apps: ["shop"] }, action: { type: "require_sign_in", signIn } });
const allowHealth = rule({ id: "health", threat: { kind: "any_request" }, target: { apps: ["shop"], paths: ["/health", "/webhooks/*"] }, action: { type: "allow" } });

describe("model", () => {
	it("parses a require-sign-in action with defaults", () => {
		expect(requireShop.action).toEqual({ type: "require_sign_in", signIn: { providers: ["okta"], users: [], groups: ["eng"], emailDomains: [], sessionMinutes: 30, reauthPaths: [], reauthMinutes: 10, failOpen: false } });
		expect(requireShop.enforcedAt).toBe("auto");
	});

	it("refuses sign-in settings that are not valid", () => {
		const base = { id: "x", name: "x", threat: { kind: "any_request" } };
		for (const s of [undefined, {}, { providers: [] }, { providers: ["Bad Id"] }, { providers: ["okta"], sessionMinutes: 1 }, { providers: ["okta"], sessionMinutes: 99999 }, { providers: ["okta"], reauthPaths: ["no-slash"] }, { providers: ["okta"], failOpen: "yes" }, { providers: ["okta"], users: ["not-an-email"] }]) {
			expect(parseRule({ ...base, action: { type: "require_sign_in", signIn: s } })).toMatchObject({ ok: false, problem: "sign_in" });
		}
	});

	it("requires sign-in only of anyone, on any request, never in RASP", () => {
		expect(parseRule({ id: "x", name: "x", threat: { kind: "any_request" }, source: { kind: "cidr", cidrs: ["203.0.113.0/24"] }, action: { type: "require_sign_in", signIn } })).toMatchObject({ ok: false, problem: "sign_in" });
		expect(parseRule({ id: "x", name: "x", threat: { kind: "any_attack" }, action: { type: "require_sign_in", signIn } })).toMatchObject({ ok: false, problem: "action_threat" });
		expect(parseRule({ id: "x", name: "x", threat: { kind: "any_request" }, action: { type: "require_sign_in", signIn }, enforcedAt: "rasp" })).toMatchObject({ ok: false, problem: "enforced_at" });
	});

	it("parses an identity source and keeps it to allow or block any request", () => {
		const r = rule({ id: "c", threat: { kind: "any_request" }, source: { kind: "identity", groups: ["contractors"], emailDomains: ["@Example.COM"] }, action: { type: "block" } });
		expect(r.source).toEqual({ kind: "identity", providers: [], signedIn: true, users: [], groups: ["contractors"], emailDomains: ["example.com"] });
		expect(parseRule({ id: "x", name: "x", threat: { kind: "any_request" }, source: { kind: "identity" }, action: { type: "challenge" } })).toMatchObject({ ok: false, problem: "identity" });
		expect(parseRule({ id: "x", name: "x", threat: { kind: "attack", category: "xss" }, source: { kind: "identity" }, action: { type: "block" } })).toMatchObject({ ok: false, problem: "identity" });
		expect(parseRule({ id: "x", name: "x", threat: { kind: "any_request" }, source: { kind: "identity", signedIn: false, groups: ["a"] }, action: { type: "block" } })).toMatchObject({ ok: false, problem: "identity" });
		expect(parseRule({ id: "x", name: "x", threat: { kind: "any_request" }, source: { kind: "identity", groups: ["a,b"] }, action: { type: "block" } })).toMatchObject({ ok: false, problem: "identity" });
	});

	it("names the providers a rule set uses", () => {
		const id = rule({ id: "c", threat: { kind: "any_request" }, source: { kind: "identity", providers: ["google"] }, action: { type: "allow" } });
		expect(providersNamed(set(requireShop, id)).sort()).toEqual(["google", "okta"]);
	});
});

describe("compile", () => {
	it("an allow above require sign-in exempts those paths, in order, at Edge only", () => {
		const s = set(allowHealth, requireShop);
		const { edge, results } = compileEdge(s, ctx());
		expect(edge.auth).toEqual([
			{ id: "health", routes: ["web"], paths: ["/health", "/webhooks"], methods: [], cidrs: [], action: "bypass" },
			{ id: "signin", routes: ["web"], paths: [], methods: [], cidrs: [], action: "require", signIn: { providers: ["okta"], users: [], groups: ["eng"], emailDomains: [], sessionMinutes: 30, reauthPaths: [], reauthMinutes: 10, failOpen: false } },
		]);
		expect(results.health.status).toBe("enforced");
		expect(results.health.notes.map((n) => n.code)).toContain("edge_sign_in_bypass");
		expect(results.signin.status).toBe("enforced");
		// RASP gets nothing for either: it cannot send anyone to sign in.
		const rasp = compileRaspForApp(s, app("shop"));
		expect(rasp.rasp.customRules.filter((c) => c.id.includes("signin"))).toEqual([]);
		expect(rasp.results.signin.status).toBe("not_applicable");
		// The evaluated order puts both in Edge's sign-in phase, the exception first.
		const all = compileAll(s, ctx(), [app("shop")]);
		expect(evaluatedOrder(s, all.rules).filter((o) => o.layer === "edge").map((o) => [o.ruleId, o.phase])).toEqual([
			["health", "sign_in"],
			["signin", "sign_in"],
		]);
	});

	it("an allow below require sign-in is not an exemption", () => {
		const { edge } = compileEdge(set(requireShop, allowHealth), ctx());
		expect(edge.auth.map((r) => r.action)).toEqual(["require"]);
	});

	it("an address range above sign-in is exempt from it", () => {
		const office = rule({ id: "office", threat: { kind: "any_request" }, source: { kind: "cidr", cidrs: ["198.51.100.0/24"] }, target: { apps: ["shop"] }, action: { type: "allow" } });
		const { edge } = compileEdge(set(office, requireShop), ctx());
		expect(edge.auth[0]).toMatchObject({ id: "office", action: "bypass", cidrs: ["198.51.100.0/24"], routes: ["web"] });
	});

	it("rules about who is signed in compile to Edge and never to a RASP block", () => {
		const noContractors = rule({ id: "nocontractors", threat: { kind: "any_request" }, source: { kind: "identity", groups: ["contractors"] }, target: { paths: ["/admin"] }, action: { type: "block" } });
		const s = set(noContractors, requireShop);
		const { edge, results } = compileEdge(s, ctx());
		expect(edge.auth[0]).toEqual({ id: "nocontractors", routes: [], paths: ["/admin"], methods: [], cidrs: [], action: "block", identity: { providers: [], signedIn: true, users: [], groups: ["contractors"], emailDomains: [] } });
		expect(results.nocontractors.notes.map((n) => n.code)).toContain("edge_identity_session");
		const rasp = compileRaspForApp(s, app("shop"));
		expect(rasp.rasp.customRules).toEqual([]);
		expect(rasp.rasp.attacks).toEqual({});
	});

	it("a provider that is not set up is left out, and with none left the rule refuses everyone", () => {
		const r = rule({ id: "signin", threat: { kind: "any_request" }, action: { type: "require_sign_in", signIn: { providers: ["gone"] } } });
		const { edge, results } = compileEdge(set(r), ctx());
		expect(edge.auth[0].signIn?.providers).toEqual([]);
		expect(results.signin.status).toBe("not_enforced");
		expect(results.signin.notes).toContainEqual({ code: "edge_provider_missing", detail: "gone" });
	});

	it("says when the Edge instances are community builds", () => {
		expect(compileEdge(set(requireShop), ctx({ editions: ["community"] })).results.signin).toMatchObject({ status: "not_enforced" });
		expect(compileEdge(set(requireShop), ctx({ editions: ["community"] })).results.signin.notes.map((n) => n.code)).toContain("edge_needs_commercial");
		const mixed = compileEdge(set(requireShop), ctx({ editions: ["commercial", ""] })).results.signin;
		expect(mixed.status).toBe("enforced");
		expect(mixed.notes.map((n) => n.code)).toContain("edge_needs_commercial");
		expect(compileEdge(set(requireShop), ctx({ editions: ["commercial"] })).results.signin.notes.map((n) => n.code)).not.toContain("edge_needs_commercial");
	});

	it("an app with no known Edge route cannot be protected yet, and says so", () => {
		const r = rule({ id: "signin", threat: { kind: "any_request" }, target: { apps: ["unknown"] }, action: { type: "require_sign_in", signIn } });
		const { edge, results } = compileEdge(set(r), ctx());
		expect(edge.auth).toEqual([]);
		expect(results.signin.notes.map((n) => n.code)).toContain("edge_no_route");
	});

	it("evaluates first match: the exception above sign-in decides /health", () => {
		const rules = [allowHealth, requireShop];
		expect(evaluate(rules, { app: "shop", path: "/health", method: "GET", ip: null }).action).toBe("allow");
		expect(evaluate(rules, { app: "shop", path: "/orders", method: "GET", ip: null }).action).toBe("require_sign_in");
		const blockAnon = rule({ id: "anon", threat: { kind: "any_request" }, source: { kind: "identity", signedIn: false }, action: { type: "block" } });
		expect(evaluate([blockAnon], { app: "shop", path: "/", method: "GET", ip: null, identity: null }).action).toBe("block");
		expect(evaluate([blockAnon], { app: "shop", path: "/", method: "GET", ip: null }).action).toBe("none");
	});
});

describe("edgeAuth section", () => {
	const stored = (s: SecurityRuleSet): StoredRuleSet => ({ set: s, version: 3, hash: "h", appRoutes: { shop: ["web"] }, updatedAt: null, changedByUserId: null });
	const keys = { sessionKey: "c2Vzc2lvbg==", pseudonymKey: "cHNldWRvbnlt", assertionKid: "k1", assertionKey: "ZGVy", publicKeys: [{ kty: "EC", kid: "k1" }], rotatedAt: "2027-02-01T00:00:00.000Z" };
	const providers = [
		{ slug: "okta", name: "Okta", issuer: "https://acme.okta.com/oauth2/default", clientId: "c1", scopes: ["openid", "email", "groups"], groupsClaim: "groups", enabled: true, secret: "okta-secret" },
		{ slug: "google", name: "Google", issuer: "https://accounts.google.com", clientId: "c2", scopes: ["openid"], groupsClaim: "groups", enabled: true, secret: "google-secret" },
		{ slug: "off", name: "Off", issuer: "https://off.example", clientId: "c3", scopes: ["openid"], groupsClaim: "groups", enabled: false, secret: "off-secret" },
	];

	it("carries the rules, the providers they name, the public keys and the secrets apart", () => {
		const sec = buildEdgeAuthSection({ stored: stored(set(allowHealth, requireShop)), waf: emptyEdgeWaf(), providers, keys, emails: false });
		expect(sec?.rules.map((r) => r.action)).toEqual(["bypass", "require"]);
		expect(sec?.providers).toEqual([{ id: "okta", name: "Okta", issuer: "https://acme.okta.com/oauth2/default", clientId: "c1", scopes: ["openid", "email", "groups"], groupsClaim: "groups" }]);
		expect(sec?.identity).toBe("pseudonym");
		expect(sec?.assertion).toEqual({ issuer: "shield360-edge", keys: [{ kty: "EC", kid: "k1" }] });
		expect(sec?.secrets).toEqual({ sessionKey: "c2Vzc2lvbg==", pseudonymKey: "cHNldWRvbnlt", assertionKey: { kid: "k1", d: "ZGVy" }, providers: { okta: "okta-secret" } });
		// Nothing secret outside `secrets`, and the version shows none.
		const { secrets: _s, ...rest } = sec as NonNullable<typeof sec>;
		expect(JSON.stringify(rest)).not.toMatch(/okta-secret|google-secret|c2Vzc2lvbg|ZGVy/);
		expect(sec?.version).toMatch(/^[0-9a-f]{24}$/);
	});

	it("changes version when a key or a secret changes", () => {
		const a = buildEdgeAuthSection({ stored: stored(set(requireShop)), waf: emptyEdgeWaf(), providers, keys, emails: false });
		const b = buildEdgeAuthSection({ stored: stored(set(requireShop)), waf: emptyEdgeWaf(), providers, keys: { ...keys, assertionKid: "k2" }, emails: false });
		const c = buildEdgeAuthSection({ stored: stored(set(requireShop)), waf: emptyEdgeWaf(), providers: providers.map((p) => ({ ...p, secret: "rotated" })), keys, emails: false });
		expect(new Set([a?.version, b?.version, c?.version]).size).toBe(3);
	});

	it("names people by email in telemetry only where the organization keeps emails", () => {
		expect(buildEdgeAuthSection({ stored: stored(set(requireShop)), waf: emptyEdgeWaf(), providers, keys, emails: true })?.identity).toBe("email");
	});

	it("is absent without a sign-in rule", () => {
		expect(buildEdgeAuthSection({ stored: stored(set(allowHealth)), waf: emptyEdgeWaf(), providers, keys, emails: false })).toBeUndefined();
	});
});
