/**
 * @jest-environment node
 *
 * SHIELD: external firewalls — the shared model and the planner.
 *
 *   - Input: every provider's fields are checked; secrets required on create,
 *     optional (kept) on update; the provider cannot change; ids validated.
 *   - Paths can never carry a quote or backslash into a provider expression.
 *   - What each provider cannot enforce is reported, never approximated.
 *   - The planner only ever removes Shield360-owned rules with a valid key.
 *   - Setup snippets are valid JSON with the external id in the trust policy.
 */
import { CAPABILITIES, issuesFor, isPath, parseFirewallInput, unsupportedBy, type ExternalFirewallView } from "@/lib/platform/external-firewalls/model";
import { asCidr, entryKey, freePriorities, ownedKey, planEntries } from "@/lib/platform/external-firewalls/planner";
import { awsPermissionPolicy, awsTrustPolicy, azureCustomRole } from "@/lib/platform/external-firewalls/setup";
import type { RemoteRule } from "@/lib/platform/external-firewalls/connectors/types";

const ZONE = "0123456789abcdef0123456789abcdef";
const TOKEN = "cf_token_fixture_0123456789abcdef";

describe("parseFirewallInput", () => {
	it("accepts a Cloudflare firewall and requires its token on create", () => {
		const ok = parseFirewallInput({ name: " Edge ", provider: "cloudflare", config: { zoneId: ZONE }, secret: TOKEN, environmentIds: ["db_a", "db_a"] });
		expect(ok).toEqual({ ok: true, value: { name: "Edge", provider: "cloudflare", config: { zoneId: ZONE }, secret: TOKEN, environmentIds: ["db_a"], enabled: true } });
		expect(parseFirewallInput({ name: "Edge", provider: "cloudflare", config: { zoneId: ZONE } })).toEqual({ ok: false, error: { field: "apiToken", problem: "missing" } });
		expect(parseFirewallInput({ name: "Edge", provider: "cloudflare", config: { zoneId: "nope" }, secret: TOKEN })).toEqual({ ok: false, error: { field: "zoneId", problem: "invalid" } });
	});

	it("keeps the stored secret on update and refuses a provider change", () => {
		expect(parseFirewallInput({ name: "Edge", config: { zoneId: ZONE } }, { provider: "cloudflare", hasSecret: true }).ok).toBe(true);
		expect(parseFirewallInput({ name: "Edge", provider: "aws_waf", config: {} }, { provider: "cloudflare", hasSecret: true })).toEqual({ ok: false, error: { field: "provider", problem: "invalid" } });
	});

	it("checks AWS fields and pins CloudFront to us-east-1; AWS needs no secret", () => {
		const r = parseFirewallInput({
			name: "WAF",
			provider: "aws_waf",
			config: { region: "eu-west-1", roleArn: "arn:aws:iam::123456789012:role/Shield360Firewall", scope: "CLOUDFRONT", webAclName: "main", webAclId: "a1b2c3d4-0000-1111-2222-333344445555", priorityBase: 5 },
		});
		expect(r.ok && r.value.config).toEqual({ region: "us-east-1", roleArn: "arn:aws:iam::123456789012:role/Shield360Firewall", scope: "CLOUDFRONT", webAclName: "main", webAclId: "a1b2c3d4-0000-1111-2222-333344445555", priorityBase: 5 });
		expect(parseFirewallInput({ name: "WAF", provider: "aws_waf", config: { region: "eu-west-1", roleArn: "not-an-arn", scope: "REGIONAL", webAclName: "a", webAclId: "b" } })).toEqual({ ok: false, error: { field: "roleArn", problem: "invalid" } });
		expect(parseFirewallInput({ name: "SG", provider: "aws_security_group", config: { region: "us-east-1", roleArn: "arn:aws:iam::123456789012:role/r", securityGroupIds: ["sg-0123456789abcdef0", "bad"] } })).toEqual({
			ok: false,
			error: { field: "securityGroupIds", problem: "invalid" },
		});
	});

	it("checks the GCP key's shape and refuses bad environment ids and bodies", () => {
		const base = { name: "Armor", provider: "gcp_cloud_armor", config: { projectId: "my-project-1", policyName: "edge-policy" } };
		expect(parseFirewallInput({ ...base, secret: "{}" })).toEqual({ ok: false, error: { field: "serviceAccountKey", problem: "invalid" } });
		expect(parseFirewallInput({ ...base, secret: JSON.stringify({ type: "service_account", client_email: "a@b", private_key: "k" }) }).ok).toBe(true);
		expect(parseFirewallInput({ ...base, secret: JSON.stringify({ type: "service_account", client_email: "a@b", private_key: "k" }), environmentIds: ["../x"] })).toEqual({ ok: false, error: { field: "environmentIds", problem: "invalid" } });
		expect(parseFirewallInput([])).toEqual({ ok: false, error: { field: "body", problem: "invalid" } });
		expect(parseFirewallInput({ name: "<script>", provider: "cloudflare" })).toEqual({ ok: false, error: { field: "name", problem: "invalid" } });
	});
});

