/**
 * @jest-environment node
 *
 * SHIELD: honeypot routes (mock harness copied from edge-firewall.test.ts).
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

const mockDb: { tokens: Row[]; instances: Row[]; settings: Row[]; devices: Row[]; firewall: Row[]; hp: Row[] } = { tokens: [], instances: [], settings: [], devices: [], firewall: [], hp: [] };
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
	edgeHoneypotSettings: mockTable("hp", () => ({})),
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

jest.mock("@/lib/platform/traces/clickhouse-read", () => ({
	traceReadScope: jest.fn(async () => ({ table: "otel_traces" })),
	queryScopedTracesSql: jest.fn(async () => ({ data: [
		{ time: "2026-11-20 10:00:00", client: "198.51.100.0/24", surface: "web", kind: "path", level: 2, decoy: "/{word}/_internal/{crumb}", state: "fresh", owner: "5330e5f83644", foreign: false, decision: "monitored" },
		{ time: "2026-11-20 10:05:00", client: "203.0.113.0/24", surface: "web", kind: "path", level: 3, decoy: "/{word}/_internal/{crumb}", state: "fresh", owner: "5330e5f83644", foreign: true, decision: "blocked" },
	] })),
}));

import * as Honeypots from "@/app/api/edge/honeypots/route";
// SHIELD: Edge firewall rules — saved through Security → Rules now; the old PUT answers 410.
import * as RulesHoneypots from "@/app/api/security/rules/honeypots/route";
import * as Heartbeat from "@/app/api/edge/heartbeat/route";
import * as Enroll from "@/app/api/edge/enroll/route";
import * as Tokens from "@/app/api/edge/enrollment-tokens/route";
import { COLLECTOR_TOKEN_HEADER } from "@/lib/platform/collector/enrollment";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { isDatabaseConfigReadOnly } from "@/lib/offboarding/lifecycle";
import { edgeHoneypotsFor } from "@/lib/platform/edge/honeypots-store";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const BASE = "https://app.shield360.ai";
const PATH = "/api/edge/honeypots";
const NEW_PATH = "/api/security/rules/honeypots";
const call = (handler: unknown, request: Request, context: unknown = {}) => (handler as (r: Request, c: unknown) => Promise<Response>)(request, context);
const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
	new Request(`${BASE}${path}`, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
const asSession = (databaseConfigId: string) => mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_admin", databaseConfigId }]);

beforeEach(() => {
	jest.clearAllMocks();
	for (const k of Object.keys(mockDb) as (keyof typeof mockDb)[]) mockDb[k].length = 0;
	requireRouteAccess.mockResolvedValue(null);
	asSession("db_current");
	mocked(isDatabaseConfigReadOnly).mockResolvedValue(false);
	mockConsume.mockResolvedValue({ allowed: true, resetMs: 0 });
	process.env.SHIELD360_VAULT_ENCRYPTION_KEY = process.env.SHIELD360_VAULT_ENCRYPTION_KEY || "k".repeat(64);
});

describe("GET/PUT /api/edge/honeypots", () => {
	it("needs collector.read to read and collector.manage to save", async () => {
		await call(Honeypots.GET, new Request(`${BASE}${PATH}`));
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.read", expect.anything());
		requireRouteAccess.mockResolvedValue(Response.json({ err: "Forbidden" }, { status: 403 }));
		const res = await call(Honeypots.PUT, send("PUT", PATH, { enabled: true, mode: "block" }));
		expect(res.status).toBe(403);
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.manage", expect.anything());
		expect(mockDb.hp).toHaveLength(0);
	});


	it("the old route answers a save with 410 and where it moved, and saves nothing", async () => {
		for (const body of [{ enabled: true, mode: "block" }, "{nope"]) {
			const res = await call(Honeypots.PUT, send("PUT", PATH, body));
			expect(res.status).toBe(410);
			expect(await res.json()).toMatchObject({ moved: "/api/security/rules/honeypots" });
		}
		expect(mockDb.hp).toHaveLength(0);
	});

	it("the new route needs collector.read to read and collector.manage to save", async () => {
		await call(RulesHoneypots.GET, new Request(`${BASE}/api/security/rules/honeypots`));
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.read", expect.anything());
		requireRouteAccess.mockResolvedValue(Response.json({ err: "Forbidden" }, { status: 403 }));
		const res = await call(RulesHoneypots.PUT, send("PUT", "/api/security/rules/honeypots", { enabled: true, mode: "block" }));
		expect(res.status).toBe(403);
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.manage", expect.anything());
		expect(mockDb.hp).toHaveLength(0);
	});
	it("saves in the session's environment only, creates the secret once, never returns it, and Edge's policy carries it", async () => {
		expect(await edgeHoneypotsFor("db_current")).toBeUndefined();
		const res = await call(RulesHoneypots.PUT, send("PUT", NEW_PATH, { enabled: true, mode: "block" }));
		expect(res.status).toBe(200);
		const text = JSON.stringify(await res.json());
		expect(mockDb.hp).toHaveLength(1);
		const stored = mockDb.hp[0].secret as string;
		expect(stored).not.toMatch(/^[A-Za-z0-9_-]{43}$/); // encrypted at rest
		const section = (await edgeHoneypotsFor("db_current")) as { secret: string; mode: string; enabled: boolean };
		expect(section).toMatchObject({ enabled: true, mode: "block" });
		expect(section.secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(text).not.toContain(section.secret);
		await call(RulesHoneypots.PUT, send("PUT", NEW_PATH, { enabled: false, mode: "monitor" }));
		expect(mockDb.hp[0].secret).toBe(stored); // kept, so crumbs stay verifiable
		expect(await edgeHoneypotsFor("db_current")).not.toHaveProperty("secret"); // off: no secret sent
		expect(await edgeHoneypotsFor("db_other")).toBeUndefined();
		const got = (await (await call(RulesHoneypots.GET, new Request(`${BASE}${NEW_PATH}`))).json()) as Record<string, any>;
		expect(JSON.stringify(got)).not.toContain(section.secret);
		expect(got.view.linkedActors).toBe(1);
		expect(got.view.actors[0].trail).toHaveLength(2);
	});

	it("returns 400 for malformed or invalid input and saves nothing", async () => {
		for (const body of ["{nope", [], { enabled: "yes" }, { enabled: true, mode: "loud" }, { enabled: true, secret: "x" }]) {
			const res = await call(RulesHoneypots.PUT, send("PUT", NEW_PATH, body));
			expect([body, res.status]).toEqual([body, 400]);
		}
		expect(mockDb.hp).toHaveLength(0);
	});
});

describe("heartbeat honeypots section", () => {
	it("records what the instance reports and drops a malformed section", async () => {
		const token = ((await (await call(Tokens.POST, send("POST", "/api/edge/enrollment-tokens", { name: "prod" }))).json()) as { enrollmentToken: string }).enrollmentToken;
		const enrolled = (await (await call(Enroll.POST, send("POST", "/api/edge/enroll", { token, name: "edge-a", version: "1.5.0", hostname: "h" }))).json()) as { token: string; instanceId: string };
		const honeypots = { enabled: true, mode: "block", crumbs: true, ports: ["0.0.0.0:2223"], hits: 3, blocked: 1 };
		const beat = { version: "1.5.0", health: "ok", policyVersion: "p", routes: [], counters: {}, capabilities: ["honeypots"], honeypots };
		const post = (b: unknown) => call(Heartbeat.POST, send("POST", "/api/edge/heartbeat", b, { [COLLECTOR_TOKEN_HEADER]: enrolled.token }));
		expect((await post(beat)).status).toBe(200);
		const row = mockDb.instances.find((i) => i.id === enrolled.instanceId)!;
		expect(row.honeypots).toMatchObject({ mode: "block", hits: 3 });
		expect((await post({ ...beat, honeypots: { enabled: true, mode: "loud" } })).status).toBe(200);
		expect(row.honeypots).not.toMatchObject({ mode: "block" });
	});
});
