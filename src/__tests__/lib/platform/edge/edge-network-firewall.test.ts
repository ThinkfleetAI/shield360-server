/**
 * @jest-environment node
 */
import { edgeNetworkCoverage, edgeNetworkFirewallPolicy, hitsByRule, newNfwRule, parseNetworkFirewallSettings, parseReportedNetworkFirewall, readStoredNetworkFirewall, ruleForEdge, type NfwRule } from "@/lib/platform/edge/network-firewall";
import { compileNetwork, noNetwork } from "@/lib/security/rules/compile";
import { parseRule, type SecurityRule, type SecurityRuleSet } from "@/lib/security/rules/model";

// SHIELD: Edge network firewall — security-group style rules, the
// edgeNetworkFirewall policy section, what Edge reports, and Edge's packet
// firewall as an enforcer of the network layer.

const r = (over: Partial<NfwRule> = {}): NfwRule => ({ id: "sg-1", direction: "inbound", priority: 10, action: "allow", protocol: "tcp", fromPort: 443, toPort: 443, icmpType: null, cidrs: [], groups: [], countries: [], signedInGroups: null, newPerMinute: null, description: "HTTPS", ...over });
const web = { name: "web", description: "", addresses: ["10.1.0.0/24", "2001:db8:1::/64"] };

describe("console rules", () => {
	it("parse strictly and refuse what Edge would refuse", () => {
		expect(parseNetworkFirewallSettings({ groups: [web], rules: [r({ groups: ["web"] })] })).toEqual({ ok: true, settings: { groups: [web], rules: [r({ groups: ["web"] })] } });
		const problem = (rule: unknown, extra: Record<string, unknown> = {}) => {
			const p = parseNetworkFirewallSettings({ groups: [web], rules: [rule], ...extra });
			return p.ok ? "ok" : p.problem;
		};
		expect(problem(r(), { extra: 1 })).toBe("shape");
		expect(problem({ ...r(), surprise: true })).toBe("shape");
		expect(problem(r({ id: "a b" }))).toBe("id");
		expect(problem(r({ direction: "sideways" as "inbound" }))).toBe("direction");
		expect(problem(r({ priority: 0 }))).toBe("priority");
		expect(problem(r({ action: "reject" as "deny" }))).toBe("action");
		expect(problem(r({ protocol: "sctp" as "tcp" }))).toBe("protocol");
		expect(problem(r({ fromPort: 500, toPort: 400 }))).toBe("ports");
		expect(problem(r({ protocol: "icmp", fromPort: 1, toPort: 1 }))).toBe("ports");
		expect(problem(r({ protocol: "icmp", fromPort: null, toPort: null, icmpType: 8 }))).toBe("ok");
		expect(problem(r({ icmpType: 8 }))).toBe("icmp_type");
		expect(problem(r({ cidrs: ["10.0.0.0/33"] }))).toBe("cidrs");
		expect(problem(r({ cidrs: ["fe80::1%eth0"] }))).toBe("cidrs");
		expect(problem(r({ groups: ["missing"] }))).toBe("groups");
		expect(problem(r({ countries: ["usa"] }))).toBe("countries");
		expect(problem(r({ direction: "outbound", signedInGroups: [] }))).toBe("signed_in");
		expect(problem(r({ action: "deny", newPerMinute: 10 }))).toBe("limit");
		expect(problem(r({ description: "a\nb" }))).toBe("description");
		expect(problem(r({ fromPort: null, toPort: null }))).toBe("ok"); // every port
		const two = parseNetworkFirewallSettings({ rules: [r(), r()] });
		expect(two).toEqual({ ok: false, problem: "id_taken", index: 1 });
		expect(parseNetworkFirewallSettings({ groups: [web, web] })).toEqual({ ok: false, problem: "group_taken", index: 1 });
		expect(readStoredNetworkFirewall({ rules: [{ junk: true }] })).toEqual({ groups: [], rules: [] });
	});

	it("new rules get a free id and the next priority in their direction", () => {
		const n = newNfwRule("inbound", [r(), r({ id: "sg-2", priority: 40 })]);
		expect(n.id).toBe("sg-3");
		expect(n.priority).toBe(50);
	});

	it("go to Edge in its wire format", () => {
		expect(ruleForEdge(r({ cidrs: ["203.0.113.0/24"], groups: ["web"], signedInGroups: ["admins"], newPerMinute: 30, countries: ["US"] }))).toEqual({
			id: "sg-1",
			priority: 10,
			action: "allow",
			protocol: "tcp",
			fromPort: 443,
			toPort: 443,
			description: "HTTPS",
			cidrs: ["203.0.113.0/24"],
			groups: ["web"],
			countries: ["US"],
			identity: { groups: ["admins"] },
			limits: { newPerMinute: 30 },
		});
		expect(ruleForEdge(r({ signedInGroups: [] })).identity).toEqual({});
		expect(ruleForEdge(r({ protocol: "all", fromPort: null, toPort: null }))).not.toHaveProperty("fromPort");
	});
});