describe("paths and capabilities", () => {
	it("refuses anything that could break out of an expression", () => {
		expect(isPath("/login")).toBe(true);
		expect(isPath("/api/v1/*")).toBe(true);
		for (const bad of ['/a"', "/a'", "/a\\b", "/a b", "login", "/a\n", "/" + "a".repeat(300)]) expect(isPath(bad)).toBe(false);
	});

	it("says what a provider cannot enforce", () => {
		const ip = { kind: "ip" as const, value: "203.0.113.7" };
		expect(unsupportedBy("aws_security_group", { actor: ip, action: "block", paths: [] })).toBe("actor");
		expect(unsupportedBy("azure_nsg", { actor: ip, action: "block", paths: ["/login"] })).toBe("paths");
		expect(unsupportedBy("gcp_cloud_armor", { actor: ip, action: "challenge", paths: [] })).toBe("action");
		expect(unsupportedBy("cloudflare", { actor: { kind: "agent", value: "agent_1" }, action: "block", paths: [] })).toBe("actor");
		expect(unsupportedBy("cloudflare", { actor: { kind: "asn", value: "64500" }, action: "challenge", paths: ["/a"] })).toBeNull();
		expect(CAPABILITIES.aws_security_group.actors).toEqual([]);
	});
});

describe("issuesFor", () => {
	const view = (over: Partial<ExternalFirewallView>): ExternalFirewallView => ({
		id: "fw",
		name: "A",
		provider: "cloudflare",
		config: {},
		hasSecret: true,
		externalId: null,
		environments: [{ id: "db", name: "prod", projectId: "p", projectName: "P" }],
		enabled: true,
		status: "ok",
		lastError: null,
		lastErrorDetail: null,
		lastCheckedAt: null,
		lastSyncedAt: null,
		managed: { applied: 0, pending: 0, failed: 0 },
		unverified: false,
		...over,
	});
	it("ranks problems by severity, each once", () => {
		const issues = issuesFor([
			view({ id: "1", name: "Never", status: "unchecked" }),
			view({ id: "2", name: "Broken", status: "error", lastError: "auth_failed", managed: { applied: 0, pending: 0, failed: 2 } }),
			view({ id: "3", name: "Azure", provider: "azure_nsg", unverified: true, environments: [] }),
		]);
		expect(issues.map((i) => [i.firewallName, i.code, i.severity])).toEqual([
			["Broken", "auth_failed", "critical"],
			["Broken", "entries_failing", "high"],
			["Azure", "no_environments", "medium"],
			["Never", "never_tested", "low"],
			["Azure", "unverified", "info"],
		]);
		expect(issuesFor([view({ enabled: false, lastError: "forbidden" })]).map((i) => i.code)).toEqual(["disabled"]);
	});
});

