/**
 * @jest-environment node
 *
 * SHIELD: external firewalls — the service, over an in-memory database and a
 * scripted Cloudflare zone.
 *
 *   - A block reaches every enabled firewall attached to the chosen
 *     environments, once per firewall; a firewall that cannot enforce it is
 *     "not supported" and nothing is written there.
 *   - Each outcome is honest: applied, failed (with the issue and a retry
 *     time) or pending when another sync holds the firewall.
 *   - Undo removes Shield360's rule unless another source still asks for it.
 *   - The sweep takes expired blocks off and retries failures.
 *   - Another organization's firewall is never touched.
 */
const { model } = require("../../../fixtures/alerts-db.js");
const { fakeHttp } = require("../../../fixtures/fake-provider-http.js");

process.env.SHIELD360_VAULT_ENCRYPTION_KEY = "test-vault-key-for-external-firewalls";

const mockPrisma: any = {};
function resetDb() {
	mockPrisma.externalFirewall = model("externalFirewall", { defaults: () => ({ enabled: true, status: "unchecked", lockedUntil: null, lastError: null, externalId: null, createdAt: new Date(), updatedAt: new Date() }) });
	mockPrisma.externalFirewallEnvironment = model("externalFirewallEnvironment", { defaults: () => ({ createdAt: new Date() }) });
	mockPrisma.externalFirewallEntry = model("externalFirewallEntry", {
		defaults: () => ({ paths: [], sources: [], status: "pending", attempts: 0, remoteRef: null, lastError: null, lastErrorDetail: null, nextAttemptAt: null, expiresAt: null, createdAt: new Date(), updatedAt: new Date() }),
		unique: [["firewallId", "key"]],
	});
}
resetDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { encryptValue } from "@/utils/crypto";
import { resetRateLimits } from "@/lib/platform/external-firewalls/http";
import { enforceOnExternalFirewalls, releaseFromExternalFirewalls, sweepExternalFirewalls, syncFirewall } from "@/lib/platform/external-firewalls/service";
import type { ConnectorDeps } from "@/lib/platform/external-firewalls/connectors";
import { resolveNetworkFirewall } from "@/lib/platform/external-firewalls/network-resolver";

const ZONE = "0123456789abcdef0123456789abcdef";
const TOKEN = "cf_token_fixture_0123456789abcdef";

/** A Cloudflare zone that remembers its rules. */
function zone(opts: { failAdds?: boolean } = {}) {
	const rules: { id: string; description: string; expression: string; action: string }[] = [{ id: "team", description: "team allow", expression: "true", action: "skip" }];
	let n = 0;
	const http = fakeHttp([
		{ method: "GET", match: /entrypoint$/, reply: () => ({ body: { result: { id: "rs1", rules } } }) },
		{
			method: "POST",
			match: /rulesets\/rs1\/rules$/,
			reply: (c: any) => {
				if (opts.failAdds) return { status: 403, body: { errors: [{ code: 10000, message: "Authentication error" }] } };
				rules.push({ id: `r${++n}`, ...c.body });
				return { body: { result: { id: "rs1", rules } } };
			},
		},
		{
			method: "DELETE",
			match: /rules\/[^/]+$/,
			reply: (c: any) => {
				const id = c.url.split("/").pop();
				const i = rules.findIndex((r) => r.id === id);
				if (i >= 0) rules.splice(i, 1);
				return { body: { result: {} } };
			},
		},
	]);
	const deps: ConnectorDeps = { http: http.deps, assumeRole: jest.fn(), azureToken: jest.fn(), gcpToken: jest.fn() } as never;
	return { rules, calls: http.calls, deps };
}

async function firewall(over: Record<string, unknown> = {}, envs = ["db_prod"]) {
	const row = await mockPrisma.externalFirewall.create({
		data: { organisationId: "org_a", name: "CF", provider: "cloudflare", config: { zoneId: ZONE }, secretEncrypted: encryptValue(TOKEN), ...over },
	});
	for (const databaseConfigId of envs) await mockPrisma.externalFirewallEnvironment.create({ data: { firewallId: row.id, databaseConfigId } });
	return row;
}