const rule = (raw: Record<string, unknown>): SecurityRule => {
	const p = parseRule({ name: String(raw.id), ...raw });
	if (!p.ok) throw new Error(`${String(raw.id)}: ${p.problem}`);
	return p.rule;
};
const set = (...rules: SecurityRule[]): SecurityRuleSet => ({ rules, groups: { packs: {}, crawlerVerify: null } });
const rdp = rule({ id: "no-rdp", threat: { kind: "port", protocol: "tcp", fromPort: 3389 }, action: { type: "block" } });
const office = rule({ id: "ssh-office", threat: { kind: "port", protocol: "tcp", fromPort: 22 }, source: { kind: "cidr", cidrs: ["198.51.100.0/24"] }, action: { type: "allow" } });

describe("the edgeNetworkFirewall section", () => {
	it("carries the table, then the rules engine's port rules, versioned by content", () => {
		const s = edgeNetworkFirewallPolicy({ groups: [web], rules: [r(), r({ id: "out-smtp", direction: "outbound", action: "deny", fromPort: 25, toPort: 25 })] }, set(rdp, office))!;
		expect(s.version).toMatch(/^[0-9a-f]{16}$/);
		expect(s.groups).toEqual([{ name: "web", addresses: web.addresses }]);
		expect((s.inbound as { id: string; priority: number; action: string }[]).map((x) => [x.id, x.action])).toEqual([
			["sg-1", "allow"],
			["re.no-rdp", "deny"],
			["re.ssh-office", "allow"],
		]);
		expect((s.inbound as { priority: number }[])[1].priority).toBeGreaterThan(99_999);
		expect((s.outbound as unknown[]).length).toBe(1);
		expect(edgeNetworkFirewallPolicy({ groups: [web], rules: [] }, null)).toBeUndefined();
		expect(edgeNetworkFirewallPolicy({ groups: [], rules: [r()] }, null)!.version).not.toBe(s.version);
	});
});

const report = { state: "confirmed", mode: "host", version: "v1", defaultInbound: "deny", defaultOutbound: "allow", failure: "closed", inbound: ["sg-1", "re.no-rdp"], outbound: [], hits: [{ id: "sg-1", packets: 12, bytes: 900 }], blocked: 3, quarantined: 1, issues: ["Rule geo matches countries or networks, but this Edge has no geo database loaded."] };

describe("what Edge reports", () => {
	it("is parsed strictly, and a bad section is dropped", () => {
		expect(parseReportedNetworkFirewall(report)).toMatchObject({ state: "confirmed", inbound: ["sg-1", "re.no-rdp"], blocked: 3 });
		expect(parseReportedNetworkFirewall({ ...report, state: "weird" })).toBeNull();
		expect(parseReportedNetworkFirewall({ ...report, inbound: ["<script>"] })).toBeNull();
		expect(parseReportedNetworkFirewall({ ...report, hits: [{ id: "sg-1", packets: -1, bytes: 0 }] })).toBeNull();
		expect(hitsByRule([{ networkFirewall: parseReportedNetworkFirewall(report) }, { networkFirewall: parseReportedNetworkFirewall(report) }])).toEqual({ "sg-1": 24 });
	});

	it("makes Edge an enforcer of port rules it has in force, and says where it is not yet", () => {
		const cov = edgeNetworkCoverage([
			{ name: "edge-1", status: "active", networkFirewall: parseReportedNetworkFirewall(report) },
			{ name: "edge-old", status: "stale", networkFirewall: parseReportedNetworkFirewall(report) },
		]);
		expect(cov).toEqual([{ instance: "edge-1", enforcing: true, ruleIds: ["sg-1", "re.no-rdp"], hits: { "sg-1": 12 } }]);
		const n = compileNetwork(set(rdp, office), { ...noNetwork(), edgeNetwork: cov });
		expect(n.results["no-rdp"].status).toBe("enforced");
		expect(n.results["no-rdp"].outputs).toContainEqual({ code: "network_edge_packet", value: "edge-1" });
		expect(n.results["ssh-office"].status).toBe("not_enforced");
		expect(n.results["ssh-office"].notes.map((x) => x.code)).toContain("network_edge_packet_pending");
		const rolledBack = edgeNetworkCoverage([{ name: "edge-1", status: "active", networkFirewall: parseReportedNetworkFirewall({ ...report, state: "rolled_back" }) }]);
		expect(compileNetwork(set(rdp), { ...noNetwork(), edgeNetwork: rolledBack }).results["no-rdp"].status).toBe("not_enforced");
	});
});
