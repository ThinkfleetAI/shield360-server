/**
 * @jest-environment node
 *
 * SHIELD: external firewalls — the provider clients, against scripted APIs.
 *
 *   - Each client sends the documented request, marks what it writes with
 *     Shield360's key, and never removes a rule without that mark.
 *   - Credentials go only in the Authorization header (AWS: signed with the
 *     assumed role's short-lived keys), never in a URL or body.
 *   - Errors become issue codes; throttling is retried, a create is not
 *     repeated after a server error, spacing is per firewall.
 */
import { AwsSecurityGroupConnector, parseSecurityGroups, toNetworkGroup } from "@/lib/platform/external-firewalls/connectors/aws-security-group";
import { AwsWafConnector } from "@/lib/platform/external-firewalls/connectors/aws-waf";
import { AzureConnector } from "@/lib/platform/external-firewalls/connectors/azure";
import { CloudflareConnector, cloudflareExpression } from "@/lib/platform/external-firewalls/connectors/cloudflare";
import { cloudArmorExpression, GcpCloudArmorConnector } from "@/lib/platform/external-firewalls/connectors/gcp";
import type { DesiredEntry, RemoteRule } from "@/lib/platform/external-firewalls/connectors/types";
import { ProviderError, providerRequest, resetRateLimits, type HttpDeps } from "@/lib/platform/external-firewalls/http";
import { entryKey } from "@/lib/platform/external-firewalls/planner";
type FakeCall = { method: string; url: string; headers: Record<string, string>; body: unknown; raw: string };
type FakeReply = { status?: number; body?: unknown; text?: string; headers?: Record<string, string> };
type FakeRoute = { method: string; match: RegExp | ((call: FakeCall) => boolean); reply: (call: FakeCall) => FakeReply };
const { fakeHttp } = require("../../../fixtures/fake-provider-http.js") as { fakeHttp: (routes: FakeRoute[]) => { deps: HttpDeps; calls: FakeCall[] } };

const ZONE = "0123456789abcdef0123456789abcdef";
const TOKEN = "cf_token_fixture_0123456789abcdef";
const ip = { kind: "ip" as const, value: "203.0.113.7" };
const entry = (over: Partial<DesiredEntry> = {}): DesiredEntry => {
	const base = { actor: ip, action: "block" as const, paths: [] as string[], ...over };
	return { key: entryKey(base.actor, base.action, base.paths), label: "block 203.0.113.7", ...base };
};
const fakeRole = jest.fn(async () => ({ accessKeyId: "AKIDFIXTURE", secretAccessKey: "fixture-secret", sessionToken: "fixture-session" }));

beforeEach(() => {
	resetRateLimits();
	fakeRole.mockClear();
});

describe("providerRequest", () => {
	it("retries throttling and server errors for safe requests, honouring Retry-After", async () => {
		let n = 0;
		const sleeps: number[] = [];
		const { deps } = fakeHttp([{ method: "GET", match: /x/, reply: () => (++n < 3 ? { status: n === 1 ? 429 : 503, headers: { "retry-after": "2" } } : { body: { ok: true } }) }]);
		deps.sleep = async (ms) => void sleeps.push(ms);
		const res = await providerRequest({ limiterKey: "k", url: "https://x/", method: "GET", idempotent: true }, deps);
		expect(res.body).toEqual({ ok: true });
		expect(sleeps.filter((s) => s === 2000)).toHaveLength(2);
	});

	it("does not repeat a create after a server error or a dropped connection, only after 429", async () => {
		const { deps, calls } = fakeHttp([{ method: "POST", match: /x/, reply: () => ({ status: 500 }) }]);
		await expect(providerRequest({ limiterKey: "k", url: "https://x/", method: "POST", body: "{}", idempotent: false }, deps)).rejects.toMatchObject({ code: "unavailable" });
		expect(calls).toHaveLength(1);
		const dropped = fakeHttp([]);
		dropped.deps.fetch = jest.fn(async () => {
			throw new TypeError("fetch failed");
		}) as unknown as typeof fetch;
		await expect(providerRequest({ limiterKey: "k2", url: "https://x/", method: "POST", body: "{}", idempotent: false }, dropped.deps)).rejects.toMatchObject({ code: "unavailable", detail: "network" });
		expect(dropped.deps.fetch).toHaveBeenCalledTimes(1);
	});

	it("maps statuses to issues and spaces calls to one firewall", async () => {
		const { deps } = fakeHttp([{ method: "GET", match: /401/, reply: () => ({ status: 401 }) }, { method: "GET", match: /ok/, reply: () => ({ body: {} }) }]);
		await expect(providerRequest({ limiterKey: "a", url: "https://x/401", method: "GET", idempotent: true }, deps)).rejects.toMatchObject({ code: "auth_failed", retryable: false });
		const sleeps: number[] = [];
		deps.sleep = async (ms) => void sleeps.push(ms);
		deps.now = () => 1000;
		await providerRequest({ limiterKey: "b", url: "https://x/ok", method: "GET", idempotent: true }, deps);
		await providerRequest({ limiterKey: "b", url: "https://x/ok", method: "GET", idempotent: true }, deps);
		expect(sleeps).toEqual([200]);
	});
});

