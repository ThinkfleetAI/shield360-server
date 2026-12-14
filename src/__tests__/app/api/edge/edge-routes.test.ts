/**
 * @jest-environment node
 *
 * SHIELD: Shield360 Edge's routes.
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

const mockDb: { tokens: Row[]; instances: Row[]; settings: Row[]; devices: Row[] } = { tokens: [], instances: [], settings: [], devices: [] };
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

import * as Tokens from "@/app/api/edge/enrollment-tokens/route";
import * as TokenById from "@/app/api/edge/enrollment-tokens/[id]/route";
import * as Instances from "@/app/api/edge/instances/route";
import * as InstanceById from "@/app/api/edge/instances/[id]/route";
import * as Settings from "@/app/api/edge/settings/route";
import * as Enroll from "@/app/api/edge/enroll/route";
import * as Heartbeat from "@/app/api/edge/heartbeat/route";
import { COLLECTOR_TOKEN_HEADER, hashSecret } from "@/lib/platform/collector/enrollment";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { isDatabaseConfigReadOnly } from "@/lib/offboarding/lifecycle";
import { writeAuditEvent } from "@/lib/audit/record";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const BASE = "https://app.shield360.ai";

const call = (handler: unknown, request: Request, context: unknown = {}) =>
	(handler as (r: Request, c: unknown) => Promise<Response>)(request, context);

function send(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
	return new Request(`${BASE}${path}`, {
		method,
		headers: { "content-type": "application/json", ...headers },
		body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
	});
}
const get = (path: string) => new Request(`${BASE}${path}`);

function asSession(databaseConfigId: string) {
	mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_admin", databaseConfigId }]);
}

async function makeToken(name = "prod"): Promise<string> {
	const res = await call(Tokens.POST, send("POST", "/api/edge/enrollment-tokens", { name }));
	expect(res.status).toBe(200);
	return ((await res.json()) as { enrollmentToken: string }).enrollmentToken;
}

async function enroll(token: string, name = "edge-a") {
	return call(Enroll.POST, send("POST", "/api/edge/enroll", { token, name, version: "1.0.0", hostname: "host-1" }));
}

beforeEach(() => {
	jest.clearAllMocks();
	mockDb.tokens.length = mockDb.instances.length = mockDb.settings.length = mockDb.devices.length = 0;
	requireRouteAccess.mockResolvedValue(null);
	asSession("db_current");
	mocked(isDatabaseConfigReadOnly).mockResolvedValue(false);
	mockConsume.mockResolvedValue({ allowed: true, resetMs: 0 });
});

describe("enrollment tokens (session)", () => {
	it("needs collector.read to list and collector.manage to make or revoke", async () => {
		await call(Tokens.GET, get("/api/edge/enrollment-tokens"));
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.read", expect.anything());
		await call(Tokens.POST, send("POST", "/api/edge/enrollment-tokens", { name: "prod" }));
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.manage", expect.anything());
		await call(TokenById.DELETE, send("DELETE", "/api/edge/enrollment-tokens/tok_1"), { params: { id: "tok_1" } });
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.manage", expect.anything());

		requireRouteAccess.mockResolvedValue(Response.json({ err: "Forbidden" }, { status: 403 }));
		mockPrisma.edgeEnrollmentToken.create.mockClear();
		const res = await call(Tokens.POST, send("POST", "/api/edge/enrollment-tokens", { name: "prod" }));
		expect(res.status).toBe(403);
		expect(mockPrisma.edgeEnrollmentToken.create).not.toHaveBeenCalled();
	});

	it("shows a token once, stores only its hash in the session's environment, and keeps it out of the audit log", async () => {
		const token = await makeToken("Production cluster");
		expect(token).toMatch(/^s360e_[A-Za-z0-9_-]{43}$/);
		expect(mockDb.tokens).toHaveLength(1);
		const row = mockDb.tokens[0];
		expect(row.databaseConfigId).toBe("db_current");
		expect(row.tokenHash).toBe(hashSecret(token));
		expect(JSON.stringify(row)).not.toContain(token);
		expect(writeAuditEvent).toHaveBeenCalledTimes(1);
		const audit = JSON.stringify(mocked(writeAuditEvent).mock.calls);
		expect(audit).not.toContain(token);
		expect(audit).not.toContain(row.tokenHash);
		expect(audit).toContain("edge.enrollment-tokens.create");

		const list = (await (await call(Tokens.GET, get("/api/edge/enrollment-tokens"))).json()) as { tokens: Row[] };
		expect(list.tokens).toHaveLength(1);
		expect(JSON.stringify(list)).not.toContain(token);
		expect(JSON.stringify(list)).not.toContain(row.tokenHash);
		expect(list.tokens[0].label).toMatch(/^s360e_… #/);
	});

	it("validates input", async () => {
		const cases: [unknown, number][] = [
			["{not json", 400],
			[[1, 2], 400],
			[{ name: "" }, 400],
			[{ name: "x".repeat(129) }, 400],
			[{ name: "ok", expiresInDays: 0 }, 400],
			[{ name: "ok", expiresInDays: 1.5 }, 400],
			[{ name: "ok", expiresInDays: 366 }, 400],
			[{ name: "ok", expiresInDays: "30" }, 400],
		];
		for (const [body, status] of cases) {
			const res = await call(Tokens.POST, send("POST", "/api/edge/enrollment-tokens", body));
			expect([body, res.status]).toEqual([body, status]);
		}
		expect(mockDb.tokens).toHaveLength(0);
		const bad = await call(TokenById.DELETE, send("DELETE", "/api/edge/enrollment-tokens/x"), { params: { id: "../etc" } });
		expect(bad.status).toBe(400);
	});

	it("revokes only within the session's environment", async () => {
		await makeToken();
		const id = mockDb.tokens[0].id;
		asSession("db_other");
		const other = await call(TokenById.DELETE, send("DELETE", `/api/edge/enrollment-tokens/${id}`), { params: { id } });
		expect(other.status).toBe(404);
		expect(mockDb.tokens[0].revokedAt).toBeNull();
		const listed = (await (await call(Tokens.GET, get("/api/edge/enrollment-tokens"))).json()) as { tokens: Row[] };
		expect(listed.tokens).toHaveLength(0);
		asSession("db_current");
		const own = await call(TokenById.DELETE, send("DELETE", `/api/edge/enrollment-tokens/${id}`), { params: { id } });
		expect(own.status).toBe(200);
		expect(mockDb.tokens[0].revokedAt).toBeInstanceOf(Date);
	});

	it("makes none for a closing organization", async () => {
		mocked(isDatabaseConfigReadOnly).mockResolvedValue(true);
		const res = await call(Tokens.POST, send("POST", "/api/edge/enrollment-tokens", { name: "prod" }));
		expect(res.status).toBe(403);
		expect(mockDb.tokens).toHaveLength(0);
	});
});

describe("POST /api/edge/enroll", () => {
	it("refuses malformed input with 400 before looking anything up", async () => {
		for (const body of ["{nope", [], { name: "a" }, { token: "s360c_wrongkind", name: "a" }, { token: `s360e_${"a".repeat(43)}` }, { token: `s360e_${"a".repeat(43)}`, name: "a", version: 3 }]) {
			const res = await call(Enroll.POST, send("POST", "/api/edge/enroll", body));
			expect([body, res.status]).toEqual([body, 400]);
		}
		expect(mockPrisma.edgeEnrollmentToken.findUnique).not.toHaveBeenCalled();
	});

	it("bounds the unauthenticated body before parsing it", async () => {
		const big = JSON.stringify({ token: `s360e_${"a".repeat(43)}`, name: "x".repeat(20_000) });
		const res = await call(Enroll.POST, send("POST", "/api/edge/enroll", big));
		expect(res.status).toBe(413);
		expect(mockPrisma.edgeEnrollmentToken.findUnique).not.toHaveBeenCalled();
	});

	it("rate-limits enrollment per client address, before any lookup or audit", async () => {
		const token = await makeToken();
		mockDb.tokens[0].revokedAt = new Date();
		mocked(writeAuditEvent).mockClear();
		mockPrisma.edgeEnrollmentToken.findUnique.mockClear();
		mockConsume.mockResolvedValue({ allowed: false, resetMs: 30_000 });
		const res = await enroll(token);
		expect(res.status).toBe(429);
		expect(res.headers.get("retry-after")).toBe("30");
		expect(mockConsume).toHaveBeenCalledWith(expect.stringMatching(/^edge-enroll:/), expect.any(Number), 60_000);
		expect(mockPrisma.edgeEnrollmentToken.findUnique).not.toHaveBeenCalled();
		expect(writeAuditEvent).not.toHaveBeenCalled();
	});

	it("refuses an unknown token with 401 and records nothing", async () => {
		const res = await enroll(`s360e_${"z".repeat(43)}`);
		expect(res.status).toBe(401);
		expect(mockDb.devices).toHaveLength(0);
		expect(writeAuditEvent).not.toHaveBeenCalled();
	});

	it("enrolls an instance into the token's environment as an edge device, audited without secrets", async () => {
		const token = await makeToken();
		mocked(writeAuditEvent).mockClear();
		asSession("db_other"); // the session plays no part: the token decides the environment
		const res = await enroll(token);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { instanceId: string; collectorId: string; token: string };
		expect(body.token).toMatch(/^s360c_/);
		expect(mockDb.devices).toHaveLength(1);
		const device = mockDb.devices[0];
		expect(device).toMatchObject({ databaseConfigId: "db_current", kind: "edge", hostname: "edge:edge-a", username: "", collectorVersion: "1.0.0" });
		expect(device.tokenHash).toBe(hashSecret(body.token));
		expect(mockDb.instances[0]).toMatchObject({ id: body.instanceId, databaseConfigId: "db_current", deviceId: device.id, name: "edge-a" });
		expect(mockDb.tokens[0].enrollCount).toBe(1);

		expect(writeAuditEvent).toHaveBeenCalledTimes(1);
		const [record, actor] = mocked(writeAuditEvent).mock.calls[0];
		expect(record).toMatchObject({ action: "edge.enroll", outcome: "success", category: "auth", targetId: body.instanceId });
		expect(actor).toMatchObject({ actorType: "system", databaseConfigId: "db_current", organisationId: "org_of_db_current" });
		const audit = JSON.stringify(mocked(writeAuditEvent).mock.calls);
		expect(audit).not.toContain(token);
		expect(audit).not.toContain(body.token);
	});

	it("refuses a revoked or expired token, and audits the refusal", async () => {
		const token = await makeToken();
		mockDb.tokens[0].revokedAt = new Date();
		mocked(writeAuditEvent).mockClear();
		const revoked = await enroll(token);
		expect(revoked.status).toBe(401);
		expect(((await revoked.json()) as { err: string }).err).toMatch(/revoked/i);
		mockDb.tokens[0].revokedAt = null;
		mockDb.tokens[0].expiresAt = new Date(Date.now() - 1000);
		const expired = await enroll(token);
		expect(expired.status).toBe(401);
		expect(((await expired.json()) as { err: string }).err).toMatch(/expired/i);
		expect(mockDb.devices).toHaveLength(0);
		expect(mocked(writeAuditEvent).mock.calls.map(([r]) => [r.action, r.outcome])).toEqual([
			["edge.enroll", "denied"],
			["edge.enroll", "denied"],
		]);
	});
});

describe("POST /api/edge/heartbeat", () => {
	async function enrolled(): Promise<{ token: string; instanceId: string }> {
		const res = await enroll(await makeToken());
		const body = (await res.json()) as { token: string; instanceId: string };
		return { token: body.token, instanceId: body.instanceId };
	}
	const beat = { version: "1.2.3", health: "ok", policyVersion: "p1", routes: [{ name: "web", ai: false }, { name: "llm", ai: true, vendor: "openai" }], counters: { requests: 10, blocked: 1 } };
	const post = (body: unknown, token?: string) => call(Heartbeat.POST, send("POST", "/api/edge/heartbeat", body, token ? { [COLLECTOR_TOKEN_HEADER]: token } : {}));

	it("needs an Edge instance's own token", async () => {
		expect((await post(beat)).status).toBe(401);
		expect((await post(beat, "s360c_unknown")).status).toBe(401);
		mockDb.devices.push({ id: "dev_machine", databaseConfigId: "db_current", kind: "machine", tokenHash: hashSecret("s360c_machine"), revokedAt: null, lastSeenAt: new Date(), username: "ana", hostname: "mac" });
		expect((await post(beat, "s360c_machine")).status).toBe(403);
		const { token } = await enrolled();
		mockDb.devices.find((d) => d.kind === "edge")!.revokedAt = new Date();
		expect((await post(beat, token)).status).toBe(401);
	});

	it("records what the instance reported", async () => {
		const { token, instanceId } = await enrolled();
		const res = await post(beat, token);
		expect(res.status).toBe(200);
		const row = mockDb.instances.find((i) => i.id === instanceId)!;
		expect(row).toMatchObject({ version: "1.2.3", health: "ok", policyVersion: "p1", counters: { requests: 10, blocked: 1 } });
		expect(row.routes).toEqual([{ name: "web", ai: false }, { name: "llm", ai: true, vendor: "openai" }]);
		expect(row.lastHeartbeatAt).toBeInstanceOf(Date);

		const list = (await (await call(Instances.GET, get("/api/edge/instances"))).json()) as { instances: Row[] };
		expect(list.instances).toHaveLength(1);
		expect(list.instances[0]).toMatchObject({ id: instanceId, status: "active", version: "1.2.3" });
	});

	it("returns 400 for a malformed heartbeat", async () => {
		const { token } = await enrolled();
		const cases: unknown[] = [
			"{nope",
			[],
			{ ...beat, version: 7 },
			{ ...beat, health: "great" },
			{ ...beat, routes: "web" },
			{ ...beat, routes: [{ name: "Bad Name!" }] },
			{ ...beat, routes: Array.from({ length: 65 }, (_, i) => ({ name: `r${i}` })) },
			{ ...beat, counters: { requests: -1 } },
			{ ...beat, counters: { requests: 1.5 } },
		];
		for (const body of cases) {
			const res = await post(body, token);
			expect([body, res.status]).toEqual([body, 400]);
		}
	});

	it("updates only its own instance in its own environment", async () => {
		const { token } = await enrolled();
		// Another environment's instance claiming the same device id is never touched.
		const device = mockDb.devices.find((d) => d.kind === "edge")!;
		mockDb.instances.push({ id: "inst_other", databaseConfigId: "db_other", deviceId: device.id, name: "x", version: "old" });
		await post(beat, token);
		expect(mockDb.instances.find((i) => i.id === "inst_other")!.version).toBe("old");
	});
});

describe("instances and settings (session)", () => {
	it("lists and revokes only within the session's environment", async () => {
		const res = await enroll(await makeToken());
		const { instanceId } = (await res.json()) as { instanceId: string };
		await call(Instances.GET, get("/api/edge/instances"));
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.read", expect.anything());

		asSession("db_other");
		expect(((await (await call(Instances.GET, get("/api/edge/instances"))).json()) as { instances: Row[] }).instances).toHaveLength(0);
		const cross = await call(InstanceById.DELETE, send("DELETE", `/api/edge/instances/${instanceId}`), { params: { id: instanceId } });
		expect(cross.status).toBe(404);
		expect(mockDb.devices[0].revokedAt).toBeNull();

		asSession("db_current");
		const own = await call(InstanceById.DELETE, send("DELETE", `/api/edge/instances/${instanceId}`), { params: { id: instanceId } });
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.manage", expect.anything());
		expect(own.status).toBe(200);
		expect(mockDb.devices[0].revokedAt).toBeInstanceOf(Date);
		const list = (await (await call(Instances.GET, get("/api/edge/instances"))).json()) as { instances: Row[] };
		expect(list.instances[0].status).toBe("revoked");
	});

	// SHIELD: Edge instances page — "Clear old instances".
	describe("clearing old instances (DELETE /api/edge/instances?olderThanHours=)", () => {
		const HOUR = 60 * 60 * 1000;
		const clear = (query: string) => call(Instances.DELETE, send("DELETE", `/api/edge/instances${query}`));
		function seed(id: string, databaseConfigId: string, lastHeartbeatAt: Date | null, enrolledAt = new Date(Date.now() - 90 * 24 * HOUR), kind = "edge") {
			mockDb.devices.push({ id: `dev_${id}`, databaseConfigId, kind, revokedAt: null });
			mockDb.instances.push({ id, databaseConfigId, deviceId: `dev_${id}`, name: "edge-prod", lastHeartbeatAt, enrolledAt, routes: [], counters: {}, version: "1", health: "ok", policyVersion: "" });
		}
		const revoked = (id: string) => mockDb.devices.find((d) => d.id === `dev_${id}`)!.revokedAt;

		it("needs collector.manage, as revoking one instance does, and is audited", async () => {
			const res = await clear("?olderThanHours=24");
			expect(res.status).toBe(200);
			expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.manage", expect.anything());
			expect(writeAuditEvent).toHaveBeenCalled();

			requireRouteAccess.mockResolvedValueOnce(Response.json({ err: "forbidden" }, { status: 403 }));
			seed("old_denied", "db_current", new Date(Date.now() - 48 * HOUR));
			const denied = await clear("?olderThanHours=24");
			expect(denied.status).toBe(403);
			expect(revoked("old_denied")).toBeNull();
		});

		it("refuses bad input with a 400 and changes nothing", async () => {
			seed("old", "db_current", new Date(Date.now() - 48 * HOUR));
			for (const query of ["", "?olderThanHours=", "?olderThanHours=1", "?olderThanHours=23", "?olderThanHours=8761", "?olderThanHours=24.5", "?olderThanHours=-24", "?olderThanHours=abc", "?olderThanHours=24&olderThanHours=48", "?olderThanHours=1e3"]) {
				const res = await clear(query);
				expect([query, res.status]).toEqual([query, 400]);
			}
			expect(revoked("old")).toBeNull();
		});

		it("revokes only the session environment's instances silent for longer than the window", async () => {
			seed("live", "db_current", new Date(Date.now() - 60 * 1000));
			seed("recent", "db_current", new Date(Date.now() - 23 * HOUR));
			seed("old", "db_current", new Date(Date.now() - 25 * HOUR));
			seed("never_old", "db_current", null, new Date(Date.now() - 48 * HOUR));
			seed("never_new", "db_current", null, new Date(Date.now() - HOUR));
			seed("other_env", "db_other", new Date(Date.now() - 48 * HOUR));
			seed("not_edge", "db_current", new Date(Date.now() - 48 * HOUR), undefined, "machine");

			const res = await clear("?olderThanHours=24");
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual({ revoked: 2 });
			for (const id of ["old", "never_old"]) expect(revoked(id)).toBeInstanceOf(Date);
			for (const id of ["live", "recent", "never_new", "other_env", "not_edge"]) expect([id, revoked(id)]).toEqual([id, null]);

			// Already revoked ones are not counted twice.
			expect(await (await clear("?olderThanHours=24")).json()).toEqual({ revoked: 0 });
		});

		it("never reaches another environment's instances, whatever the window", async () => {
			seed("theirs", "db_other", new Date(Date.now() - 400 * 24 * HOUR));
			asSession("db_current");
			expect(await (await clear("?olderThanHours=8760")).json()).toEqual({ revoked: 0 });
			expect(revoked("theirs")).toBeNull();
		});
	});

	it("saves the per-key budget for the session's environment, validated and audited", async () => {
		const bad: unknown[] = [
			"{nope",
			{},
			{ budget: "lots" },
			{ budget: { limitUsd: 0 } },
			{ budget: { limitUsd: -5 } },
			{ budget: { limitUsd: 5, period: "week" } },
			{ budget: { limitUsd: 5, key: "cookie" } },
			{ budget: { limitUsd: 5, key: "header:bad header" } },
		];
		for (const body of bad) {
			const res = await call(Settings.PUT, send("PUT", "/api/edge/settings", body));
			expect([body, res.status]).toEqual([body, 400]);
		}
		expect(mockDb.settings).toHaveLength(0);

		const ok = await call(Settings.PUT, send("PUT", "/api/edge/settings", { budget: { limitUsd: 25, period: "day", key: "header:X-Api-Key" } }));
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.manage", expect.anything());
		expect(ok.status).toBe(200);
		expect(await ok.json()).toMatchObject({ budget: { limitUsd: 25, period: "day", key: "header:x-api-key" }, waf: { exclusions: [], rulePacks: [] } });
		expect(mockDb.settings[0]).toMatchObject({ databaseConfigId: "db_current", budgetLimitUsd: 25 });
		expect(JSON.stringify(mocked(writeAuditEvent).mock.calls)).toContain("edge.settings.update");

		asSession("db_other");
		const other = (await (await call(Settings.GET, get("/api/edge/settings"))).json()) as { budget: unknown; packs: { id: string; rules?: unknown }[] };
		expect(other.budget).toBeNull();
		// SHIELD: virtual patching — the console is offered the pack catalog (ids, never rule text).
		expect(other.packs.map((p) => p.id)).toContain("log4shell");
		expect(other.packs.every((p) => p.rules === undefined)).toBe(true);
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.read", expect.anything());

		requireRouteAccess.mockResolvedValue(Response.json({ err: "Forbidden" }, { status: 403 }));
		const denied = await call(Settings.PUT, send("PUT", "/api/edge/settings", { budget: null }));
		expect(denied.status).toBe(403);
		expect(mockDb.settings[0].budgetLimitUsd).toBe(25);
	});

	it("saves the WAF settings on their own, keeping the budget, and refuses anything Edge would not apply", async () => {
		await call(Settings.PUT, send("PUT", "/api/edge/settings", { budget: { limitUsd: 10 } }));
		const bad: unknown[] = [
			{ waf: "on" },
			{ waf: { defaults: { mode: "deny" } } },
			{ waf: { defaults: { paranoiaLevel: 5 } } },
			{ waf: { routes: { "Bad Name": { mode: "block" } } } },
			{ waf: { exclusions: [{ route: "web", rules: [] }] } },
			{ waf: { exclusions: [{ route: "web", rules: [942100], pathPrefix: '/a" "id:1,deny' }] } },
			{ waf: { exclusions: [{ route: "web", rules: [942100], targets: ["ARGS:a,ctl:ruleEngine=Off"] }] } },
			{ waf: { exclusions: [{ route: "web", rules: [942100], targets: ["TX:score"] }] } },
			{ waf: { rulePacks: ["made-up"] } },
			{ waf: { access: { deny: ["10.0.0.0/33"] } } },
			{ waf: { access: { allow: ["example.com"] } } },
		];
		for (const body of bad) {
			const res = await call(Settings.PUT, send("PUT", "/api/edge/settings", body));
			expect([body, res.status]).toEqual([body, 400]);
		}
		const waf = {
			defaults: { enabled: true, mode: "monitor" },
			routes: { checkout: { mode: "block", paranoiaLevel: 2 } },
			exclusions: [{ route: "web", rules: [942100, 942100], pathPrefix: "/forum", methods: ["post"], targets: ["ARGS:comment"], note: "forum markdown" }],
			rulePacks: ["log4shell"],
			access: { allow: ["198.51.100.0/24"], deny: ["203.0.113.9", "2001:db8::/32"] },
		};
		// SHIELD: security rules engine — the lists (access, exclusions, country rules, browser check paths) are the rule set's: a change to them is refused.
		const managed = await call(Settings.PUT, send("PUT", "/api/edge/settings", { waf }));
		expect(managed.status).toBe(409);
		expect(await managed.json()).toMatchObject({ code: "managed_by_rules_engine", rulesPath: "/security/rules" });
		const { exclusions: _exclusions, access: _access, ...rest } = waf;
		const ok = await call(Settings.PUT, send("PUT", "/api/edge/settings", { waf: rest }));
		expect(ok.status).toBe(200);
		const view = (await ok.json()) as { budget: { limitUsd: number }; waf: { exclusions: unknown[]; rulePacks: string[]; routes: Record<string, { mode: string }> } };
		expect(view.budget.limitUsd).toBe(10);
		expect(view.waf.exclusions).toEqual([]);
		expect(view.waf.rulePacks).toEqual(["log4shell"]);
		expect(view.waf.routes.checkout.mode).toBe("block");
		expect(JSON.stringify(mocked(writeAuditEvent).mock.calls)).toContain("edge.settings.update");
	});
});
