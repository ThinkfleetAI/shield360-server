/**
 * @jest-environment node
 *
 * SHIELD: Edge network firewall routes (mock harness copied from edge-firewall.test.ts).
 *
 *   - Enrollment tokens, instances and settings (session): collector.read
 *     lists, collector.manage makes, revokes and saves; everything is scoped
 *     to the session's environment; a token is shown once, stored as a hash
 *     and kept out of the audit log; malformed input is a 400.
 *   - Enroll (no session): the token is the credential; the instance lands
 *     in the token's environment as a collector device of kind "edge"; every
 *     enrollment and refusal of a known token is audited without a secret.
 *   - Heartbeat (collector token): only an Edge device may send one, and it
 *     updates only its own instance in its own environment.
 *
 * SHIELD: Edge firewall rules — the rules moved into the rules engine and the
 * groups are its IP sets: PUT here answers 410 (still authorized first), the
 * old rows move into the rule set on the first policy fetch and Edge gets the
 * very same section; IP sets are saved through /api/security/rules/ip-sets.
 */

type Row = Record<string, any>;

const mockDb: { tokens: Row[]; instances: Row[]; settings: Row[]; devices: Row[]; firewall: Row[]; netfw: Row[]; versions: Row[] } = { tokens: [], instances: [], settings: [], devices: [], firewall: [], netfw: [], versions: [] };
let mockSeq = 0;

function mockMatch(row: Row, where: any): boolean {
	if (!where) return true;
	for (const [k, v] of Object.entries(where)) {
		if (v === null) {
			if (row[k] !== null && row[k] !== undefined) return false;
		} else if (v && typeof v === "object" && !(v instanceof Date)) {
			if ("in" in (v as any) && !(v as any).in.includes(row[k])) return false;
		} else if (row[k] !== v) return false;
	}
	return true;
}

function mockPick(row: Row, select?: Record<string, boolean>) {
	if (!select) return { ...row };
	return Object.fromEntries(Object.keys(select).map((k) => [k, row[k]]));
}

function mockTable(name: keyof typeof mockDb, defaults: () => Row) {
	return {
		create: jest.fn(async ({ data, select }: any) => {
			const row = { id: `${name}_${++mockSeq}`, ...defaults(), ...data };
			mockDb[name].push(row);
			return mockPick(row, select);
		}),
		findUnique: jest.fn(async ({ where, select }: any) => {
			const row = mockDb[name].find((r) => mockMatch(r, where));
			return row ? mockPick(row, select) : null;
		}),
		findFirst: jest.fn(async ({ where, select }: any) => {
			const row = mockDb[name].find((r) => mockMatch(r, where));
			return row ? mockPick(row, select) : null;
		}),
		findMany: jest.fn(async ({ where, select }: any = {}) => mockDb[name].filter((r) => mockMatch(r, where)).map((r) => mockPick(r, select))),
		count: jest.fn(async ({ where }: any) => mockDb[name].filter((r) => mockMatch(r, where)).length),
		update: jest.fn(async ({ where, data }: any) => {
			const row = mockDb[name].find((r) => mockMatch(r, where));
			if (row) {
				for (const [k, v] of Object.entries(data)) row[k] = v && typeof v === "object" && "increment" in (v as any) ? (row[k] || 0) + (v as any).increment : v;
			}
			return row;
		}),
		updateMany: jest.fn(async ({ where, data }: any) => {
			const hit = mockDb[name].filter((r) => mockMatch(r, where));
			hit.forEach((r) => Object.assign(r, data));
			return { count: hit.length };
		}),
		upsert: jest.fn(async ({ where, create, update }: any) => {
			const row = mockDb[name].find((r) => mockMatch(r, where));
			if (row) Object.assign(row, update);
			else mockDb[name].push({ ...create });
			return row || create;
		}),
	};
}

const mockPrisma: any = {
	edgeEnrollmentToken: mockTable("tokens", () => ({ createdAt: new Date(), expiresAt: null, revokedAt: null, lastUsedAt: null, enrollCount: 0 })),
	edgeInstance: mockTable("instances", () => ({ enrolledAt: new Date(), lastHeartbeatAt: null, version: "", health: "unknown", policyVersion: "", routes: [], counters: {} })),
	edgeSettings: mockTable("settings", () => ({})),
	edgeFirewallSettings: mockTable("firewall", () => ({})),
	edgeNetworkFirewallSettings: mockTable("netfw", () => ({})),
	securityRuleSetVersion: {
		findFirst: jest.fn(async ({ where }: any) => {
			const rows = mockDb.versions.filter((r) => mockMatch(r, where)).sort((a, b) => b.version - a.version);
			return rows[0] ? { ...rows[0] } : null;
		}),
		create: jest.fn(async ({ data }: any) => {
			if (mockDb.versions.some((r) => r.databaseConfigId === data.databaseConfigId && r.version === data.version)) throw new Error("unique");
			const row = { id: `v_${++mockSeq}`, createdAt: new Date(), ...data };
			mockDb.versions.push(row);
			return { ...row };
		}),
	},
	raspCustomRule: { count: jest.fn(async () => 0), findMany: jest.fn(async () => []), deleteMany: jest.fn(async () => ({ count: 0 })) },
	collectorDevice: mockTable("devices", () => ({ revokedAt: null, lastSeenAt: new Date(), username: "" })),
};
mockPrisma.$transaction = jest.fn(async (fn: (tx: unknown) => unknown) => fn(mockPrisma));
mockPrisma.$queryRaw = jest.fn(async () => []);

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
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/offboarding/lifecycle", () => ({ isDatabaseConfigReadOnly: jest.fn(async () => false) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_admin", organisationId: "org_a" })),
	organisationOfConfig: jest.fn(async (id: string) => `org_of_${id}`),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
