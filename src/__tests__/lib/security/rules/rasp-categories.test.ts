/**
 * @jest-environment node
 */
import golden from "./fixtures/compile-golden.json";
import { emptyEdgeWaf, type EdgeWafSettings } from "@/lib/platform/edge/waf-settings";
import { compileRuleExpr } from "@/lib/security/rasp/rule-expr";
import {
	ALL_RASP_TYPES,
	CRS_CATEGORIES_OF,
	RASP_TYPES_OF,
	RULE_RASP_TYPES,
	categoryGroup,
	categoryLayers,
	compileAll,
	compileEdge,
	compileRaspForApp,
	intendedLayers,
	raspReportsOnly,
	type RaspAppContext,
} from "@/lib/security/rules/compile";
import { edgeCondition, raspCondition } from "@/lib/security/rules/traffic";
import { ATTACK_CATEGORIES, parseRule, type SecurityRule, type SecurityRuleSet } from "@/lib/security/rules/model";

// SHIELD: RASP checks in the rules engine — the new categories, and the
// guarantee that rules written before them compile exactly as they did.

// Rules written before the RASP-only categories existed, and the contexts they
// compile against. fixtures/compile-golden.json holds what they compiled to on
// main before those categories were added (generated with main's compile.ts).
const goldenRule = (raw: Record<string, unknown>): SecurityRule => {
	const parsed = parseRule({ name: String(raw.id), ...raw });
	if (!parsed.ok) throw new Error(`bad rule ${String(raw.id)}: ${parsed.problem}`);
	return parsed.rule;
};

const CATEGORIES = ["sql_injection", "nosql_injection", "xss", "command_injection", "code_injection", "template_injection", "path_traversal", "ssrf", "deserialization", "xxe", "prompt_injection"];

const goldenSets: Record<string, SecurityRuleSet> = {
	anyAttackBlock: { rules: [goldenRule({ id: "any-block", threat: { kind: "any_attack" }, action: { type: "block" } })], groups: { packs: {}, crawlerVerify: null } },
	anyAttackMonitor: { rules: [goldenRule({ id: "any-monitor", threat: { kind: "any_attack" }, action: { type: "monitor" } })], groups: { packs: {}, crawlerVerify: null } },
	anyAttackFromRange: { rules: [goldenRule({ id: "any-range", threat: { kind: "any_attack" }, source: { kind: "cidr", cidrs: ["203.0.113.0/24"] }, action: { type: "block" } })], groups: { packs: {}, crawlerVerify: null } },
	anyAttackExceptionOnPath: {
		rules: [
			goldenRule({ id: "any-allow-health", threat: { kind: "any_attack" }, target: { paths: ["/health"] }, action: { type: "allow" } }),
			goldenRule({ id: "any-block-after", threat: { kind: "any_attack" }, action: { type: "block" } }),
		],
		groups: { packs: {}, crawlerVerify: null },
	},
	anyAttackAllowEverywhere: { rules: [goldenRule({ id: "any-allow", threat: { kind: "any_attack" }, action: { type: "allow" } })], groups: { packs: {}, crawlerVerify: null } },
	requestExceptionThenAnyAttack: {
		rules: [
			goldenRule({ id: "req-allow", threat: { kind: "any_request" }, source: { kind: "cidr", cidrs: ["10.0.0.0/8"] }, action: { type: "allow" } }),
			goldenRule({ id: "any-block-2", threat: { kind: "any_attack" }, target: { methods: ["POST"] }, action: { type: "block" } }),
		],
		groups: { packs: {}, crawlerVerify: null },
	},
	everyCategoryBlock: { rules: CATEGORIES.map((c) => goldenRule({ id: `cat-${c.replace(/_/g, "-")}`, threat: { kind: "attack", category: c }, action: { type: "block" } })), groups: { packs: {}, crawlerVerify: null } },
	everyCategoryOnPath: { rules: CATEGORIES.map((c) => goldenRule({ id: `path-${c.replace(/_/g, "-")}`, threat: { kind: "attack", category: c }, target: { paths: ["/api"], apps: ["orders"] }, action: { type: "monitor" } })), groups: { packs: {}, crawlerVerify: null } },
	sqliScannerException: {
		rules: [
			goldenRule({ id: "scanner", threat: { kind: "attack", category: "sql_injection" }, source: { kind: "cidr", cidrs: ["10.20.0.0/16"] }, target: { apps: ["orders"] }, action: { type: "allow" } }),
			goldenRule({ id: "sqli-block", threat: { kind: "attack", category: "sql_injection" }, action: { type: "block" } }),
		],
		groups: { packs: {}, crawlerVerify: null },
	},
};

