/**
 * @jest-environment node
 */
import { emptyEdgeWaf } from "@/lib/platform/edge/waf-settings";
import { cloudFirewallFor, setCloudFirewallResolver } from "@/lib/platform/connectors/cloud-firewall/registry";
import { engineDescription, planSecurityGroupChanges, type CloudFirewallConnector, type SecurityGroupState } from "@/lib/platform/connectors/cloud-firewall/types";
import { compileAll, compileEdge, compileNetwork, compileRaspForApp, noNetwork, type RaspAppContext } from "@/lib/security/rules/compile";
import { parseRule, type SecurityRule, type SecurityRuleSet } from "@/lib/security/rules/model";

// SHIELD: network layer — port rules, enforced by the cloud firewall alone.

const rule = (raw: Record<string, unknown>): SecurityRule => {
	const p = parseRule({ name: String(raw.id), ...raw });
	if (!p.ok) throw new Error(`${String(raw.id)}: ${p.problem}`);
	return p.rule;
};
const set = (...rules: SecurityRule[]): SecurityRuleSet => ({ rules, groups: { packs: {}, crawlerVerify: null } });
const ssh = { kind: "port", protocol: "tcp", fromPort: 22 };
const app: RaspAppContext = { app: "orders", mode: "block", attacks: {}, enabled: true, killSwitch: false, active: true };
const aws = { connector: { provider: "aws" as const }, groups: [] as SecurityGroupState[] };
const codes = (r: { notes: { code: string }[] }) => r.notes.map((n) => n.code);

// The owner's example: allow port 22 for my range, block it for everyone else.
const mine = rule({ id: "ssh-office", threat: ssh, source: { kind: "cidr", cidrs: ["198.51.100.0/24", "2001:db8::/48"] }, action: { type: "allow" } });
const rest = rule({ id: "ssh-rest", threat: ssh, action: { type: "block" } });

describe("port rules in the model", () => {
	it("take TCP or UDP and a port or range, anyone or ranges, and allow or block only", () => {
		expect(mine.threat).toEqual({ kind: "port", protocol: "tcp", fromPort: 22, toPort: 22 });
		const bad = (raw: Record<string, unknown>) => {
			const p = parseRule({ id: "x", name: "x", action: { type: "block" }, ...raw });
			return p.ok ? "ok" : p.problem;
		};
		expect(bad({ threat: { kind: "port", protocol: "icmp", fromPort: 22 } })).toBe("port");
		expect(bad({ threat: { kind: "port", protocol: "tcp", fromPort: 0 } })).toBe("port");
		expect(bad({ threat: { kind: "port", protocol: "tcp", fromPort: 9000, toPort: 8000 } })).toBe("port");
		expect(bad({ threat: { kind: "port", protocol: "udp", fromPort: 8000, toPort: 8100 } })).toBe("ok");
		expect(bad({ threat: ssh, source: { kind: "geo", countries: ["RU"] } })).toBe("port_scope");
		expect(bad({ threat: ssh, target: { paths: ["/x"] } })).toBe("port_scope");
		expect(bad({ threat: ssh, target: { apps: ["orders"] } })).toBe("port_scope");
		expect(bad({ threat: ssh, enforcedAt: "edge" })).toBe("enforced_at");
		expect(bad({ threat: ssh, action: { type: "monitor" } })).toBe("action_threat");
	});
});