const block = (over: Record<string, unknown> = {}) => ({
	organisationId: "org_a",
	databaseConfigIds: ["db_prod"],
	actor: { kind: "ip" as const, value: "203.0.113.7" },
	action: "block" as const,
	paths: [] as string[],
	expiresAt: new Date(Date.now() + 3600_000),
	source: "block:b1",
	userId: "user_1",
	...over,
});

beforeEach(() => {
	resetDb();
	resetRateLimits();
});

describe("enforceOnExternalFirewalls", () => {
	it("writes one owned rule per firewall serving the environments and reports applied", async () => {
		const z = zone();
		const fw = await firewall();
		await firewall({ organisationId: "org_b", name: "other org" });
		await firewall({ name: "off", enabled: false });
		await firewall({ name: "staging only" }, ["db_staging"]);
		const results = await enforceOnExternalFirewalls(block(), { deps: z.deps });
		expect(results).toEqual([expect.objectContaining({ firewallId: fw.id, status: "applied", reason: null, databaseConfigIds: ["db_prod"] })]);
		expect(z.rules.map((r) => r.description)).toEqual(["team allow", expect.stringMatching(/^shield360:[a-f0-9]{16} block 203\.0\.113\.7$/)]);
		const entry = mockPrisma.externalFirewallEntry.rows[0];
		expect(entry).toMatchObject({ status: "applied", remoteRef: "r1", sources: ["block:b1"] });
		// The same block again changes nothing at the provider.
		await enforceOnExternalFirewalls(block({ source: "block:b2" }), { deps: z.deps });
		expect(z.rules).toHaveLength(2);
		expect(mockPrisma.externalFirewallEntry.rows[0].sources).toEqual(["block:b1", "block:b2"]);
	});

	it("says not supported where a firewall cannot enforce it, and writes nothing there", async () => {
		const z = zone();
		await firewall({ name: "SG", provider: "aws_security_group", config: { region: "us-east-1", roleArn: "arn:aws:iam::123456789012:role/S", securityGroupIds: ["sg-0123456789abcdef0"] }, secretEncrypted: null, externalId: "e" });
		const results = await enforceOnExternalFirewalls(block(), { deps: z.deps });
		expect(results).toEqual([expect.objectContaining({ firewallName: "SG", status: "not_supported", reason: "actor", retryable: false })]);
		expect(mockPrisma.externalFirewallEntry.rows).toHaveLength(0);
		expect(z.calls).toHaveLength(0);
	});

	it("records a failure with its issue and a retry time, then the sweep retries it", async () => {
		const failing = zone({ failAdds: true });
		await firewall();
		const [result] = await enforceOnExternalFirewalls(block(), { deps: failing.deps });
		expect(result).toMatchObject({ status: "failed", reason: "forbidden", retryable: true });
		const entry = mockPrisma.externalFirewallEntry.rows[0];
		expect(entry.status).toBe("failed");
		expect(entry.attempts).toBe(1);
		expect(entry.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
		expect(mockPrisma.externalFirewall.rows[0]).toMatchObject({ status: "error", lastError: "forbidden" });

		const healthy = zone();
		expect(await sweepExternalFirewalls(new Date(), healthy.deps)).toEqual({ firewalls: 0, failed: 0 });
		const later = new Date(Date.now() + 2 * 3600_000);
		entry.expiresAt = new Date(Date.now() + 5 * 3600_000);
		await sweepExternalFirewalls(later, healthy.deps);
		expect(mockPrisma.externalFirewallEntry.rows[0].status).toBe("applied");
		expect(mockPrisma.externalFirewall.rows[0]).toMatchObject({ status: "ok", lastError: null });
	});

	it("reports pending when another sync holds the firewall", async () => {
		const z = zone();
		await firewall({ lockedUntil: new Date(Date.now() + 60_000) });
		const [result] = await enforceOnExternalFirewalls(block(), { deps: z.deps });
		expect(result).toMatchObject({ status: "pending", reason: "locked" });
		expect(z.calls).toHaveLength(0);
	});
});

describe("undo and expiry", () => {
	it("removes the rule on undo only when no other source asks for it", async () => {
		const z = zone();
		await firewall();
		await enforceOnExternalFirewalls(block(), { deps: z.deps });
		await enforceOnExternalFirewalls(block({ source: "block:b2" }), { deps: z.deps });
		await releaseFromExternalFirewalls("org_a", "block:b1", { deps: z.deps });
		expect(z.rules).toHaveLength(2);
		const results = await releaseFromExternalFirewalls("org_a", "block:b2", { deps: z.deps });
		expect(results[0]).toMatchObject({ status: "applied" });
		expect(z.rules.map((r) => r.id)).toEqual(["team"]);
		expect(mockPrisma.externalFirewallEntry.rows[0].status).toBe("removed");
	});

	it("never releases another organization's entries", async () => {
		const z = zone();
		await firewall({ organisationId: "org_b" });
		await enforceOnExternalFirewalls(block({ organisationId: "org_b" }), { deps: z.deps });
		expect(await releaseFromExternalFirewalls("org_a", "block:b1", { deps: z.deps })).toEqual([]);
		expect(mockPrisma.externalFirewallEntry.rows[0].sources).toEqual(["block:b1"]);
	});

	it("takes a block past its TTL off in the sweep, and never the team's rule", async () => {
		const z = zone();
		await firewall();
		await enforceOnExternalFirewalls(block({ expiresAt: new Date(Date.now() + 60_000) }), { deps: z.deps });
		expect(z.rules).toHaveLength(2);
		expect(await sweepExternalFirewalls(new Date(Date.now() + 120_000), z.deps)).toEqual({ firewalls: 1, failed: 0 });
		expect(z.rules.map((r) => r.id)).toEqual(["team"]);
		expect(mockPrisma.externalFirewallEntry.rows[0].status).toBe("removed");
	});

	it("plans without writing", async () => {
		const z = zone();
		const fw = await firewall();
		await mockPrisma.externalFirewallEntry.create({ data: { firewallId: fw.id, key: "0123456789abcdef", actorKind: "country", actorValue: "KP", action: "block", sources: ["manual:u"] } });
		const report = await syncFirewall(mockPrisma.externalFirewall.rows[0], { apply: false, deps: z.deps });
		expect(report.add).toEqual([{ key: "0123456789abcdef", label: "block KP" }]);
		expect(report.applied).toBe(false);
		expect(z.calls.filter((c: any) => c.method !== "GET")).toHaveLength(0);
	});
});

describe("network layer resolver", () => {
	it("gives the environment's enabled security-group firewall, and none otherwise", async () => {
		const z = zone();
		await firewall();
		expect(await resolveNetworkFirewall("db_prod", z.deps)).toBeNull();
		await firewall({ name: "SG", provider: "aws_security_group", config: { region: "us-east-1", roleArn: "arn:aws:iam::123456789012:role/S", securityGroupIds: ["sg-0123456789abcdef0"] }, secretEncrypted: null, externalId: "e" });
		const c = await resolveNetworkFirewall("db_prod", z.deps);
		expect(c).toMatchObject({ provider: "aws", binding: { provider: "aws", accountId: "123456789012", region: "us-east-1", securityGroupIds: ["sg-0123456789abcdef0"] } });
		expect(await resolveNetworkFirewall("db_other", z.deps)).toBeNull();
		mockPrisma.externalFirewall.rows[1].enabled = false;
		expect(await resolveNetworkFirewall("db_prod", z.deps)).toBeNull();
	});
});