const settings = (): EdgeWafSettings => {
	const s = emptyEdgeWaf();
	return { ...s, defaults: { ...s.defaults, mode: "block" } };
};
const goldenEdgeCtx = () => ({ settings: settings(), appRoutes: { orders: ["api"], web: ["web"] }, ourPeople: [] });
const goldenApps = (): RaspAppContext[] => [
	{ app: "orders", mode: "monitor", attacks: {}, enabled: true, killSwitch: false, active: true },
	{ app: "web", mode: "block", attacks: { custom_rule: "block", shell_spawn: "monitor", file_write: "off" }, enabled: true, killSwitch: false, active: true },
	{ app: "legacy", mode: "block", attacks: { sql_injection: "off" }, enabled: true, killSwitch: false, active: false },
];

const rule = (raw: Record<string, unknown>): SecurityRule => {
	const parsed = parseRule({ name: String(raw.id), ...raw });
	if (!parsed.ok) throw new Error(`bad rule ${String(raw.id)}: ${parsed.problem}`);
	return parsed.rule;
};
const set = (...rules: SecurityRule[]): SecurityRuleSet => ({ rules, groups: { packs: {}, crawlerVerify: null } });
const app = (extra: Partial<RaspAppContext> = {}): RaspAppContext => ({ app: "orders", mode: "monitor", attacks: {}, enabled: true, killSwitch: false, active: true, ...extra });
const edgeCtx = () => ({ settings: emptyEdgeWaf(), appRoutes: { orders: ["api"] }, ourPeople: [] });
const codes = (r: { notes: { code: string }[] }) => r.notes.map((n) => n.code);
const NEW = ["shell_spawn", "file_write", "outbound", "deception", "virtual_patch"] as const;

describe("behavior safety: rules written before the RASP categories", () => {
	it("compile to exactly what they compiled to before (golden output from main)", () => {
		for (const [name, s] of Object.entries(goldenSets)) {
			const all = compileAll(s, goldenEdgeCtx(), goldenApps());
			// SHIELD: network layer — HTTP rules never reach it: nothing written there, every rule not applicable.
			expect(all.network).toEqual([]);
			for (const r of all.rules) expect(r.network).toEqual({ layer: "network", status: "not_applicable", notes: [], outputs: [] });
			const before = { edge: all.edge, rules: all.rules.map(({ network: _network, defend: _defend, ...rest }) => rest) };
			expect({ name, out: JSON.parse(JSON.stringify(before)) }).toEqual({ name, out: (golden as Record<string, unknown>)[name] });
		}
	});

	it('"any attack" keeps its RASP checks: never file writes, outbound calls, shells, decoys or virtual patches', () => {
		expect(ALL_RASP_TYPES).toEqual(["sql_injection", "nosql_injection", "xss", "command_injection", "code_injection", "path_traversal", "ssrf", "deserialization", "xxe"]);
		const { rasp } = compileRaspForApp(set(rule({ id: "any", threat: { kind: "any_attack" }, action: { type: "block" } })), app());
		for (const t of NEW) expect(rasp.attacks[t]).toBeUndefined();
		const ranged = compileRaspForApp(set(rule({ id: "any", threat: { kind: "any_attack" }, source: { kind: "cidr", cidrs: ["203.0.113.0/24"] }, action: { type: "block" } })), app());
		for (const t of NEW) expect(ranged.rasp.customRules[0].expression).not.toContain(`"${t}"`);
		// Recent-traffic counts for "any attack" read the same checks.
		const params: Record<string, unknown> = {};
		raspCondition(rule({ id: "any", threat: { kind: "any_attack" }, action: { type: "block" } }), "p", params);
		expect(params.pt).toEqual(ALL_RASP_TYPES);
	});

	it('"any attack" exceptions at Edge take out the same CRS rules as before', () => {
		const s = set(rule({ id: "any-allow-health", threat: { kind: "any_attack" }, target: { paths: ["/health"] }, action: { type: "allow" } }));
		const before = (golden as Record<string, { edge: { exclusions: unknown[] } }>).anyAttackExceptionOnPath.edge.exclusions;
		expect(compileEdge(s, goldenEdgeCtx()).edge.exclusions).toEqual(before);
	});
});

