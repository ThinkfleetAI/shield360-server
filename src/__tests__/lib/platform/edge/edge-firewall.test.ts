/**
 * @jest-environment node
 */
import { edgeAcceptsCidr, edgeCoverage, listenerForEdge, parseFirewallSettings, parseReportedFirewall, parseUpstream, readStoredFirewall, type FirewallListener } from "@/lib/platform/edge/firewall";
import { edgeFirewallPolicy, networkRulesForEdge } from "@/lib/platform/edge/firewall-policy";
import { compileAll, compileNetwork, noNetwork } from "@/lib/security/rules/compile";
import { parseRule, type SecurityRule, type SecurityRuleSet } from "@/lib/security/rules/model";
import { ruleStatus } from "@/lib/security/rules/status";
import { emptyEdgeWaf } from "@/lib/platform/edge/waf-settings";

// SHIELD: Edge firewall — the console's listeners, the edgeFirewall policy
// section, what Edge reports, and Edge as an enforcer of the network layer.

const listener = (over: Partial<FirewallListener> = {}): FirewallListener => ({ name: "ssh", protocol: "tcp", port: 22, bind: "", upstream: "10.0.1.20:22", failure: "closed", allowFrom: [], idleMinutes: null, maxHours: null, ...over });

describe("console listeners", () => {
	it("parse strictly and refuse what Edge would refuse", () => {
		expect(parseFirewallSettings({ listeners: [listener()] })).toEqual({ ok: true, settings: { listeners: [listener()] } });
		const problem = (l: unknown, extra: Record<string, unknown> = {}) => {
			const p = parseFirewallSettings({ listeners: [l], ...extra });
			return p.ok ? "ok" : p.problem;
		};
		expect(problem(listener(), { extra: 1 })).toBe("shape");
		expect(problem({ ...listener(), tls: {} })).toBe("shape"); // TLS is set in edge.yaml only
		expect(problem({ ...listener(), platformRules: "ignore" })).toBe("shape");
		expect(problem(listener({ name: "SSH" }))).toBe("name");
		expect(problem(listener({ protocol: "sctp" as "tcp" }))).toBe("protocol");
		expect(problem(listener({ port: 0 }))).toBe("port");
		expect(problem(listener({ port: 22.5 }))).toBe("port");
		expect(problem(listener({ bind: "localhost" }))).toBe("bind");
		expect(problem(listener({ upstream: "db.internal:5432" }))).toBe("upstream"); // never a host name
		expect(problem(listener({ upstream: "10.0.0.1" }))).toBe("upstream");
		expect(problem(listener({ upstream: "0.0.0.0:22" }))).toBe("upstream");
		expect(problem(listener({ upstream: "[2001:db8::5]:22" }))).toBe("ok");
		expect(problem(listener({ failure: "maybe" as "open" }))).toBe("failure");
		expect(problem(listener({ allowFrom: ["10.0.0.0/33"] }))).toBe("allow_from");
		expect(problem(listener({ allowFrom: ["fe80::1%eth0"] }))).toBe("allow_from");
		expect(problem(listener({ allowFrom: ["::ffff:10.0.0.0/104"] }))).toBe("allow_from");
		expect(problem(listener({ idleMinutes: 0 }))).toBe("idle");
		expect(problem(listener({ maxHours: 1000 }))).toBe("max");
		const two = (b: Partial<FirewallListener>) => {
			const p = parseFirewallSettings({ listeners: [listener(), listener(b)] });
			return p.ok ? "ok" : `${p.problem}@${p.index}`;
		};
		expect(two({})).toBe("name_taken@1");
		expect(two({ name: "ssh2" })).toBe("port_taken@1");
		expect(two({ name: "dns", protocol: "udp" })).toBe("ok");
		expect(parseFirewallSettings({ listeners: Array.from({ length: 33 }, (_, i) => listener({ name: `l${i}`, port: 1000 + i })) })).toEqual({ ok: false, problem: "too_many" });
		expect(readStoredFirewall({ listeners: [{ junk: true }] })).toEqual({ listeners: [] });
	});

	it("go to Edge in its wire format", () => {
		expect(listenerForEdge(listener({ allowFrom: ["203.0.113.0/24"], idleMinutes: 5, maxHours: 2 }))).toEqual({
			name: "ssh",
			protocol: "tcp",
			listen: ":22",
			upstream: "10.0.1.20:22",
			failure: "closed",
			rules: [{ name: "console-allow", action: "allow", sources: ["203.0.113.0/24"] }],
			timeouts: { idle: 300, maxDuration: 7200 },
		});
		expect(listenerForEdge(listener({ bind: "2001:db8::1" })).listen).toBe("[2001:db8::1]:22");
		expect(listenerForEdge(listener()).rules).toBeUndefined(); // nobody but port rules and edge.yaml
	});

	it("read upstreams and ranges as Edge does", () => {
		expect(parseUpstream("10.0.0.5:5432")).toEqual({ host: "10.0.0.5", port: 5432 });
		expect(parseUpstream("[::1]:22")).toEqual({ host: "::1", port: 22 });
		expect(parseUpstream("[10.0.0.1]:22")).toBeNull();
		expect(parseUpstream("10.0.0.5:070")).toBeNull();
		expect(edgeAcceptsCidr(" 10.0.0.0/8")).toBe(false);
		expect(edgeAcceptsCidr("2001:db8::/32")).toBe(true);
	});
});

