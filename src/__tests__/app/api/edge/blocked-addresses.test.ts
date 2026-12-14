/**
 * @jest-environment node
 *
 * SHIELD: Block this IP (POST/DELETE /api/edge/blocked-addresses).
 *
 *   - Needs collector.manage; scoped to the session's environment.
 *   - Adds to and removes from the environment's Edge deny list, which is a
 *     rule of its security rule set (a new version each time); the WAF
 *     settings' own deny list is imported into it first. Every other WAF
 *     setting is kept; an address already there is not added twice.
 *   - Refuses private and internal addresses, networks wider than /16 (IPv4)
 *     or /32 (IPv6), anything that is not an address, and malformed JSON.
 *   - Each block and unblock is audited with the address.
 */

const { model } = require("../../../fixtures/alerts-db.js");

type Row = Record<string, any>;
const mockPrisma: any = {};
function resetDb() {
	for (const name of ["edgeSettings", "securityRuleSetVersion", "raspCustomRule", "edgeNetworkFirewallSettings"]) {
		mockPrisma[name] = model(name, { defaults: () => ({ createdAt: new Date(), updatedAt: new Date() }), unique: name === "securityRuleSetVersion" ? [["databaseConfigId", "version"]] : [] });
	}
	mockPrisma.$queryRaw = jest.fn(async () => []);
	mockPrisma.$transaction = jest.fn(async (fn: (tx: unknown) => unknown) => fn(mockPrisma));
}
resetDb();

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));
const requireRouteAccess = jest.fn();
jest.mock("@/lib/access/route-access", () => ({ requireRouteAccess: (...a: unknown[]) => requireRouteAccess(...a) }));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_admin", organisationId: "org_a" })),
	organisationOfConfig: jest.fn(async () => "org_a"),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Blocked from "@/app/api/edge/blocked-addresses/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { writeAuditEvent } from "@/lib/audit/record";
import { blockRefusal, canonicalAddress } from "@/lib/platform/edge/block-address";
import { emptyEdgeWaf } from "@/lib/platform/edge/waf-settings";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const BASE = "https://app.shield360.ai/api/edge/blocked-addresses";
const call = (handler: unknown, request: Request) => (handler as (r: Request, c: unknown) => Promise<Response>)(request, {});
const block = (body: unknown) =>
	call(Blocked.POST, new Request(BASE, { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) }));
const unblock = (address: string) => call(Blocked.DELETE, new Request(`${BASE}?address=${encodeURIComponent(address)}`, { method: "DELETE" }));
/** The rule set's Edge deny list in force (the latest version). */
const deny = (db = "db_current") => {
	const rows = mockPrisma.securityRuleSetVersion.rows.filter((r: Row) => r.databaseConfigId === db).sort((a: Row, b: Row) => b.version - a.version);
	return (rows[0]?.rules.rules ?? []).flatMap((r: Row) => (r.threat.kind === "edge_entry" && r.threat.entry.list === "deny" ? r.threat.entry.cidrs : []));
};
const settingsOf = (db: string) => mockPrisma.edgeSettings.rows.find((r: Row) => r.databaseConfigId === db);

beforeEach(() => {
	jest.clearAllMocks();
	resetDb();
	requireRouteAccess.mockResolvedValue(null);
	mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_admin", databaseConfigId: "db_current" }]);
});