describe("planner", () => {
	const ip = { kind: "ip" as const, value: "203.0.113.7" };
	it("gives the same block the same key, whatever the path order", () => {
		expect(entryKey(ip, "block", ["/b", "/a"])).toBe(entryKey({ kind: "ip", value: "203.0.113.7" }, "block", ["/a", "/b", "/a"]));
		expect(entryKey(ip, "block", [])).not.toBe(entryKey(ip, "challenge", []));
		expect(entryKey(ip, "block", [])).toMatch(/^[a-f0-9]{16}$/);
	});

	it("reads the key only from Shield360's mark", () => {
		expect(ownedKey("shield360:0123456789abcdef block x")).toBe("0123456789abcdef");
		expect(ownedKey("shield360-0123456789abcdef")).toBe("0123456789abcdef");
		expect(ownedKey("shield3600123456789abcdef")).toBe("0123456789abcdef");
		expect(ownedKey("Shield360:0123456789abcdef")).toBeNull();
		expect(ownedKey("team rule shield360:0123456789abcdef")).toBeNull();
		expect(ownedKey("shield360:short")).toBeNull();
	});

	it("adds what is missing and removes only owned rules nothing asks for, and owned duplicates", () => {
		const key = entryKey(ip, "block", []);
		const stale = "fedcba9876543210";
		const rule = (ref: string, owned: boolean, k: string | null): RemoteRule => ({ ref, name: ref, owned, key: k, action: "block", summary: "" });
		const remote = [rule("team", false, null), rule("dup1", true, key), rule("dup2", true, key), rule("old", true, stale), rule("fake", true, null)];
		const plan = planEntries([{ key, actor: ip, action: "block", paths: [], label: "x" }, { key: "aaaaaaaaaaaaaaaa", actor: ip, action: "challenge", paths: [], label: "y" }], remote);
		expect(plan.add.map((a) => a.key)).toEqual(["aaaaaaaaaaaaaaaa"]);
		expect(plan.remove.map((r) => r.ref)).toEqual(["dup2", "old"]);
	});

	it("finds free priorities and writes CIDRs", () => {
		expect(freePriorities([0, 1, 3], 0, 3)).toEqual([2, 4, 5]);
		expect(freePriorities([1, 2], 1, 3, 3)).toEqual([3]);
		expect(asCidr("203.0.113.7")).toBe("203.0.113.7/32");
		expect(asCidr("2001:db8::1")).toBe("2001:db8::1/128");
		expect(asCidr("198.51.100.0/24")).toBe("198.51.100.0/24");
	});
});

describe("setup snippets", () => {
	it("are valid JSON naming the external id and only Shield360's IP sets for writes", () => {
		const trust = JSON.parse(awsTrustPolicy("arn:aws:iam::111111111111:role/shield360", "shield360-org-abc"));
		expect(trust.Statement[0].Condition.StringEquals["sts:ExternalId"]).toBe("shield360-org-abc");
		const policy = JSON.parse(awsPermissionPolicy("aws_waf", { region: "eu-west-1", scope: "REGIONAL", roleArn: "arn:aws:iam::123456789012:role/x", webAclName: "main", webAclId: "id1" }));
		const own = policy.Statement.find((s: { Sid: string }) => s.Sid === "OwnIpSetsOnly");
		expect(own.Resource).toBe("arn:aws:wafv2:eu-west-1:123456789012:regional/ipset/shield360-*/*");
		expect(own.Action).toContain("wafv2:DeleteIPSet");
		expect(JSON.parse(awsPermissionPolicy("aws_security_group", {})).Statement[0].Action).toEqual(["ec2:DescribeSecurityGroups"]);
		expect(JSON.parse(azureCustomRole("azure_nsg", { subscriptionId: "s", resourceGroup: "rg" })).AssignableScopes).toEqual(["/subscriptions/s/resourceGroups/rg"]);
	});
});
