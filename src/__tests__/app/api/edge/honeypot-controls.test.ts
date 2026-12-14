/**
 * @jest-environment node
 *
 * SHIELD: honeypot controls — the panel's settings parsed strictly, schema 2
 * sent only to an Edge that reads it, today's decoys made with the same HMAC
 * crumbs for the reserved test identity, collisions in plain sentences, the
 * routes' RBAC and audit, a test run that only ever names the test identity,
 * and Defend's floor (a trap hit always blocks).
 */

const mockHp: Record<string, any>[] = [];
const mockPrisma: any = {
	edgeHoneypotSettings: {
		findUnique: jest.fn(async ({ where, select }: any) => {
			const row = mockHp.find((r) => r.databaseConfigId === where.databaseConfigId);
			if (!row) return null;
			return select ? Object.fromEntries(Object.keys(select).map((k) => [k, row[k]])) : { ...row };
		}),
		create: jest.fn(async ({ data }: any) => {
			mockHp.push({ controls: null, simulateId: null, simulateAt: null, simulateLevel: null, ...data });
			return data;
		}),
		update: jest.fn(async ({ where, data }: any) => Object.assign(mockHp.find((r) => r.databaseConfigId === where.databaseConfigId)!, data)),
		upsert: jest.fn(async ({ where, create, update }: any) => {
			const row = mockHp.find((r) => r.databaseConfigId === where.databaseConfigId);
			if (row) Object.assign(row, update);
			else mockHp.push({ controls: null, ...create });
			return row ?? create;
		}),
	},
	edgeInstance: { findMany: jest.fn(async () => [{ id: "i1", deviceId: "d1", name: "edge-prod", capabilities: ["honeypots.v2"], honeypots: { enabled: true, mode: "block", crumbs: true, ports: [], hits: 0, blocked: 0, issues: ["Decoy port :2222 (ssh) collides with a real listener on this machine, so it was not opened."] }, routes: [], counters: {}, enrolledAt: new Date(), lastHeartbeatAt: new Date() }]) },
	collectorDevice: { findMany: jest.fn(async () => [{ id: "d1", revokedAt: null, lastSeenAt: new Date() }]) },
	securityRuleSetVersion: { findFirst: jest.fn(async () => null) },
};
jest.mock("@/lib/prisma", () => ({ __esModule: true, get default() { return mockPrisma; } }));
const requireRouteAccess = jest.fn();
jest.mock("@/lib/access/route-access", () => ({ requireRouteAccess: (...a: unknown[]) => requireRouteAccess(...a) }));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/offboarding/lifecycle", () => ({ isDatabaseConfigReadOnly: jest.fn(async () => false) }));
const mockAudit = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_admin", organisationId: "org_a" })),
	organisationOfConfig: jest.fn(async (id: string) => `org_of_${id}`),
	writeAuditEvent: (...a: unknown[]) => mockAudit(...a),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn() }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({
	traceReadScope: jest.fn(async () => ({ table: "otel_traces" })),
	queryScopedTracesSql: jest.fn(async () => ({ data: [{ path: "/orders" }, { path: "/config.json" }, { path: "/cart" }], err: null })),
}));