describe("Cloudflare", () => {
	it("builds expressions for addresses, ASNs, countries and paths", () => {
		expect(cloudflareExpression(entry())).toBe("ip.src in {203.0.113.7}");
		expect(cloudflareExpression(entry({ actor: { kind: "asn", value: "64500" }, paths: ["/login", "/api"] }))).toBe(
			'(ip.src.asnum eq 64500) and (starts_with(http.request.uri.path, "/login") or starts_with(http.request.uri.path, "/api"))'
		);
		expect(cloudflareExpression(entry({ actor: { kind: "country", value: "KP" } }))).toBe('ip.src.country eq "KP"');
	});

	it("creates the phase ruleset when the zone has none, with the token only in the header", async () => {
		const e = entry({ action: "challenge", paths: ["/login"] });
		const { deps, calls } = fakeHttp([
			{ method: "GET", match: /entrypoint$/, reply: () => ({ status: 404, body: { errors: [{ code: 10003, message: "could not find entrypoint ruleset" }] } }) },
			{ method: "PUT", match: /entrypoint$/, reply: (c) => ({ body: { result: { id: "rs1", rules: [{ id: "r1", ...(c.body as { rules: object[] }).rules[0] }] } } }) },
		]);
		const c = new CloudflareConnector("fw1", { zoneId: ZONE }, TOKEN, deps);
		expect(await c.readRules()).toEqual([]);
		const result = await c.apply({ add: [e], remove: [] });
		expect(result).toEqual({ added: { [e.key]: "r1" }, removed: [], failed: [] });
		const put = calls.find((x) => x.method === "PUT")!;
		expect(put.body).toEqual({ rules: [{ description: `shield360:${e.key} block 203.0.113.7`, expression: expect.stringContaining("/login"), action: "managed_challenge", enabled: true }] });
		expect(put.headers.authorization).toBe(`Bearer ${TOKEN}`);
		expect(calls.every((x) => !x.url.includes(TOKEN) && !x.raw.includes(TOKEN))).toBe(true);
	});

	it("adds to an existing ruleset, removes only owned rules, and reports a full plan as quota", async () => {
		const e = entry();
		const owned = `shield360:${"a".repeat(16)} old`;
		const { deps, calls } = fakeHttp([
			{ method: "GET", match: /entrypoint$/, reply: () => ({ body: { result: { id: "rs1", rules: [{ id: "team", description: "team rule", expression: "true", action: "block" }, { id: "mine", description: owned, expression: "x", action: "block" }] } } }) },
			{ method: "DELETE", match: /rules\/mine$/, reply: () => ({ body: { result: {} } }) },
			{ method: "POST", match: /rulesets\/rs1\/rules$/, reply: () => ({ status: 400, body: { errors: [{ code: 20090, message: "exceeded maximum number of rules" }] } }) },
		]);
		const c = new CloudflareConnector("fw1", { zoneId: ZONE }, TOKEN, deps);
		const rules = await c.readRules();
		expect(rules.map((r) => [r.ref, r.owned])).toEqual([["team", false], ["mine", true]]);
		const result = await c.apply({ add: [e], remove: rules });
		expect(result.removed).toEqual(["mine"]);
		expect(result.failed).toEqual([{ key: e.key, ref: null, error: expect.objectContaining({ code: "quota" }) }]);
		expect(calls.filter((x) => x.method === "DELETE").map((x) => x.url)).toEqual([expect.stringMatching(/rules\/mine$/)]);
	});

	it("says not found for a wrong zone, auth failed for a bad token", async () => {
		const notFound = fakeHttp([{ method: "GET", match: /entrypoint$/, reply: () => ({ status: 404, body: { errors: [{ code: 7003, message: "Could not route" }] } }) }]);
		await expect(new CloudflareConnector("fw", { zoneId: ZONE }, TOKEN, notFound.deps).test()).rejects.toMatchObject({ code: "not_found" });
		const bad = fakeHttp([{ method: "GET", match: /entrypoint$/, reply: () => ({ status: 403, body: { errors: [{ code: 10000, message: "Authentication error" }] } }) }]);
		await expect(new CloudflareConnector("fw", { zoneId: ZONE }, TOKEN, bad.deps).test()).rejects.toMatchObject({ code: "forbidden" });
	});
});