describe("RASP checks as rule categories", () => {
	it("every new category is a rule category, mapped to its own RASP check", () => {
		for (const c of NEW) {
			expect(ATTACK_CATEGORIES).toContain(c);
			expect(RASP_TYPES_OF[c]).toEqual([c]);
			expect(parseRule({ id: "r1", name: "x", threat: { kind: "attack", category: c }, action: { type: "block" } }).ok).toBe(true);
		}
		expect(RULE_RASP_TYPES).toEqual(expect.arrayContaining([...ALL_RASP_TYPES, ...NEW]));
	});

	it("Edge has a half only for remote command execution (CRS rce: command payloads in the request)", () => {
		expect(CRS_CATEGORIES_OF.shell_spawn).toEqual(["rce"]);
		for (const c of ["file_write", "outbound", "deception", "virtual_patch"] as const) expect(CRS_CATEGORIES_OF[c]).toEqual([]);
		expect(categoryLayers("shell_spawn")).toEqual(["edge", "rasp"]);
		expect(categoryGroup("shell_spawn")).toBe("both");
		for (const c of ["file_write", "outbound", "deception", "virtual_patch", "nosql_injection", "deserialization", "xxe"] as const) expect(categoryGroup(c)).toBe("rasp");
		expect(categoryGroup("prompt_injection")).toBe("edge");
		expect(categoryLayers("prompt_injection")).toEqual(["edge", "sdk_guard"]);
		expect(raspReportsOnly("xss")).toBe(true);
		expect(raspReportsOnly("shell_spawn")).toBe(false);
	});

	it("remote command execution blocks RASP's shell check and leaves Edge to its WAF mode", () => {
		const s = set(rule({ id: "rce", threat: { kind: "attack", category: "shell_spawn" }, action: { type: "block" } }));
		const r = compileRaspForApp(s, app());
		expect(r.rasp.attacks).toEqual({ shell_spawn: "block" });
		expect(r.results.rce.status).toBe("enforced");
		const e = compileEdge(s, edgeCtx());
		expect(codes(e.results.rce)).toContain("edge_waf_mode");
		// Its traffic counts read Edge's rce matches and RASP's shell findings.
		const params: Record<string, unknown> = {};
		expect(edgeCondition(s.rules[0], "p", params)).not.toBeNull();
		expect(params.pk).toEqual(["rce"]);
	});

	it("says Edge cannot enforce what only the app sees, and where Edge's own decoys and patches are set", () => {
		for (const c of ["file_write", "outbound"] as const) {
			const e = compileEdge(set(rule({ id: "x", threat: { kind: "attack", category: c }, action: { type: "block" } })), edgeCtx());
			expect(e.results.x.status).toBe("not_enforced");
			expect(codes(e.results.x)).toEqual(["edge_no_category"]);
		}
		const decoy = compileEdge(set(rule({ id: "x", threat: { kind: "attack", category: "deception" }, action: { type: "block" } })), edgeCtx());
		expect(codes(decoy.results.x)).toEqual(["edge_decoys_in_settings", "edge_no_category"]);
		const vp = compileEdge(set(rule({ id: "x", threat: { kind: "attack", category: "virtual_patch" }, action: { type: "block" } })), edgeCtx());
		expect(codes(vp.results.x)).toEqual(["edge_rule_packs", "edge_no_category"]);
		// Pinned to Edge, a RASP-only category is still said, never dropped.
		const pinned = compileEdge(set(rule({ id: "x", threat: { kind: "attack", category: "file_write" }, action: { type: "block" }, enforcedAt: "edge" })), edgeCtx());
		expect(pinned.results.x.status).toBe("not_enforced");
	});

	it("file writes on a path become a finding rule the SDKs accept", () => {
		const r = compileRaspForApp(set(rule({ id: "fw", threat: { kind: "attack", category: "file_write" }, target: { paths: ["/upload"] }, action: { type: "block" } })), app({ attacks: { custom_rule: "block" } }));
		expect(r.rasp.customRules).toHaveLength(1);
		expect(r.rasp.customRules[0].expression).toContain('attack.type == "file_write"');
		expect(compileRuleExpr(r.rasp.customRules[0].expression).ok).toBe(true);
		expect(r.results.fw.status).toBe("enforced");
	});

	it("outbound needs an allow-list: without one the rule is not enforced and says why", () => {
		const s = set(rule({ id: "ob", threat: { kind: "attack", category: "outbound" }, action: { type: "block" } }));
		const none = compileRaspForApp(s, app({ outboundAllowList: false }));
		expect(none.results.ob.status).toBe("not_enforced");
		expect(codes(none.results.ob)).toContain("rasp_outbound_no_list");
		const listed = compileRaspForApp(s, app({ outboundAllowList: true }));
		expect(listed.results.ob.status).toBe("enforced");
		expect(listed.rasp.attacks.outbound).toBe("block");
		// Not known (the settings were not read): no claim either way.
		expect(codes(compileRaspForApp(s, app()).results.ob)).not.toContain("rasp_outbound_no_list");
	});

	it("deception is the whole app's mode, a ceiling on the decoys' own action", () => {
		const whole = compileRaspForApp(set(rule({ id: "d", threat: { kind: "attack", category: "deception" }, action: { type: "block" } })), app({ decoys: false }));
		expect(whole.rasp.attacks.deception).toBe("block");
		expect(codes(whole.results.d)).toEqual(expect.arrayContaining(["rasp_deception_cap", "rasp_no_decoys"]));
		const onPath = compileRaspForApp(set(rule({ id: "d", threat: { kind: "attack", category: "deception" }, target: { paths: ["/admin"] }, action: { type: "block" } })), app());
		expect(onPath.results.d.status).toBe("not_enforced");
		expect(codes(onPath.results.d)).toContain("rasp_deception_whole_app");
		expect(onPath.rasp.customRules).toEqual([]);
		const afterException = compileRaspForApp(
			set(
				rule({ id: "ok", threat: { kind: "any_request" }, source: { kind: "cidr", cidrs: ["10.0.0.0/8"] }, action: { type: "allow" } }),
				rule({ id: "d", threat: { kind: "attack", category: "deception" }, action: { type: "block" } })
			),
			app()
		);
		expect(codes(afterException.results.d)).toContain("rasp_deception_whole_app");
		expect(afterException.rasp.attacks.deception).toBeUndefined();
	});

	it("virtual patches block as their mode allows, and say the mode is a ceiling", () => {
		const r = compileRaspForApp(set(rule({ id: "vp", threat: { kind: "attack", category: "virtual_patch" }, action: { type: "block" } })), app());
		expect(r.rasp.attacks.virtual_patch).toBe("block");
		expect(codes(r.results.vp)).toContain("rasp_vp_cap");
	});

	it("XSS still never blocks in RASP", () => {
		const r = compileRaspForApp(set(rule({ id: "x", threat: { kind: "attack", category: "xss" }, action: { type: "block" } })), app());
		expect(r.rasp.attacks.xss).toBe("monitor");
		expect(codes(r.results.x)).toContain("rasp_never_blocks");
	});

	it("an unsaved rule shows the layers it is written for", () => {
		expect(intendedLayers(rule({ id: "a", threat: { kind: "attack", category: "file_write" }, action: { type: "block" } }))).toEqual(["rasp"]);
		expect(intendedLayers(rule({ id: "a", threat: { kind: "attack", category: "shell_spawn" }, action: { type: "block" }, enforcedAt: "edge" }))).toEqual(["edge"]);
		expect(intendedLayers(rule({ id: "a", threat: { kind: "any_attack" }, action: { type: "block" } }))).toEqual(["edge", "rasp"]);
		expect(intendedLayers(rule({ id: "a", threat: { kind: "rate", requestsPerSecond: 5, burst: 10 }, action: { type: "block" } }))).toEqual(["edge"]);
		expect(intendedLayers(rule({ id: "a", threat: { kind: "port", protocol: "tcp", fromPort: 22 }, action: { type: "block" } }))).toEqual(["network"]);
	});
});
