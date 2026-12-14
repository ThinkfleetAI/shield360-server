import { generateKeyPairSync } from "crypto";
import { edgeNetworkCoverage, edgeNetworkFirewallPolicy, engineRuleOf, nfwRuleOf, parseReportedNetworkFirewall, parseNetworkFirewallSettings, type EdgeNetworkCoverage, type NetworkFirewallSettings, type NfwRule } from "@/lib/platform/edge/network-firewall";
import { EDGE_POLICY_SIGNATURE_HEADER, edgePolicySignatureHeaders } from "@/lib/platform/edge/policy-signing";
import { compileAll, compileEdgeFirewall, intendedLayers, noNetwork } from "@/lib/security/rules/compile";
import { parseRule, parseRuleSet, RULE_LIMITS, type SecurityRule, type SecurityRuleSet } from "@/lib/security/rules/model";
import { ruleStatus } from "@/lib/security/rules/status";
import { emptyEdgeWaf } from "@/lib/platform/edge/waf-settings";

// SHIELD: Edge firewall rules — the Edge screen's packet firewall rules as rules
// of the one rules engine: the model refuses what Edge would refuse, the policy
// builder sends Edge exactly what the old table sent (so no Edge release is
// needed, signed or not), and the compiler says where each rule is in force.

const nfw = (over: Partial<NfwRule> = {}): NfwRule => ({
	id: "sg-1",
	direction: "inbound",
	priority: 10,
	action: "allow",
	protocol: "tcp",
	fromPort: 443,
	toPort: 443,
	icmpType: null,
	cidrs: [],
	groups: [],
	countries: [],
	signedInGroups: null,
	newPerMinute: null,
	description: "HTTPS",
	...over,
});

const fwRule = (over: Partial<SecurityRule> = {}, threat: Record<string, unknown> = {}): SecurityRule => {
	const parsed = parseRule({
		id: "fw-1",
		name: "SSH from the office",
		threat: { kind: "edge_firewall", direction: "inbound", protocol: "tcp", fromPort: 22, priority: 20, ...threat },
		source: { kind: "cidr", cidrs: ["203.0.113.0/24"] },
		action: { type: "allow" },
		...over,
	});
	if (!parsed.ok) throw new Error(`fixture does not parse: ${parsed.problem}`);
	return parsed.rule;
};

const set = (...rules: SecurityRule[]): SecurityRuleSet => ({ rules, groups: { packs: {}, crawlerVerify: null } });

describe("Edge firewall rules: the model", () => {
	it("parses a rule and fills what Edge defaults", () => {
		const r = fwRule();
		expect(r.threat).toEqual({ kind: "edge_firewall", direction: "inbound", protocol: "tcp", fromPort: 22, toPort: 22, icmpType: null, priority: 20, ipSets: [], countries: [], signedInGroups: null, newPerMinute: null, instances: [], edgeId: null });
		expect(r.enforcedAt).toBe("auto");
		expect(intendedLayers(r)).toEqual(["edge_firewall"]);
	});

	it("refuses what Edge would refuse, and every HTTP-only scope", () => {
		const bad = (over: Record<string, unknown>, threat: Record<string, unknown> = {}) => {
			const parsed = parseRule({ id: "fw-1", name: "x", threat: { kind: "edge_firewall", direction: "inbound", protocol: "tcp", priority: 10, ...threat }, source: { kind: "any" }, action: { type: "allow" }, ...over });
			return parsed.ok ? "ok" : parsed.problem;
		};
		expect(bad({}, { protocol: "icmp", fromPort: 22 })).toBe("edge_firewall");
		expect(bad({}, { protocol: "tcp", fromPort: 0 })).toBe("edge_firewall");
		expect(bad({}, { fromPort: 100, toPort: 50 })).toBe("edge_firewall");
		expect(bad({}, { protocol: "tcp", icmpType: 8 })).toBe("edge_firewall");
		expect(bad({}, { priority: 0 })).toBe("edge_firewall");
		expect(bad({}, { priority: 100_000 })).toBe("edge_firewall");
		expect(bad({}, { direction: "sideways" })).toBe("edge_firewall");
		expect(bad({}, { ipSets: ["Bad Name"] })).toBe("edge_firewall");
		expect(bad({}, { direction: "outbound", signedInGroups: [] })).toBe("edge_firewall");
		expect(bad({}, { direction: "outbound", newPerMinute: 10 })).toBe("edge_firewall");
		expect(bad({ action: { type: "block" } }, { newPerMinute: 10 })).toBe("edge_firewall");
		expect(bad({}, { edgeId: "has space" })).toBe("edge_firewall");
		expect(bad({ source: { kind: "geo", countries: ["US"] } })).toBe("edge_firewall_scope");
		expect(bad({ source: { kind: "our_people" } })).toBe("edge_firewall_scope");
		expect(bad({ target: { apps: ["shop"] } })).toBe("edge_firewall_scope");
		expect(bad({ target: { paths: ["/api"] } })).toBe("edge_firewall_scope");
		expect(bad({ enforcedAt: "edge" })).toBe("enforced_at");
		expect(bad({ action: { type: "challenge" } })).toBe("action_threat");
		expect(bad({ source: { kind: "cidr", cidrs: ["::ffff:1.2.3.4"] } })).toBe("cidr");
		expect(bad({ source: { kind: "cidr", cidrs: ["nope"] } })).toBe("cidr");
		expect(bad({}, { protocol: "icmp", icmpType: 8 })).toBe("ok");
		expect(bad({ action: { type: "monitor" } })).toBe("ok");
	});

	it("takes Edge's 128 addresses a rule, while other rules keep their 50", () => {
		const cidrs = Array.from({ length: 100 }, (_, i) => `10.0.${i}.0/24`);
		expect(parseRule({ id: "fw-1", name: "x", threat: { kind: "edge_firewall", direction: "inbound", protocol: "all", priority: 1 }, source: { kind: "cidr", cidrs }, action: { type: "block" } }).ok).toBe(true);
		expect(parseRule({ id: "b-1", name: "x", threat: { kind: "any_request" }, source: { kind: "cidr", cidrs }, action: { type: "block" } }).ok).toBe(false);
		expect(RULE_LIMITS.rules).toBeGreaterThanOrEqual(250 + 500);
	});

	it("keeps the id Edge counts a rule by unique in a set", () => {
		const a = fwRule({ id: "a" } as Partial<SecurityRule>, { edgeId: "sg-1" });
		const b = fwRule({ id: "sg-1" } as Partial<SecurityRule>);
		expect(parseRuleSet(set(a, b))).toMatchObject({ ok: false, index: 1, problem: "duplicate_id" });
		expect(parseRuleSet(set(a, fwRule({ id: "c" } as Partial<SecurityRule>)))).toMatchObject({ ok: true });
	});
});