describe("AWS WAF", () => {
	const config = { region: "eu-west-1", roleArn: "arn:aws:iam::123456789012:role/S", scope: "REGIONAL" as const, webAclName: "main", webAclId: "acl1", externalId: "shield360-x" };
	const target = (c: { headers: Record<string, string> }) => c.headers["x-amz-target"]?.split(".")[1];

	function acl(rules: object[]) {
		return { WebACL: { Name: "main", Id: "acl1", DefaultAction: { Allow: {} }, VisibilityConfig: { MetricName: "m" }, Rules: rules, CaptchaConfig: { ImmunityTimeProperty: { ImmunityTime: 300 } }, TokenDomains: ["example.com"] }, LockToken: "lock1" };
	}

	it("creates the entry's IP set, adds the rule at a free priority and carries the ACL's settings back", async () => {
		const e = entry({ paths: ["/login"] });
		const updates: Record<string, unknown>[] = [];
		const { deps, calls } = fakeHttp([
			{ method: "POST", match: (c) => target(c) === "CreateIPSet", reply: () => ({ body: { Summary: { ARN: "arn:ipset:1", Id: "s1" } } }) },
			{ method: "POST", match: (c) => target(c) === "GetWebACL", reply: () => ({ body: acl([{ Name: "team", Priority: 0, Action: { Allow: {} }, Statement: {} }]) }) },
			{ method: "POST", match: (c) => target(c) === "UpdateWebACL", reply: (c) => (updates.push(c.body as Record<string, unknown>), { body: { NextLockToken: "lock2" } }) },
		]);
		const c = new AwsWafConnector("fw1", config, deps, fakeRole);
		const result = await c.apply({ add: [e], remove: [] });
		expect(result.failed).toEqual([]);
		expect(result.added[e.key]).toBe(`shield360-${e.key}`);
		expect(fakeRole).toHaveBeenCalledWith({ roleArn: config.roleArn, externalId: "shield360-x", region: "eu-west-1", sessionName: "shield360-fw-fw1" });
		const create = calls.find((x) => target(x) === "CreateIPSet")!.body as Record<string, unknown>;
		expect(create).toMatchObject({ Name: `shield360-${e.key}`, IPAddressVersion: "IPV4", Addresses: ["203.0.113.7/32"], Tags: [{ Key: "managed-by", Value: "shield360" }] });
		const update = updates[0] as { Rules: { Name: string; Priority: number; Statement: Record<string, unknown> }[]; LockToken: string; CaptchaConfig: unknown; TokenDomains: unknown };
		expect(update.LockToken).toBe("lock1");
		expect(update.CaptchaConfig).toEqual({ ImmunityTimeProperty: { ImmunityTime: 300 } });
		expect(update.TokenDomains).toEqual(["example.com"]);
		expect(update.Rules.map((r) => [r.Name, r.Priority])).toEqual([["team", 0], [`shield360-${e.key}`, 1]]);
		const and = (update.Rules[1].Statement as { AndStatement: { Statements: Record<string, any>[] } }).AndStatement.Statements;
		expect(and[0]).toEqual({ IPSetReferenceStatement: { ARN: "arn:ipset:1" } });
		expect(Buffer.from(and[1].ByteMatchStatement.SearchString, "base64").toString()).toBe("/login");
		const signed = calls[0].headers;
		expect(signed.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDFIXTURE\/\d{8}\/eu-west-1\/wafv2\/aws4_request/);
	});

	it("re-reads and retries on a lock conflict, and never drops a rule it did not write", async () => {
		const owned = `shield360-${"b".repeat(16)}`;
		let updates = 0;
		const bodies: { Rules: { Name: string }[] }[] = [];
		const { deps } = fakeHttp([
			{ method: "POST", match: (c) => target(c) === "GetWebACL", reply: () => ({ body: acl([{ Name: "team", Priority: 0 }, { Name: owned, Priority: 1 }]) }) },
			{
				method: "POST",
				match: (c) => target(c) === "UpdateWebACL",
				reply: (c) => (bodies.push(c.body as { Rules: { Name: string }[] }), ++updates === 1 ? { status: 400, body: { __type: "com.amazonaws#WAFOptimisticLockException" } } : { body: {} }),
			},
			{ method: "POST", match: (c) => target(c) === "ListIPSets", reply: () => ({ body: { IPSets: [{ Name: owned, Id: "s9", ARN: "arn:s9", LockToken: "t9" }] } }) },
			{ method: "POST", match: (c) => target(c) === "DeleteIPSet", reply: () => ({ body: {} }) },
		]);
		const c = new AwsWafConnector("fw1", config, deps, fakeRole);
		const remote = await c.readRules();
		const team = remote.find((r) => r.ref === "team")!;
		const result = await c.apply({ add: [], remove: [{ ...team, owned: true, key: "c".repeat(16) }, remote.find((r) => r.owned)!] });
		expect(updates).toBe(2);
		expect(bodies[1].Rules.map((r) => r.Name)).toEqual(["team"]);
		expect(result.removed).toContain(owned);
	});

	it("matches countries and ASNs inline, and maps AWS errors", async () => {
		const updates: { Rules: { Statement: unknown }[] }[] = [];
		const { deps } = fakeHttp([
			{ method: "POST", match: (c) => target(c) === "GetWebACL", reply: () => ({ body: acl([]) }) },
			{ method: "POST", match: (c) => target(c) === "UpdateWebACL", reply: (c) => (updates.push(c.body as never), { body: {} }) },
		]);
		const c = new AwsWafConnector("fw1", config, deps, fakeRole);
		await c.apply({ add: [entry({ actor: { kind: "country", value: "KP" } }), entry({ actor: { kind: "asn", value: "64500" }, action: "challenge" })], remove: [] });
		expect(updates[0].Rules.map((r) => r.Statement)).toEqual([{ GeoMatchStatement: { CountryCodes: ["KP"] } }, { AsnMatchStatement: { AsnList: [64500] } }]);
		const denied = fakeHttp([{ method: "POST", match: () => true, reply: () => ({ status: 400, body: { __type: "AccessDeniedException" } }) }]);
		await expect(new AwsWafConnector("fw1", config, denied.deps, fakeRole).test()).rejects.toMatchObject({ code: "forbidden", detail: "AccessDeniedException" });
	});
});