const mockConsume = jest.fn(async (_bucket: string, _limit?: number, _windowMs?: number) => ({ allowed: true, resetMs: 0 }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: mockConsume }) }));

import * as NetworkFirewall from "@/app/api/edge/network-firewall/route";
import * as Heartbeat from "@/app/api/edge/heartbeat/route";
import * as Enroll from "@/app/api/edge/enroll/route";
import * as Tokens from "@/app/api/edge/enrollment-tokens/route";
import { COLLECTOR_TOKEN_HEADER } from "@/lib/platform/collector/enrollment";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { isDatabaseConfigReadOnly } from "@/lib/offboarding/lifecycle";
import { edgeNetworkFirewallFor } from "@/lib/platform/edge/network-firewall-store";
import * as IpSets from "@/app/api/security/rules/ip-sets/route";
import { edgeNetworkFirewallPolicy } from "@/lib/platform/edge/network-firewall";
import { getRuleSet } from "@/lib/security/rules/store";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const BASE = "https://app.shield360.ai";
const PATH = "/api/edge/network-firewall";
const call = (handler: unknown, request: Request, context: unknown = {}) => (handler as (r: Request, c: unknown) => Promise<Response>)(request, context);
const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
	new Request(`${BASE}${path}`, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
const asSession = (databaseConfigId: string) => mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_admin", databaseConfigId }]);
const https = { id: "sg-1", direction: "inbound", priority: 10, action: "allow", protocol: "tcp", fromPort: 443, toPort: 443, icmpType: null, cidrs: [], groups: ["web"], countries: [], signedInGroups: null, newPerMinute: null, description: "HTTPS" };
const settings = { groups: [{ name: "web", description: "", addresses: ["10.1.0.0/24"] }], rules: [https] };

beforeEach(() => {
	jest.clearAllMocks();
	for (const k of Object.keys(mockDb) as (keyof typeof mockDb)[]) mockDb[k].length = 0;
	requireRouteAccess.mockResolvedValue(null);
	asSession("db_current");
	mocked(isDatabaseConfigReadOnly).mockResolvedValue(false);
	mockConsume.mockResolvedValue({ allowed: true, resetMs: 0 });
});

describe("GET/PUT /api/edge/network-firewall", () => {
	it("needs collector.read to read and collector.manage even for the 410", async () => {
		await call(NetworkFirewall.GET, new Request(`${BASE}${PATH}`));
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.read", expect.anything());
		requireRouteAccess.mockResolvedValue(Response.json({ err: "Forbidden" }, { status: 403 }));
		const res = await call(NetworkFirewall.PUT, send("PUT", PATH, settings));
		expect(res.status).toBe(403);
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.manage", expect.anything());
		expect(mockDb.netfw).toHaveLength(0);
	});

	it("answers a save with 410 and where it moved, and saves nothing", async () => {
		for (const body of [settings, "{nope"]) {
			const res = await call(NetworkFirewall.PUT, send("PUT", PATH, body));
			expect(res.status).toBe(410);
			expect(await res.json()).toMatchObject({ moved: "/api/security/rules" });
		}
		expect(mockDb.netfw).toHaveLength(0);
		expect(mockDb.versions).toHaveLength(0);
	});

	it("moves the old rules into the rule set on the first policy fetch, and Edge gets the very same section", async () => {
		mockDb.netfw.push({ databaseConfigId: "db_current", groups: settings.groups, rules: settings.rules });
		const before = edgeNetworkFirewallPolicy(settings as never, null);
		const served = await edgeNetworkFirewallFor("db_current", "inst_1");
		expect(served).toEqual(before);
		// Moved: one imported version holding an Edge firewall rule with the same Edge id; the old table is empty and stamped.
		expect(mockDb.versions).toHaveLength(1);
		expect(mockDb.versions[0]).toMatchObject({ databaseConfigId: "db_current", change: "imported", source: "import" });
		const { set } = await getRuleSet("db_current");
		expect(set.rules).toEqual([expect.objectContaining({ name: "HTTPS", note: "HTTPS", action: { type: "allow" }, threat: expect.objectContaining({ kind: "edge_firewall", edgeId: "sg-1", priority: 10, ipSets: ["web"], fromPort: 443 }) })]);
		const row = mockDb.netfw[0];
		expect(row.rules).toEqual([]);
		expect(row.rulesMovedAt).toBeInstanceOf(Date);
		// Served again from the rule set: unchanged, and nothing moves twice.
		expect(await edgeNetworkFirewallFor("db_current", "inst_1")).toEqual(before);
		expect(mockDb.versions).toHaveLength(1);
		// The old read keeps its shape for old readers.
		const got = (await (await call(NetworkFirewall.GET, new Request(`${BASE}${PATH}`))).json()) as { settings: { rules: { id: string }[] }; movedAt: string | null };
		expect(got.settings.rules.map((r) => r.id)).toEqual(["sg-1"]);
		expect(got.movedAt).toEqual(expect.any(String));
		// Another environment has nothing.
		expect(await edgeNetworkFirewallFor("db_other")).toBeUndefined();
	});
});

describe("GET/PUT /api/security/rules/ip-sets", () => {
	const IP = "/api/security/rules/ip-sets";
	it("needs collector.read to read and collector.manage to save", async () => {
		await call(IpSets.GET, new Request(`${BASE}${IP}`));
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.read", expect.anything());
		requireRouteAccess.mockResolvedValue(Response.json({ err: "Forbidden" }, { status: 403 }));
		expect((await call(IpSets.PUT, send("PUT", IP, { ipSets: settings.groups }))).status).toBe(403);
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.manage", expect.anything());
		expect(mockDb.netfw).toHaveLength(0);
	});

	it("saves IP sets in the session's environment only", async () => {
		const res = await call(IpSets.PUT, send("PUT", IP, { ipSets: settings.groups }));
		expect(res.status).toBe(200);
		expect(mockDb.netfw).toEqual([expect.objectContaining({ databaseConfigId: "db_current", groups: settings.groups, updatedByUserId: "user_admin" })]);
		const got = (await (await call(IpSets.GET, new Request(`${BASE}${IP}`))).json()) as { ipSets: unknown };
		expect(got.ipSets).toEqual(settings.groups);
		asSession("db_other");
		expect(((await (await call(IpSets.GET, new Request(`${BASE}${IP}`))).json()) as { ipSets: unknown[] }).ipSets).toEqual([]);
	});

	it("returns 400 for malformed or invalid input and saves nothing", async () => {
		const cases: unknown[] = ["{nope", [], { ipSets: "x" }, { ipSets: [], rules: [] }, { ipSets: [{ name: "Bad Name", addresses: ["10.0.0.0/8"] }] }, { ipSets: [{ name: "web", addresses: ["nope"] }] }, { ipSets: [{ name: "web", addresses: [] }] }];
		for (const body of cases) {
			const res = await call(IpSets.PUT, send("PUT", IP, body));
			expect([body, res.status]).toEqual([body, 400]);
		}
		expect(mockDb.netfw).toHaveLength(0);
	});

	it("refuses to remove an IP set an Edge firewall rule still names (409)", async () => {
		mockDb.netfw.push({ databaseConfigId: "db_current", groups: settings.groups, rules: settings.rules });
		await edgeNetworkFirewallFor("db_current");
		const res = await call(IpSets.PUT, send("PUT", IP, { ipSets: [] }));
		expect(res.status).toBe(409);
		expect(await res.json()).toMatchObject({ problem: "ip_set_in_use" });
		expect(mockDb.netfw[0].groups).toEqual(settings.groups);
	});
});

describe("heartbeat networkFirewall section", () => {
	it("records what the instance reports, drops a malformed section, and shows it in GET", async () => {
		const token = ((await (await call(Tokens.POST, send("POST", "/api/edge/enrollment-tokens", { name: "prod" }))).json()) as { enrollmentToken: string }).enrollmentToken;
		const enrolled = (await (await call(Enroll.POST, send("POST", "/api/edge/enroll", { token, name: "edge-a", version: "1.5.0", hostname: "h" }))).json()) as { token: string; instanceId: string };
		const networkFirewall = { state: "confirmed", mode: "host", version: "v1", inbound: ["sg-1"], outbound: [], hits: [{ id: "sg-1", packets: 4, bytes: 200 }], blocked: 0, quarantined: 0, issues: ["Rule geo is not in force until it can be checked (failure: closed)."] };
		const beat = { version: "1.5.0", health: "ok", policyVersion: "p", routes: [], counters: {}, capabilities: ["network_firewall"], networkFirewall };
		const post = (b: unknown) => call(Heartbeat.POST, send("POST", "/api/edge/heartbeat", b, { [COLLECTOR_TOKEN_HEADER]: enrolled.token }));
		expect((await post(beat)).status).toBe(200);
		const row = mockDb.instances.find((i) => i.id === enrolled.instanceId)!;
		expect(row.networkFirewall).toMatchObject({ state: "confirmed", issues: networkFirewall.issues });
		row.lastHeartbeatAt = new Date();
		const got = (await (await call(NetworkFirewall.GET, new Request(`${BASE}${PATH}`))).json()) as { instances: { networkFirewall: { inbound: string[] } }[] };
		expect(got.instances[0].networkFirewall.inbound).toEqual(["sg-1"]);
		expect((await post({ ...beat, networkFirewall: { state: "confirmed", inbound: ["<x>"] } })).status).toBe(200);
		expect(row.networkFirewall).not.toMatchObject({ state: "confirmed" });
	});
});