describe("Edge firewall rules: the policy Edge reads", () => {
	const table: NetworkFirewallSettings = {
		groups: [{ name: "office", description: "", addresses: ["198.51.100.0/24"] }],
		rules: [
			nfw(),
			nfw({ id: "ssh", priority: 20, fromPort: 22, toPort: 22, cidrs: ["203.0.113.7", "2001:db8::/32"], groups: ["office"], description: "SSH" }),
			nfw({ id: "Ping", priority: 30, protocol: "icmp", fromPort: null, toPort: null, icmpType: 8, countries: ["US", "DE"], description: "" }),
			nfw({ id: "vpn", priority: 40, protocol: "udp", fromPort: 51820, toPort: 51830, signedInGroups: ["eng"], newPerMinute: 30, description: "WireGuard" }),
			nfw({ id: "deny-out", direction: "outbound", priority: 5, action: "deny", protocol: "all", fromPort: null, toPort: null, cidrs: ["192.0.2.0/24"], description: "No exfil" }),
		],
	};

	it("the old table parses, so the fixture is what Edge was sent", () => {
		expect(parseNetworkFirewallSettings(table)).toMatchObject({ ok: true });
	});

	it("rules moved into the rule set send Edge the very same section, byte for byte, and the same signature hash", () => {
		const before = edgeNetworkFirewallPolicy(table, null, "inst_a");
		const taken = new Set<string>();
		const moved = table.rules.map((r) => engineRuleOf(r, taken, (d, w) => `${d} ${w}`));
		const parsed = parseRuleSet(set(...moved));
		expect(parsed.ok).toBe(true);
		const after = edgeNetworkFirewallPolicy({ groups: table.groups, rules: [] }, parsed.ok ? parsed.set : null, "inst_a");
		expect(JSON.stringify(after)).toBe(JSON.stringify(before));
		// Moved rules keep Edge's ids (an id the engine cannot use gets an engine id of its own).
		expect(moved.map((r) => (r.threat.kind === "edge_firewall" ? r.threat.edgeId : null))).toEqual(["sg-1", "ssh", "Ping", "vpn", "deny-out"]);
		expect(moved.find((r) => r.name === "inbound ICMP")?.id).toBe("ping");
		// Signed (SHIELD360_EDGE_POLICY_SIGNING, the default): the signed body hash is the same, so Edge applies nothing new.
		const { privateKey, publicKey } = generateKeyPairSync("ed25519");
		const key = { keyId: "k", privateKeyPem: privateKey.export({ format: "pem", type: "pkcs8" }).toString(), publicKeyPem: publicKey.export({ format: "pem", type: "spki" }).toString() };
		const claims = (body: unknown) => JSON.parse(Buffer.from(edgePolicySignatureHeaders(JSON.stringify({ edgeNetworkFirewall: body }), "inst_a", key, new Date(0))[EDGE_POLICY_SIGNATURE_HEADER].split(".")[1], "base64url").toString());
		expect(claims(after).sha256).toBe(claims(before).sha256);
	});

	it("an engine rule reads back as the table rule it was", () => {
		const moved = engineRuleOf(table.rules[1], new Set(), (d, w) => `${d} ${w}`);
		expect(nfwRuleOf(parseRule(moved).ok ? (parseRule(moved) as { rule: SecurityRule }).rule : moved)).toEqual(table.rules[1]);
	});

	it("every address of both families is anywhere: an IP set adds nothing then", () => {
		const r = engineRuleOf(nfw({ cidrs: ["0.0.0.0/0", "::/0"], groups: ["office"] }), new Set(), (d, w) => `${d} ${w}`);
		expect(r.source).toEqual({ kind: "any" });
		expect(r.threat).toMatchObject({ ipSets: [] });
	});

	it("sends a rule only to the instances it names, never a log-only, turned-off or unknown-IP-set rule, and port rules after", () => {
		const scoped = fwRule({ id: "scoped" } as Partial<SecurityRule>, { instances: ["inst_a"] });
		const log = fwRule({ id: "log", action: { type: "monitor" } } as Partial<SecurityRule>);
		const off = fwRule({ id: "off", enabled: false } as Partial<SecurityRule>);
		const unknown = fwRule({ id: "unknown" } as Partial<SecurityRule>, { ipSets: ["missing"] });
		const port = parseRule({ id: "no-rdp", name: "No RDP", threat: { kind: "port", protocol: "tcp", fromPort: 3389 }, action: { type: "block" } });
		const rules = set(scoped, log, off, unknown, (port as { rule: SecurityRule }).rule);
		const ids = (instance: string | null) => ((edgeNetworkFirewallPolicy({ groups: [], rules: [] }, rules, instance)?.inbound ?? []) as { id: string }[]).map((r) => r.id);
		expect(ids("inst_a")).toEqual(["scoped", "re.no-rdp"]);
		expect(ids("inst_b")).toEqual(["re.no-rdp"]);
		expect(ids(null)).toEqual(["re.no-rdp"]);
	});

	it("a rule not moved yet and its moved copy are sent once", () => {
		const moved = engineRuleOf(table.rules[0], new Set(), (d, w) => `${d} ${w}`);
		const section = edgeNetworkFirewallPolicy({ groups: [], rules: [table.rules[0]] }, set(moved));
		expect((section?.inbound as unknown[]).length).toBe(1);
	});
});