describe("AWS security groups", () => {
	const xml = `<?xml version="1.0"?><DescribeSecurityGroupsResponse><securityGroupInfo><item><groupId>sg-0123456789abcdef0</groupId><groupName>web</groupName>
	<ipPermissions><item><ipProtocol>tcp</ipProtocol><fromPort>443</fromPort><toPort>443</toPort><ipRanges><item><cidrIp>0.0.0.0/0</cidrIp><description>public https</description></item></ipRanges><ipv6Ranges/></item>
	<item><ipProtocol>-1</ipProtocol><ipRanges><item><cidrIp>10.0.0.0/8</cidrIp><description>shield360 rule r1</description></item></ipRanges></item></ipPermissions></item></securityGroupInfo></DescribeSecurityGroupsResponse>`;

	it("reads ingress rules and marks only the network layer's as Shield360's", async () => {
		expect(parseSecurityGroups(xml)[0].ingress).toEqual([
			{ protocol: "tcp", fromPort: 443, toPort: 443, cidr: "0.0.0.0/0", description: "public https" },
			{ protocol: "all", fromPort: 0, toPort: 65535, cidr: "10.0.0.0/8", description: "shield360 rule r1" },
		]);
		// The network layer's view: "all traffic" opens every TCP and UDP port.
		expect(toNetworkGroup(parseSecurityGroups(xml)[0]).ingress.map((p) => [p.protocol, p.fromPort, p.toPort, p.cidr])).toEqual([
			["tcp", 443, 443, "0.0.0.0/0"],
			["tcp", 0, 65535, "10.0.0.0/8"],
			["udp", 0, 65535, "10.0.0.0/8"],
		]);
		const { deps, calls } = fakeHttp([{ method: "POST", match: /ec2\.us-east-1/, reply: () => ({ text: xml }) }]);
		const c = new AwsSecurityGroupConnector("fw", { region: "us-east-1", roleArn: "arn:aws:iam::123456789012:role/S", securityGroupIds: ["sg-0123456789abcdef0"], externalId: "e" }, deps, fakeRole);
		const rules = await c.readRules();
		expect(rules.map((r) => [r.summary, r.owned])).toEqual([["tcp 443 from 0.0.0.0/0", false], ["all 0-65535 from 10.0.0.0/8", true]]);
		expect(calls[0].raw).toContain("Action=DescribeSecurityGroups");
		expect(calls[0].raw).toContain("GroupId.1=sg-0123456789abcdef0");
	});

	it("never claims a block was written, and maps EC2's XML errors", async () => {
		const c = new AwsSecurityGroupConnector("fw", { region: "us-east-1", roleArn: "arn:aws:iam::123456789012:role/S", securityGroupIds: ["sg-0123456789abcdef0"], externalId: "e" }, fakeHttp([]).deps, fakeRole);
		const result = await c.apply({ add: [entry()], remove: [] });
		expect(result.added).toEqual({});
		expect(result.failed).toHaveLength(1);
		const denied = fakeHttp([{ method: "POST", match: () => true, reply: () => ({ status: 403, text: "<Response><Errors><Error><Code>UnauthorizedOperation</Code></Error></Errors></Response>" }) }]);
		const d = new AwsSecurityGroupConnector("fw", { region: "us-east-1", roleArn: "arn:aws:iam::123456789012:role/S", securityGroupIds: ["sg-0123456789abcdef0"], externalId: "e" }, denied.deps, fakeRole);
		await expect(d.test()).rejects.toMatchObject({ code: "forbidden", detail: "UnauthorizedOperation" });
	});
});

