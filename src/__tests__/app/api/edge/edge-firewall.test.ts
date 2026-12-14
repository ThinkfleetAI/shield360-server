/**
 * @jest-environment node
 *
 * SHIELD: Edge firewall routes (copied mock harness from edge-routes.test.ts).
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
 */

type Row = Record<string, any>;

const mockDb: { tokens: Row[]; instances: Row[]; settings: Row[]; devices: Row[]; firewall: Row[] } = { tokens: [], instances: [], settings: [], devices: [], firewall: [] };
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
	securityRuleSetVersion: { findFirst: jest.fn(async () => null) },
	collectorDevice: mockTable("devices", () => ({ revokedAt: null, lastSeenAt: new Date(), username: "" })),
};
mockPrisma.$transaction = jest.fn(async (fn: (tx: unknown) => unknown) => fn(mockPrisma));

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

import * as Firewall from "@/app/api/edge/firewall/route";
// SHIELD: Edge firewall rules — saved through Security → Rules now; the old PUT answers 410.
import * as Listeners from "@/app/api/security/rules/edge-listeners/route";
import * as Heartbeat from "@/app/api/edge/heartbeat/route";
import * as Enroll from "@/app/api/edge/enroll/route";
import * as Tokens from "@/app/api/edge/enrollment-tokens/route";
import { COLLECTOR_TOKEN_HEADER } from "@/lib/platform/collector/enrollment";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { isDatabaseConfigReadOnly } from "@/lib/offboarding/lifecycle";
import { edgeFirewallFor, edgeSignInCaFor } from "@/lib/platform/edge/firewall-store";
import * as SignInCa from "@/app/api/edge/firewall/sign-in-ca/route";
import { edgeSignInCaPolicy, liveRevocations, SIGN_IN_REVOKE_KEEP_MS } from "@/lib/platform/edge/sign-in-ca";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const BASE = "https://app.shield360.ai";
const call = (handler: unknown, request: Request, context: unknown = {}) => (handler as (r: Request, c: unknown) => Promise<Response>)(request, context);
const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
	new Request(`${BASE}${path}`, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
const asSession = (databaseConfigId: string) => mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_admin", databaseConfigId }]);
const ssh = { name: "ssh", protocol: "tcp", port: 22, bind: "", upstream: "10.0.1.20:22", failure: "closed", allowFrom: ["203.0.113.0/24"], idleMinutes: null, maxHours: null };

beforeEach(() => {
	jest.clearAllMocks();
	for (const k of Object.keys(mockDb) as (keyof typeof mockDb)[]) mockDb[k].length = 0;
	requireRouteAccess.mockResolvedValue(null);
	asSession("db_current");
	mocked(isDatabaseConfigReadOnly).mockResolvedValue(false);
	mockConsume.mockResolvedValue({ allowed: true, resetMs: 0 });
});

describe("GET/PUT /api/edge/firewall", () => {
	it("needs collector.read to read and collector.manage to save", async () => {
		await call(Firewall.GET, new Request(`${BASE}/api/edge/firewall`));
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.read", expect.anything());
		requireRouteAccess.mockResolvedValue(Response.json({ err: "Forbidden" }, { status: 403 }));
		const res = await call(Firewall.PUT, send("PUT", "/api/edge/firewall", { listeners: [ssh] }));
		expect(res.status).toBe(403);
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.manage", expect.anything());
		expect(mockDb.firewall).toHaveLength(0);
	});


	it("the old route answers a save with 410 and where it moved, and saves nothing", async () => {
		for (const body of [{ listeners: [ssh] }, "{nope"]) {
			const res = await call(Firewall.PUT, send("PUT", "/api/edge/firewall", body));
			expect(res.status).toBe(410);
			expect(await res.json()).toMatchObject({ moved: "/api/security/rules/edge-listeners" });
		}
		expect(mockDb.firewall).toHaveLength(0);
	});

	it("the new route needs collector.read to read and collector.manage to save", async () => {
		await call(Listeners.GET, new Request(`${BASE}/api/security/rules/edge-listeners`));
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.read", expect.anything());
		requireRouteAccess.mockResolvedValue(Response.json({ err: "Forbidden" }, { status: 403 }));
		const res = await call(Listeners.PUT, send("PUT", "/api/security/rules/edge-listeners", { listeners: [ssh] }));
		expect(res.status).toBe(403);
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.manage", expect.anything());
		expect(mockDb.firewall).toHaveLength(0);
	});
	it("saves valid listeners in the session's environment only, and they reach Edge's policy", async () => {
		const res = await call(Listeners.PUT, send("PUT", "/api/security/rules/edge-listeners", { listeners: [ssh] }));
		expect(res.status).toBe(200);
		expect(mockDb.firewall).toEqual([expect.objectContaining({ databaseConfigId: "db_current", updatedByUserId: "user_admin" })]);
		const got = (await (await call(Listeners.GET, new Request(`${BASE}/api/security/rules/edge-listeners`))).json()) as { settings: { listeners: unknown[] } };
		expect(got.settings.listeners).toEqual([ssh]);
		const section = await edgeFirewallFor("db_current");
		expect(section).toMatchObject({ listeners: [{ name: "ssh", listen: ":22", upstream: "10.0.1.20:22" }] });
		expect(await edgeFirewallFor("db_other")).toBeUndefined();
	});

	it("returns 400 for malformed or invalid input and saves nothing", async () => {
		const cases: unknown[] = ["{nope", [], { listeners: "x" }, { listeners: [{ ...ssh, upstream: "db.internal:5432" }] }, { listeners: [{ ...ssh, allowFrom: ["nope"] }] }, { listeners: [ssh], extra: 1 }];
		for (const body of cases) {
			const res = await call(Listeners.PUT, send("PUT", "/api/security/rules/edge-listeners", body));
			expect([body, res.status]).toEqual([body, 400]);
		}
		const res = await call(Listeners.PUT, send("PUT", "/api/security/rules/edge-listeners", { listeners: [{ ...ssh, upstream: "db:22" }] }));
		expect(((await res.json()) as { err: string }).err).toMatch(/Listener 1: forward to an IP address/);
		expect(mockDb.firewall).toHaveLength(0);
	});
});

describe("heartbeat firewall section", () => {
	it("records what the instance reports, drops a malformed section, and shows it in GET", async () => {
		const token = ((await (await call(Tokens.POST, send("POST", "/api/edge/enrollment-tokens", { name: "prod" }))).json()) as { enrollmentToken: string }).enrollmentToken;
		const enrolled = (await (await call(Enroll.POST, send("POST", "/api/edge/enroll", { token, name: "edge-a", version: "1.4.0", hostname: "h" }))).json()) as { token: string; instanceId: string };
		const firewall = { version: "v1", listeners: [{ name: "ssh", protocol: "tcp", port: 22, origin: "file", state: "listening", failure: "closed", rules: 1, networkRules: [], active: 0, accepted: 0, refused: 0 }], issues: ["Listener db could not open TCP :5432 (address already in use)."] };
		const beat = { version: "1.4.0", health: "ok", policyVersion: "p", routes: [], counters: {}, capabilities: ["l4_firewall"], firewall };
		const post = (b: unknown) => call(Heartbeat.POST, send("POST", "/api/edge/heartbeat", b, { [COLLECTOR_TOKEN_HEADER]: enrolled.token }));
		expect((await post(beat)).status).toBe(200);
		const row = mockDb.instances.find((i) => i.id === enrolled.instanceId)!;
		expect(row.firewall).toMatchObject({ version: "v1", issues: firewall.issues });
		mockDb.instances.find((i) => i.id === enrolled.instanceId)!.lastHeartbeatAt = new Date();
		const got = (await (await call(Firewall.GET, new Request(`${BASE}/api/edge/firewall`))).json()) as { instances: { firewall: { issues: string[] } }[] };
		expect(got.instances[0].firewall.issues).toEqual(firewall.issues);
		// A section that is not what Edge sends is dropped; the heartbeat is still recorded.
		expect((await post({ ...beat, firewall: { listeners: [{ name: "BAD" }] } })).status).toBe(200);
		expect(row.firewall).not.toMatchObject({ version: "v1" });
	});
});

describe("L4 sign-in CA: rotation and revocation", () => {
	const url = "/api/edge/firewall/sign-in-ca";
	it("reads with collector.read and changes with collector.manage; a refusal changes nothing", async () => {
		await call(SignInCa.GET, new Request(`${BASE}${url}`));
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.read", expect.anything());
		requireRouteAccess.mockResolvedValue(Response.json({ err: "Forbidden" }, { status: 403 }));
		expect((await call(SignInCa.POST, send("POST", url, { op: "rotate" }))).status).toBe(403);
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.manage", expect.anything());
		expect(mockDb.firewall).toHaveLength(0);
	});

	it("malformed JSON, an unknown op and a bad serial are 400s", async () => {
		expect((await call(SignInCa.POST, send("POST", url, "{nope"))).status).toBe(400);
		expect((await call(SignInCa.POST, send("POST", url, { op: "nuke" }))).status).toBe(400);
		const bad = await call(SignInCa.POST, send("POST", url, { op: "revoke", serial: "not-hex" }));
		expect(bad.status).toBe(400);
		expect((await bad.json()).field).toBe("serial");
		expect(mockDb.firewall).toHaveLength(0);
	});

	it("revoke and rotate reach Edge in the policy, scoped to the session's environment", async () => {
		const r1 = await call(SignInCa.POST, send("POST", url, { op: "revoke", serial: "0A1B2C" }));
		expect(r1.status).toBe(200);
		expect((await r1.json()).revoked).toEqual([expect.objectContaining({ serial: "0a1b2c" })]);
		expect(await edgeSignInCaFor("db_current")).toEqual({ revoked: ["0a1b2c"] });
		expect(await edgeSignInCaFor("db_other")).toBeUndefined();
		const r2 = await call(SignInCa.POST, send("POST", url, { op: "rotate" }));
		expect(r2.status).toBe(200);
		const section = await edgeSignInCaFor("db_current");
		// A rotation makes the old revocations moot.
		expect(section).toEqual({ rotate: expect.any(String) });
	});

	it("drops revocations once no certificate could still be valid, and dedupes", () => {
		const now = new Date("2026-11-20T12:00:00Z");
		const old = new Date(now.getTime() - SIGN_IN_REVOKE_KEEP_MS - 1000).toISOString();
		const live = liveRevocations([{ serial: "aa", at: old }, { serial: "bb", at: now.toISOString() }, { serial: "zz", at: now.toISOString() }, null], now);
		expect(live.map((r) => r.serial)).toEqual(["bb"]);
		expect(edgeSignInCaPolicy(null, [])).toBeUndefined();
		expect(edgeSignInCaPolicy(null, [...live, ...live])).toEqual({ revoked: ["bb"] });
	});
});