describe("Edge firewall rules: where each is in force", () => {
	const coverage: EdgeNetworkCoverage[] = [
		{ instance: "edge-a", id: "inst_a", enforcing: true, ruleIds: ["fw-1"], hits: { "fw-1": 4 } },
		{ instance: "edge-b", id: "inst_b", enforcing: true, ruleIds: [], hits: {} },
	];

	it("enforced where an instance reports it, pending elsewhere, scoped to the instances named", () => {
		const r = compileEdgeFirewall(set(fwRule()), { ...noNetwork(), edgeNetwork: coverage, ipSets: [] })["fw-1"];
		expect(r.status).toBe("enforced");
		expect(r.outputs).toEqual([{ code: "edge_firewall_rule", value: "edge-a" }]);
		expect(r.notes).toEqual(expect.arrayContaining([{ code: "edge_firewall_pending", detail: "edge-b" }]));
		const scoped = compileEdgeFirewall(set(fwRule({}, { instances: ["inst_a"] })), { ...noNetwork(), edgeNetwork: coverage, ipSets: [] })["fw-1"];
		expect(scoped.notes.some((n) => n.code === "edge_firewall_pending")).toBe(false);
	});

	it("says why a rule is not in force: no instance, log only, an unknown IP set", () => {
		const none = compileEdgeFirewall(set(fwRule()), { ...noNetwork(), edgeNetwork: [], ipSets: [] })["fw-1"];
		expect(none).toMatchObject({ status: "not_enforced", notes: [{ code: "edge_firewall_no_instance" }] });
		const log = compileEdgeFirewall(set(fwRule({ action: { type: "monitor" } } as Partial<SecurityRule>)), { ...noNetwork(), edgeNetwork: coverage, ipSets: [] })["fw-1"];
		expect(log).toMatchObject({ status: "not_enforced", notes: [{ code: "edge_firewall_log_only" }] });
		const unknown = compileEdgeFirewall(set(fwRule({}, { ipSets: ["office"] })), { ...noNetwork(), edgeNetwork: coverage, ipSets: [] })["fw-1"];
		expect(unknown).toMatchObject({ status: "not_enforced", notes: [{ code: "edge_firewall_unknown_ip_set", detail: "office" }] });
		// Status: no instance running it is "not installed", and the row says what is needed.
		const all = compileAll(set(fwRule()), { settings: emptyEdgeWaf(), appRoutes: {}, ourPeople: [] }, [], { ...noNetwork(), edgeNetwork: [] });
		expect(all.rules[0].edge.status).toBe("not_applicable");
		expect(all.rules[0].network.status).toBe("not_applicable");
		expect(ruleStatus(set(fwRule()).rules[0], all.rules[0], null, { edgeInstances: 1, raspKnown: true })).toEqual({ status: "not_installed", needs: ["edge_firewall"] });
	});
});