describe("Azure (unverified)", () => {
	const config = { tenantId: "t", clientId: "c", subscriptionId: "sub1", resourceGroup: "rg", resourceName: "pol" };
	const token = jest.fn(async () => "arm-token-fixture");

	it("writes Front Door custom rules under the policy's ETag and keeps everyone else's", async () => {
		const puts: { headers: Record<string, string>; body: any }[] = [];
		const policy = { id: "x", etag: 'W/"1"', location: "Global", sku: { name: "Premium_AzureFrontDoor" }, properties: { customRules: { rules: [{ name: "teamrule", priority: 10, action: "Allow" }] }, policySettings: { mode: "Prevention" } } };
		const { deps, calls } = fakeHttp([
			{ method: "GET", match: /FrontDoorWebApplicationFirewallPolicies\/pol\?api-version=/, reply: () => ({ body: policy }) },
			{ method: "PUT", match: /FrontDoorWebApplicationFirewallPolicies\/pol\?api-version=/, reply: (c) => (puts.push({ headers: c.headers, body: c.body }), { body: {} }) },
		]);
		const c = new AzureConnector("azure_front_door_waf", "fw", config, "secret-fixture", deps, token);
		const e = entry({ paths: ["/login.php"] });
		const result = await c.apply({ add: [e], remove: [] });
		expect(result.failed).toEqual([]);
		expect(puts[0].headers["if-match"]).toBe('W/"1"');
		expect(puts[0].headers.authorization).toBe("Bearer arm-token-fixture");
		expect(puts[0].body.properties.policySettings).toEqual({ mode: "Prevention" });
		const rules = puts[0].body.properties.customRules.rules;
		expect(rules.map((r: any) => [r.name, r.priority])).toEqual([["teamrule", 10], [`shield360${e.key}`, 11]]);
		expect(rules[1].matchConditions[1]).toMatchObject({ matchVariable: "RequestUri", operator: "RegEx", matchValue: ["^(https?://[^/]+)?(/login\\.php)"] });
		expect(calls.every((x) => !x.raw.includes("secret-fixture"))).toBe(true);
	});

	it("writes NSG deny rules one at a time and refuses paths it cannot see", async () => {
		const puts: any[] = [];
		const { deps } = fakeHttp([
			{ method: "GET", match: /networkSecurityGroups\/pol\?/, reply: () => ({ body: { properties: { securityRules: [{ name: "allow-https", properties: { priority: 100, access: "Allow", direction: "Inbound" } }] } } }) },
			{ method: "PUT", match: /securityRules\/shield360-/, reply: (c) => (puts.push(c.body), { body: {} }) },
		]);
		const c = new AzureConnector("azure_nsg", "fw", config, "secret-fixture", deps, token);
		const e = entry();
		const result = await c.apply({ add: [e], remove: [{ ref: "allow-https", name: "allow-https", owned: false, key: null, action: "Allow", summary: "" }] });
		expect(result).toEqual({ added: { [e.key]: `shield360-${e.key}` }, removed: [], failed: [] });
		expect(puts[0].properties).toMatchObject({ access: "Deny", direction: "Inbound", priority: 101, sourceAddressPrefix: "203.0.113.7/32" });
	});
});