const rule = (raw: Record<string, unknown>): SecurityRule => {
	const p = parseRule({ name: String(raw.id), ...raw });
	if (!p.ok) throw new Error(`${String(raw.id)}: ${p.problem}`);
	return p.rule;
};
const set = (...rules: SecurityRule[]): SecurityRuleSet => ({ rules, groups: { packs: {}, crawlerVerify: null } });
const ssh = { kind: "port", protocol: "tcp", fromPort: 22 };
const office = rule({ id: "ssh-office", threat: ssh, source: { kind: "cidr", cidrs: ["198.51.100.0/24"] }, action: { type: "allow" } });
const rest = rule({ id: "ssh-rest", threat: ssh, action: { type: "block" } });
const partial = rule({ id: "ssh-bad", threat: ssh, source: { kind: "cidr", cidrs: ["192.0.2.0/24"] }, action: { type: "block" } });
const httpRule = rule({ id: "sqli", threat: { kind: "attack", category: "sql_injection" }, action: { type: "block" } });

describe("the edgeFirewall section", () => {
	it("carries the port rules in order and the console listeners, versioned by content", () => {
		const s = set(partial, office, httpRule, rest);
		expect(networkRulesForEdge(s).rules).toEqual([
			{ id: "ssh-bad", action: "block", protocol: "tcp", fromPort: 22, toPort: 22, sources: ["192.0.2.0/24"] },
			{ id: "ssh-office", action: "allow", protocol: "tcp", fromPort: 22, toPort: 22, sources: ["198.51.100.0/24"] },
			{ id: "ssh-rest", action: "block", protocol: "tcp", fromPort: 22, toPort: 22 },
		]);
		const a = edgeFirewallPolicy({ listeners: [listener()] }, s)!;
		expect(a.version).toMatch(/^[0-9a-f]{16}$/);
		expect((a.listeners as unknown[]).length).toBe(1);
		expect(edgeFirewallPolicy({ listeners: [listener()] }, s)!.version).toBe(a.version);
		expect(edgeFirewallPolicy({ listeners: [] }, set(partial, office))!.version).not.toBe(a.version);
		expect(edgeFirewallPolicy({ listeners: [] }, set(httpRule))).toBeUndefined();
		expect(edgeFirewallPolicy({ listeners: [] }, null)).toBeUndefined();
	});

	it("leaves out disabled rules", () => {
		const off = { ...office, enabled: false };
		expect(networkRulesForEdge(set(off)).rules).toEqual([]);
	});
});

const report = {
	version: "abc",
	listeners: [{ name: "ssh", protocol: "tcp", port: 22, origin: "file", state: "listening", failure: "closed", rules: 3, consoleRules: true, networkRules: ["ssh-office", "ssh-bad"], identity: false, tls: false, active: 2, accepted: 10, refused: 4 }],
	issues: ["Listener db could not open TCP :5432 (address already in use)."],
};