describe("blocking an address", () => {
	it("needs collector.manage", async () => {
		await block({ address: "203.0.113.7" });
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.manage", expect.anything());
		requireRouteAccess.mockResolvedValue(Response.json({ err: "no" }, { status: 403 }));
		expect((await block({ address: "203.0.113.8" })).status).toBe(403);
		expect((await unblock("203.0.113.7")).status).toBe(403);
		expect(deny()).toEqual(["203.0.113.7"]);
	});

	it("adds to the session's deny list once, keeps the other settings, and audits the address", async () => {
		const waf = emptyEdgeWaf();
		waf.access.allow = ["198.51.100.0/24"];
		waf.rulePacks = ["log4shell"];
		waf.access.deny = ["198.51.100.99"];
		await mockPrisma.edgeSettings.create({ data: { databaseConfigId: "db_current", waf } });
		await mockPrisma.edgeSettings.create({ data: { databaseConfigId: "db_other", waf: emptyEdgeWaf() } });

		const res = await block({ address: " 203.0.113.7 " });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ address: "203.0.113.7", changed: true });
		const again = await block({ address: "203.0.113.7/32" });
		expect(await again.json()).toEqual({ address: "203.0.113.7", changed: false });
		await block({ address: "2001:DB8:1::/48" });

		// The settings' own deny list was imported first; the blocks join it.
		expect(deny()).toEqual(["198.51.100.99", "203.0.113.7", "2001:db8:1::/48"]);
		expect(deny("db_other")).toEqual([]);
		const versions = mockPrisma.securityRuleSetVersion.rows.filter((r: Row) => r.databaseConfigId === "db_current");
		expect(versions.map((v: Row) => [v.version, v.change, v.comment])).toEqual([
			[1, "imported", "Imported 2 custom rules"],
			[2, "updated", "Block this IP: Edge deny list changed"],
			[3, "updated", "Block this IP: Edge deny list changed"],
		]);
		expect(versions[2].changedByUserId).toBe("user_admin");
		// The WAF settings keep everything else; their lists are the rule set's now.
		const row = settingsOf("db_current");
		expect(row.waf.access).toEqual({ allow: [], deny: [] });
		expect(row.waf.rulePacks).toEqual(["log4shell"]);
		expect(mockPrisma.$queryRaw).toHaveBeenCalled();

		const audited = mocked(writeAuditEvent).mock.calls.map((c) => c[0]).filter((e: Row) => e.action === "edge.address.block");
		expect(audited.map((e: Row) => [e.targetId, e.metadata.changed])).toEqual([
			["203.0.113.7", true],
			["203.0.113.7", false],
			["2001:db8:1::/48", true],
		]);
	});

	it("starts a deny list where no settings were saved", async () => {
		expect((await block({ address: "203.0.113.9" })).status).toBe(200);
		expect(deny()).toEqual(["203.0.113.9"]);
	});

	it.each([
		["10.0.4.2", "private"],
		["127.0.0.1", "private"],
		["169.254.169.254", "private"],
		["100.64.1.1", "private"],
		["fd00::1", "private"],
		["::1", "private"],
		["8.0.0.0/8", "too_wide"],
		["2001:db8::/16", "too_wide"],
		["0.0.0.0/0", "private"],
		["example.com", "invalid"],
		["203.0.113.7/33", "invalid"],
	])("refuses %s (%s)", async (address, reason) => {
		const res = await block({ address });
		expect(res.status).toBe(400);
		expect((await res.json()).reason).toBe(reason);
		expect(deny()).toEqual([]);
	});

	it("refuses malformed bodies", async () => {
		expect((await block("{not json")).status).toBe(400);
		expect((await block({})).status).toBe(400);
		expect((await block({ address: 7 })).status).toBe(400);
		expect((await block({ address: "1".repeat(80) })).status).toBe(400);
	});
});

describe("unblocking", () => {
	it("removes however the address is spelt and audits it", async () => {
		await block({ address: "203.0.113.7" });
		await block({ address: "198.51.100.4" });
		const res = await unblock("203.0.113.7/32");
		expect(await res.json()).toEqual({ address: "203.0.113.7", changed: true });
		expect(deny()).toEqual(["198.51.100.4"]);
		expect(await (await unblock("203.0.113.7")).json()).toEqual({ address: "203.0.113.7", changed: false });
		expect(mocked(writeAuditEvent).mock.calls.some((c) => c[0].action === "edge.address.unblock" && c[0].targetId === "203.0.113.7")).toBe(true);
	});

	it("removes an entry a person added by hand, even a private one", async () => {
		const waf = emptyEdgeWaf();
		waf.access.deny = ["10.9.0.0/16"];
		await mockPrisma.edgeSettings.create({ data: { databaseConfigId: "db_current", waf } });
		expect((await unblock("10.9.0.0/16")).status).toBe(200);
		expect(deny()).toEqual([]);
	});

	it("refuses a missing or malformed address", async () => {
		expect((await call(Blocked.DELETE, new Request(BASE, { method: "DELETE" }))).status).toBe(400);
		expect((await unblock("nope")).status).toBe(400);
	});
});

describe("helpers", () => {
	it("spells one address one way", () => {
		expect(canonicalAddress("203.0.113.7/32")).toBe("203.0.113.7");
		expect(canonicalAddress("2001:DB8::1/128")).toBe("2001:db8::1");
		expect(canonicalAddress("203.0.113.0/24")).toBe("203.0.113.0/24");
	});
	it("allows public addresses and narrow networks", () => {
		expect(blockRefusal("203.0.113.7")).toBeNull();
		expect(blockRefusal("203.0.0.0/16")).toBeNull();
		expect(blockRefusal("2001:db8:1::/48")).toBeNull();
	});
});