describe("GCP Cloud Armor (unverified)", () => {
	const key = JSON.stringify({ type: "service_account", client_email: "a@b", private_key: "k" });
	const token = jest.fn(async () => "gcp-token-fixture");

	it("builds CEL for paths, countries and ASNs", () => {
		expect(cloudArmorExpression(entry({ paths: ["/a", "/b"] }))).toBe("inIpRange(origin.ip, '203.0.113.7/32') && (request.path.startsWith('/a') || request.path.startsWith('/b'))");
		expect(cloudArmorExpression(entry({ actor: { kind: "country", value: "KP" } }))).toBe("origin.region_code == 'KP'");
		expect(cloudArmorExpression(entry({ actor: { kind: "asn", value: "64500" } }))).toBe("origin.asn == 64500");
	});

	it("adds a basic rule at a free priority and removes only an owned rule still at its priority", async () => {
		const mine = `shield360:${"d".repeat(16)} block`;
		let rules = [{ priority: 1000, description: "team", action: "allow" }, { priority: 1001, description: mine, action: "deny(403)" }, { priority: 2147483647, description: "default", action: "allow" }];
		const { deps, calls } = fakeHttp([
			{ method: "GET", match: /securityPolicies\/edge$/, reply: () => ({ body: { rules } }) },
			{ method: "POST", match: /addRule$/, reply: () => ({ body: { name: "op" } }) },
			{ method: "POST", match: /removeRule\?priority=1001$/, reply: () => ((rules = rules.filter((r) => r.priority !== 1001)), { body: { name: "op" } }) },
		]);
		const c = new GcpCloudArmorConnector("fw", { projectId: "proj-1", policyName: "edge" }, key, deps, token);
		const remote = await c.readRules();
		const e = entry();
		const result = await c.apply({ add: [e], remove: remote.filter((r) => r.owned) });
		expect(result.removed).toEqual(["1001"]);
		const add = calls.find((x) => /addRule$/.test(x.url))!.body as any;
		expect(add).toEqual({ priority: 1001, description: `shield360:${e.key} block 203.0.113.7`, action: "deny(403)", match: { versionedExpr: "SRC_IPS_V1", config: { srcIpRanges: ["203.0.113.7/32"] } } });
	});

	it("never removes a rule someone moved to that priority", async () => {
		const { deps, calls } = fakeHttp([{ method: "GET", match: /securityPolicies\/edge$/, reply: () => ({ body: { rules: [{ priority: 1001, description: "team now", action: "allow" }] } }) }]);
		const c = new GcpCloudArmorConnector("fw", { projectId: "proj-1", policyName: "edge" }, key, deps, token);
		const stale: RemoteRule = { ref: "1001", name: "x", owned: true, key: "d".repeat(16), action: "deny", summary: "", meta: { priority: 1001 } };
		await c.apply({ add: [], remove: [stale] });
		expect(calls.some((x) => /removeRule/.test(x.url))).toBe(false);
	});
});

it("ProviderError carries no message from the provider", () => {
	const e = new ProviderError("forbidden", false, "AccessDenied");
	expect(e.message).toBe("forbidden");
});