// SHIELD: Edge firewall log rules — sent only to an Edge that reads them (network_firewall.log).
describe("Edge firewall log rules", () => {
	const logRule = fwRule({ id: "log-1", action: { type: "monitor" } } as Partial<SecurityRule>);
	const allow = fwRule();

	it("an older Edge gets no log rule; one that reports the capability gets action log", () => {
		const older = edgeNetworkFirewallPolicy({ groups: [], rules: [] }, set(logRule, allow), "inst_a");
		expect((older?.inbound as { id: string }[]).map((r) => r.id)).toEqual(["fw-1"]);
		const newer = edgeNetworkFirewallPolicy({ groups: [], rules: [] }, set(logRule, allow), "inst_a", true);
		expect(newer?.inbound).toEqual([
			{ id: "log-1", priority: 20, action: "log", protocol: "tcp", fromPort: 22, toPort: 22, cidrs: ["203.0.113.0/24"] },
			{ id: "fw-1", priority: 20, action: "allow", protocol: "tcp", fromPort: 22, toPort: 22, cidrs: ["203.0.113.0/24"] },
		]);
		expect(newer?.version).not.toBe(older?.version);
	});

	it("a set without log rules is the same section, byte for byte, whatever the instance reads", () => {
		const a = edgeNetworkFirewallPolicy({ groups: [], rules: [] }, set(allow), "inst_a");
		const b = edgeNetworkFirewallPolicy({ groups: [], rules: [] }, set(allow), "inst_a", true);
		expect(JSON.stringify(b)).toBe(JSON.stringify(a));
		expect(edgeNetworkFirewallPolicy({ groups: [], rules: [] }, set(logRule), "inst_a")).toBeUndefined();
	});

	it("coverage reads the capability from the heartbeat", () => {
		const report = parseReportedNetworkFirewall({ state: "confirmed", inbound: ["log-1"], outbound: [] });
		const cov = edgeNetworkCoverage([
			{ id: "inst_a", name: "edge-a", status: "active", networkFirewall: report, capabilities: ["network_firewall", "network_firewall.log"] },
			{ id: "inst_b", name: "edge-b", status: "active", networkFirewall: report, capabilities: ["network_firewall"] },
		]);
		expect(cov.map((c) => c.log ?? false)).toEqual([true, false]);
	});

	it("the note names only the instances that cannot log; a log rule in force reports only", () => {
		const coverage: EdgeNetworkCoverage[] = [
			{ instance: "edge-a", id: "inst_a", enforcing: true, ruleIds: ["log-1"], log: true },
			{ instance: "edge-b", id: "inst_b", enforcing: true, ruleIds: [] },
		];
		const r = compileEdgeFirewall(set(logRule), { ...noNetwork(), edgeNetwork: coverage, ipSets: [] })["log-1"];
		expect(r.status).toBe("report_only");
		expect(r.outputs).toEqual([{ code: "edge_firewall_rule", value: "edge-a" }]);
		expect(r.notes).toEqual(expect.arrayContaining([{ code: "edge_firewall_log_only", detail: "edge-b" }]));
		expect(r.notes.some((n) => n.code === "edge_firewall_pending")).toBe(false);
		const allNew = compileEdgeFirewall(set(logRule), { ...noNetwork(), edgeNetwork: [coverage[0]], ipSets: [] })["log-1"];
		expect(allNew.notes.some((n) => n.code === "edge_firewall_log_only")).toBe(false);
		const allOld = compileEdgeFirewall(set(logRule), { ...noNetwork(), edgeNetwork: [coverage[1]], ipSets: [] })["log-1"];
		expect(allOld).toMatchObject({ status: "not_enforced", notes: [{ code: "edge_firewall_log_only", detail: "edge-b" }] });
	});
});