describe("what Edge reports", () => {
	it("is parsed strictly, and a bad section is dropped", () => {
		const r = parseReportedFirewall(report)!;
		expect(r.listeners[0]).toMatchObject({ name: "ssh", state: "listening", networkRules: ["ssh-office", "ssh-bad"], unchecked: 0 });
		expect(r.issues).toHaveLength(1);
		expect(parseReportedFirewall({ ...report, listeners: [{ ...report.listeners[0], name: "Bad!" }] })).toBeNull();
		expect(parseReportedFirewall({ ...report, listeners: [{ ...report.listeners[0], active: -1 }] })).toBeNull();
		expect(parseReportedFirewall({ ...report, listeners: [{ ...report.listeners[0], networkRules: ["<script>"] }] })).toBeNull();
		expect(parseReportedFirewall("x")).toBeNull();
		// Sign-in binding: reported as sent, anything else is no binding.
		expect(parseReportedFirewall({ ...report, listeners: [{ ...report.listeners[0], binding: "shared_ip" }] })!.listeners[0].binding).toBe("shared_ip");
		expect(parseReportedFirewall({ ...report, listeners: [{ ...report.listeners[0], binding: "trust-me" }] })!.listeners[0].binding).toBe("");
	});
});

describe("Edge as a network-layer enforcer", () => {
	const coverage = (over: Partial<(typeof report.listeners)[number]> = {}) =>
		edgeCoverage([{ name: "edge-1", status: "active", firewall: parseReportedFirewall({ ...report, listeners: [{ ...report.listeners[0], ...over }] }) }]);

	it("says a port rule is enforced by Edge on the listener that applied it, with no cloud connector", () => {
		const n = compileNetwork(set(partial, office, rest), { ...noNetwork(), edge: coverage() });
		expect(n.results["ssh-office"].status).toBe("enforced");
		expect(n.results["ssh-office"].outputs).toContainEqual({ code: "network_edge_listener", value: "ssh:22 (edge-1)" });
		expect(n.results["ssh-office"].notes.map((x) => x.code)).toEqual(["network_edge_enforced"]);
		// A partial deny a security group cannot express, Edge can.
		expect(n.results["ssh-bad"].status).toBe("enforced");
		// ssh-rest is not in the listener's report yet: pending, and not claimed.
		expect(n.results["ssh-rest"].status).toBe("not_enforced");
		expect(n.results["ssh-rest"].notes.map((x) => x.code)).toEqual(expect.arrayContaining(["network_edge_pending", "network_no_connector"]));
	});

	it("claims nothing for a listener that is not open, or an instance that is not active", () => {
		const down = compileNetwork(set(office), { ...noNetwork(), edge: coverage({ state: "error" }) });
		expect(down.results["ssh-office"].status).toBe("not_enforced");
		expect(down.results["ssh-office"].notes.map((x) => x.code)).toEqual(expect.arrayContaining(["network_edge_down", "network_no_connector"]));
		const stale = edgeCoverage([{ name: "edge-1", status: "stale", firewall: parseReportedFirewall(report) }]);
		expect(stale).toEqual([]);
		const other = compileNetwork(set(office), { ...noNetwork(), edge: coverage({ port: 2222 }) });
		expect(other.results["ssh-office"].status).toBe("not_enforced");
	});

	it("sets the row status: enforced by Edge alone is enforced, not 'not installed'", () => {
		const s = set(office);
		const all = compileAll(s, { settings: emptyEdgeWaf(), appRoutes: {}, ourPeople: [] }, [], { ...noNetwork(), edge: coverage() });
		expect(ruleStatus(office, all.rules[0], null, { edgeInstances: 1, raspKnown: false })).toEqual({ status: "enforced", needs: [] });
		const none = compileAll(s, { settings: emptyEdgeWaf(), appRoutes: {}, ourPeople: [] }, [], noNetwork());
		expect(ruleStatus(office, none.rules[0], null, { edgeInstances: 1, raspKnown: false })).toEqual({ status: "not_installed", needs: ["network"] });
	});

	it("keeps HTTP rules out of the network layer", () => {
		const n = compileNetwork(set(httpRule), { ...noNetwork(), edge: coverage() });
		expect(n.results.sqli.status).toBe("not_applicable");
	});
});