describe("the network layer", () => {
	it("is the only layer a port rule reaches: Edge and RASP leave it alone", () => {
		const s = set(mine, rest);
		const edge = compileEdge(s, { settings: emptyEdgeWaf(), appRoutes: {}, ourPeople: [] });
		expect(edge.results["ssh-rest"]).toEqual({ layer: "edge", status: "not_applicable", notes: [], outputs: [] });
		expect(edge.edge.deny).toEqual([]);
		const rasp = compileRaspForApp(s, app);
		expect(rasp.results["ssh-rest"].status).toBe("not_applicable");
		expect(rasp.rasp).toEqual({ attacks: {}, customRules: [], settingChanges: [] });
	});

	it("allow my ranges, block everyone else: ingress for my ranges only, and the block holds by having none", () => {
		const n = compileNetwork(set(mine, rest), aws);
		expect(n.ingress).toEqual([
			{ protocol: "tcp", fromPort: 22, toPort: 22, cidr: "198.51.100.0/24", description: engineDescription("ssh-office") },
			{ protocol: "tcp", fromPort: 22, toPort: 22, cidr: "2001:db8::/48", description: engineDescription("ssh-office") },
		]);
		expect(n.results["ssh-office"].status).toBe("enforced");
		expect(n.results["ssh-rest"].status).toBe("enforced");
	});

	it("an allow below a block from anywhere is shadowed (first match wins)", () => {
		const n = compileNetwork(set(rest, mine), aws);
		expect(n.ingress).toEqual([]);
		expect(codes(n.results["ssh-office"])).toEqual(["shadowed"]);
	});

	it("says what a security group cannot do: block only some sources", () => {
		const n = compileNetwork(set(rule({ id: "b", threat: ssh, source: { kind: "cidr", cidrs: ["203.0.113.0/24"] }, action: { type: "block" } })), aws);
		expect(n.results.b.status).toBe("not_enforced");
		expect(codes(n.results.b)).toEqual(["network_sg_no_deny"]);
	});

	it("a block is not enforced while a rule written outside Shield360 opens the port, and says which group", () => {
		const groups: SecurityGroupState[] = [{ id: "sg-1", name: "web", ingress: [{ protocol: "tcp", fromPort: 0, toPort: 1024, cidr: "0.0.0.0/0", description: "legacy" }] }];
		const n = compileNetwork(set(rest), { connector: { provider: "aws" }, groups });
		expect(n.results["ssh-rest"].status).toBe("not_enforced");
		expect(n.results["ssh-rest"].notes).toEqual([{ code: "network_existing_opens", detail: "sg-1" }]);
		// Groups not read: enforced by having no ingress, and it says what that relies on.
		expect(codes(compileNetwork(set(rest), { connector: { provider: "aws" }, groups: null }).results["ssh-rest"])).toEqual(["network_implicit_deny"]);
	});

	it("without a connector nothing is enforced, every port rule says so, and the dry run still has its ingress", () => {
		const n = compileNetwork(set(mine, rest), noNetwork());
		for (const id of ["ssh-office", "ssh-rest"]) {
			expect(n.results[id].status).toBe("not_enforced");
			expect(codes(n.results[id])).toContain("network_no_connector");
		}
		expect(n.ingress).toHaveLength(2);
		const all = compileAll(set(mine, rest), { settings: emptyEdgeWaf(), appRoutes: {}, ourPeople: [] }, [app]);
		expect(all.rules.map((r) => r.network.status)).toEqual(["not_enforced", "not_enforced"]);
		expect(all.network).toHaveLength(2);
	});

	it("an HTTP rule never reaches the network layer", () => {
		const sqli = rule({ id: "sqli", threat: { kind: "attack", category: "sql_injection" }, action: { type: "block" } });
		expect(compileNetwork(set(sqli), aws).results.sqli.status).toBe("not_applicable");
	});

	it("keeps within AWS's 60 inbound rules per group", () => {
		const cidrs = Array.from({ length: 50 }, (_, i) => `10.${i}.0.0/16`);
		const a = rule({ id: "a", threat: ssh, source: { kind: "cidr", cidrs }, action: { type: "allow" } });
		const b = rule({ id: "b", threat: { kind: "port", protocol: "tcp", fromPort: 443 }, source: { kind: "cidr", cidrs: cidrs.slice(0, 20) }, action: { type: "allow" } });
		const n = compileNetwork(set(a, b), aws);
		expect(n.ingress).toHaveLength(50);
		expect(codes(n.results.b)).toEqual(["network_full"]);
	});
});

describe("dry run", () => {
	it("adds what is missing, revokes only what Shield360 wrote, and never touches anyone else's rules", () => {
		const desired = compileNetwork(set(mine, rest), aws).ingress;
		const groups: SecurityGroupState[] = [
			{
				id: "sg-1",
				name: "bastion",
				ingress: [
					desired[0],
					{ protocol: "tcp", fromPort: 22, toPort: 22, cidr: "192.0.2.0/24", description: engineDescription("old-rule") },
					{ protocol: "tcp", fromPort: 443, toPort: 443, cidr: "0.0.0.0/0", description: "https (by hand)" },
				],
			},
			{ id: "sg-2", name: "done", ingress: desired },
		];
		expect(planSecurityGroupChanges(desired, groups)).toEqual([{ groupId: "sg-1", add: [desired[1]], remove: [groups[0].ingress[1]] }]);
	});
});

describe("connector registry", () => {
	afterEach(() => setCloudFirewallResolver(null));

	it("resolves to none until a connector is attached, and a mocked one is described, never applied", async () => {
		expect(await cloudFirewallFor("db_a")).toBeNull();
		const apply = jest.fn();
		const mock: CloudFirewallConnector = {
			provider: "aws",
			binding: { provider: "aws", accountId: "111122223333", region: "eu-west-1", securityGroupIds: ["sg-1"] },
			describe: jest.fn(async () => [{ id: "sg-1", name: "bastion", ingress: [] }]),
			apply,
		};
		setCloudFirewallResolver(async (db) => (db === "db_a" ? mock : null));
		expect(await cloudFirewallFor("db_a")).toBe(mock);
		expect(await cloudFirewallFor("db_b")).toBeNull();
		const groups = await mock.describe();
		expect(planSecurityGroupChanges(compileNetwork(set(mine), { connector: { provider: "aws" }, groups }).ingress, groups)[0].add).toHaveLength(2);
		expect(apply).not.toHaveBeenCalled();
	});
});