import * as Controls from "@/app/api/edge/honeypots/controls/route";
import * as Simulate from "@/app/api/edge/honeypots/simulate/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { decoyCollisions, defaultHoneypotControls, honeypotV2Fields, parseHoneypotControls, portCollisions } from "@/lib/platform/edge/honeypot-controls";
import { decoyPreview, decoyWords, TEST_CLIENT } from "@/lib/platform/edge/honeypot-preview";
import { edgeHoneypotsFor, SIMULATE_WINDOW_MS } from "@/lib/platform/edge/honeypots-store";
import { Crumbs, fingerprint } from "@/lib/security/defend/crumb";
import { defendPolicyBody } from "@/lib/security/defend/policy";
import { encryptValue } from "@/utils/crypto";
import { collisionText, namedIssue } from "@/components/(playground)/security/rules/honeypot-text";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const BASE = "https://app.shield360.ai";
const call = (handler: unknown, request: Request) => (handler as (r: Request, c: unknown) => Promise<Response>)(request, {});
const send = (method: string, path: string, body?: unknown) => new Request(`${BASE}${path}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
const SECRET = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY";

beforeEach(() => {
	jest.clearAllMocks();
	mockHp.length = 0;
	requireRouteAccess.mockResolvedValue(null);
	mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_admin", databaseConfigId: "db_current" }]);
	process.env.SHIELD360_VAULT_ENCRYPTION_KEY = process.env.SHIELD360_VAULT_ENCRYPTION_KEY || "k".repeat(64);
});

const seed = (over: Record<string, unknown> = {}) => mockHp.push({ databaseConfigId: "db_current", enabled: true, mode: "block", secret: encryptValue(SECRET), updatedByUserId: "u", controls: null, simulateId: null, simulateAt: null, simulateLevel: null, ...over });

describe("settings", () => {
	it("parses strictly, every setting path", () => {
		const ok = parseHoneypotControls({
			placements: { mcp: false, ports: true },
			epochHours: 12,
			grace: 2,
			excludePaths: ["/checkout", "/display", "/checkout"],
			words: ["ledger"],
			learnWords: false,
			disabledDecoys: ["/config.json"],
			blockTtlMinutes: 30,
			levelTtlMinutes: { "4": 1440, "1": null },
			ports: [{ listen: ":2222", service: "ssh" }],
			routes: { kiosk: { off: true }, shop: { excludePaths: ["/pay"] } },
		});
		expect(ok).toMatchObject({ ok: true, controls: { epochHours: 12, grace: 2, excludePaths: ["/checkout", "/display"], words: ["ledger"], learnWords: false, routes: { kiosk: { off: true, excludePaths: [] } } } });
		for (const [body, problem] of [
			[{ surprise: 1 }, "shape"],
			[{ placements: { teleport: true } }, "placement"],
			[{ epochHours: 0 }, "rotation"],
			[{ grace: 9 }, "rotation"],
			[{ excludePaths: ["checkout"] }, "path"],
			[{ words: ["API Keys"] }, "word"],
			[{ disabledDecoys: ["/etc/passwd"] }, "decoy"],
			[{ levelTtlMinutes: { "5": 10 } }, "ttl"],
			[{ blockTtlMinutes: 0 }, "ttl"],
			[{ ports: [{ listen: "2222", service: "ssh" }] }, "port"],
			[{ ports: [{ listen: ":2222", service: "telnet" }] }, "port"],
			[{ routes: { "Bad Name": { off: true } } }, "route"],
		] as const) {
			expect([body, parseHoneypotControls(body)]).toEqual([body, expect.objectContaining({ ok: false, problem })]);
		}
	});

	it("builds schema 2 fields; ports only when the placement is on", () => {
		const c = defaultHoneypotControls();
		c.ports = [{ listen: ":2222", service: "ssh" }];
		expect(honeypotV2Fields(c, null)).toMatchObject({ schema: 2, portsManaged: true, levelTtlSeconds: { "3": 14400, "4": 86400 } });
		expect(honeypotV2Fields(c, null)).not.toHaveProperty("ports");
		c.placements.ports = true;
		expect(honeypotV2Fields(c, { id: "test-1234abcd", maxLevel: 2 })).toMatchObject({ ports: [{ listen: ":2222", service: "ssh" }], simulate: { id: "test-1234abcd", maxLevel: 2 } });
	});
});

describe("today's decoys and collisions", () => {
	it("are made with the same crumbs, for the reserved test identity only, cut short", () => {
		const now = Date.parse("2026-11-21T12:00:00Z");
		const c = defaultHoneypotControls();
		const p = decoyPreview(Buffer.from(SECRET, "base64url"), c, ["/orders", "/cart"], now);
		const fp = fingerprint(TEST_CLIENT.ip, TEST_CLIENT.ua);
		const full = new Crumbs(Buffer.from(SECRET, "base64url"), 86_400, 1, () => now).token("p", fp);
		expect(p.crumbPath.endsWith(`/_internal/${full.slice(0, 6)}…`)).toBe(true);
		expect(p.crumbPath).not.toContain(full);
		expect(p.rotatesAt).toBe("2026-11-22T00:00:00.000Z");
		expect(decoyWords(c, ["/orders", "/api", "/cart"]).used).toEqual(["cart", "orders"]);
		expect(decoyWords({ ...c, learnWords: false, words: [] }, ["/orders"]).used).toEqual(["admin", "backup", "internal", "ops"]);
	});
	it("names a decoy path that shadows a real route, and a port that collides on an instance", () => {
		const c = defaultHoneypotControls();
		const found = decoyCollisions(c, ["/config.json", "/orders"]);
		expect(found).toEqual([{ kind: "decoy_path", subject: "/config.json", detail: "/config.json" }]);
		expect(collisionText(found[0])).toContain("Decoy /config.json collides with the real route /config.json");
		expect(decoyCollisions({ ...c, disabledDecoys: ["/config.json"] }, ["/config.json"])).toEqual([]);
		c.ports = [{ listen: ":2222", service: "ssh" }];
		const ports = portCollisions(c, [{ name: "edge-prod", issues: ["Decoy port :2222 (ssh) collides with a real listener on this machine, so it was not opened."] }]);
		expect(collisionText(ports[0])).toBe("Decoy port :2222 collides with a real listener on edge-prod.");
		expect(namedIssue("edge-prod", "Decoy port :2222 (ssh) collides with a real listener on this machine, so it was not opened.")).toContain("on edge-prod");
	});
});

describe("schema 2 delivery", () => {
	it("sends schema 2 only to an Edge that reads it, and a test run only for 10 minutes", async () => {
		const now = new Date("2026-11-21T12:00:00Z");
		seed({ controls: { ...defaultHoneypotControls(), words: ["ledger"] }, simulateId: "test-0011223344556677", simulateAt: new Date(now.getTime() - 60_000), simulateLevel: 3 });
		const old = (await edgeHoneypotsFor("db_current", false, now))!;
		expect(old).not.toHaveProperty("schema");
		expect(old).not.toHaveProperty("simulate");
		expect(old.web).not.toHaveProperty("apiDocs");
		expect(old).toMatchObject({ epochSeconds: 86400, grace: 1, blockTtlSeconds: 3600 });
		const v2 = (await edgeHoneypotsFor("db_current", true, now))!;
		expect(v2).toMatchObject({ schema: 2, words: ["ledger"], simulate: { id: "test-0011223344556677", maxLevel: 3 }, web: { apiDocs: true } });
		expect(v2.version).not.toBe(old.version);
		const later = (await edgeHoneypotsFor("db_current", true, new Date(now.getTime() + SIMULATE_WINDOW_MS)))!;
		expect(later).not.toHaveProperty("simulate");
		// A row without controls keeps the old section exactly.
		mockHp[0].controls = null;
		expect(Object.keys((await edgeHoneypotsFor("db_current", true, now))!).sort()).toEqual(["enabled", "mode", "secret", "version"]);
	});
});

describe("routes", () => {
	it("read with collector.read, change with collector.manage, audited, strict", async () => {
		seed();
		const got = await call(Controls.GET, new Request(`${BASE}/api/edge/honeypots/controls`));
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.read", expect.anything());
		const body = (await got.json()) as any;
		expect(body.preview.crumbPath).toMatch(/\/_internal\/[a-z2-7]{6}…$/);
		expect(body.collisions.map((c: { subject: string }) => c.subject)).toContain("/config.json");
		expect(JSON.stringify(body)).not.toContain(SECRET);
		requireRouteAccess.mockResolvedValue(Response.json({ err: "Forbidden" }, { status: 403 }));
		expect((await call(Controls.PUT, send("PUT", "/api/edge/honeypots/controls", { words: ["ledger"] }))).status).toBe(403);
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.manage", expect.anything());
		expect(mockHp[0].controls).toBeNull();
		requireRouteAccess.mockResolvedValue(null);
		expect((await call(Controls.PUT, send("PUT", "/api/edge/honeypots/controls", { words: ["ledger"] }))).status).toBe(200);
		expect(mockHp[0].controls.words).toEqual(["ledger"]);
		expect(mockAudit).toHaveBeenCalled();
		for (const bad of ["{nope", [], { words: ["API"] }, { surprise: true }]) expect((await call(Controls.PUT, send("PUT", "/api/edge/honeypots/controls", bad))).status).toBe(400);
	});

	it("a test run needs collector.manage, is audited, and only names the reserved test identity", async () => {
		requireRouteAccess.mockResolvedValue(Response.json({ err: "Forbidden" }, { status: 403 }));
		expect((await call(Simulate.POST, send("POST", "/api/edge/honeypots/simulate", { maxLevel: 4 }))).status).toBe(403);
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.manage", expect.anything());
		requireRouteAccess.mockResolvedValue(null);
		expect((await call(Simulate.POST, send("POST", "/api/edge/honeypots/simulate", { maxLevel: 4 }))).status).toBe(409); // nothing set yet
		seed();
		for (const bad of [{ maxLevel: 9 }, { maxLevel: 2, ip: "203.0.113.5" }, "[]"]) expect((await call(Simulate.POST, send("POST", "/api/edge/honeypots/simulate", bad))).status).toBe(400);
		const res = await call(Simulate.POST, send("POST", "/api/edge/honeypots/simulate", { maxLevel: 2 }));
		expect(res.status).toBe(200);
		expect(mockHp[0]).toMatchObject({ simulateLevel: 2 });
		expect(mockHp[0].simulateId).toMatch(/^test-[0-9a-f]{16}$/);
		expect(mockAudit).toHaveBeenCalled();
		// Nothing about a client is stored or sent: the run names no address; Edge uses 192.0.2.1 only.
		expect(JSON.stringify(mockHp[0])).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
	});
});

describe("Defend floor", () => {
	it("serves block for a trap hit whatever an old setting said", () => {
		const body = defendPolicyBody({ app: "shop", managed: true, set: null, ourPeople: [], lists: null, settings: { trapAction: "monitor", trapTtlMinutes: 15, killSwitch: false, containAgents: false, updatedAt: null } as never });
		expect(body.traps).toEqual({ action: "block", ttlSeconds: 900 });
	});
});
