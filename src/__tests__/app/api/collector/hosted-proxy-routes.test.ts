/**
 * @jest-environment node
 *
 * SHIELD: the hosted AI proxy's routes.
 *
 *   - Proxy keys (session): collector.read lists, collector.manage makes and
 *     revokes; the key is shown once and never reaches the audit log; a
 *     closing organisation makes none; no hosted proxy, no keys.
 *   - Internal routes (service secret): 404 where no secret is configured,
 *     401 without the right one (compared in constant time), never a
 *     session; resolve answers per key without saying why one is invalid;
 *     events find the tenant from the key alone and are rebuilt as proxy
 *     guard decisions.
 */

type Row = {
	id: string;
	databaseConfigId: string;
	name: string;
	keyHash: string;
	prefix: string;
	createdBy: string;
	createdAt: Date;
	lastUsedAt: Date | null;
	expiresAt: Date | null;
	revokedAt: Date | null;
};

const mockRows: Row[] = [];
let mockSeq = 0;

function mockMatches(row: Row, where: any): boolean {
	if (!where) return true;
	if (where.id !== undefined) {
		if (typeof where.id === "string" && row.id !== where.id) return false;
		if (where.id?.in && !where.id.in.includes(row.id)) return false;
	}
	if (where.databaseConfigId !== undefined && row.databaseConfigId !== where.databaseConfigId) return false;
	if (where.keyHash?.in && !where.keyHash.in.includes(row.keyHash)) return false;
	if (where.revokedAt === null && row.revokedAt !== null) return false;
	if (where.OR) {
		const ok = where.OR.some((c: any) => {
			if ("expiresAt" in c) return c.expiresAt === null ? row.expiresAt === null : !!row.expiresAt && row.expiresAt > c.expiresAt.gt;
			if ("lastUsedAt" in c) return c.lastUsedAt === null ? row.lastUsedAt === null : !!row.lastUsedAt && row.lastUsedAt < c.lastUsedAt.lt;
			return false;
		});
		if (!ok) return false;
	}
	return true;
}

const mockPrisma = {
	proxyKey: {
		findMany: jest.fn(async ({ where }: any) => mockRows.filter((r) => mockMatches(r, where)).map((r) => ({ ...r }))),
		count: jest.fn(async ({ where }: any) => mockRows.filter((r) => mockMatches(r, where)).length),
		create: jest.fn(async ({ data }: any) => {
			const row: Row = { id: `pk_${++mockSeq}`, createdAt: new Date(), lastUsedAt: null, revokedAt: null, expiresAt: null, ...data };
			mockRows.push(row);
			const { keyHash: _hash, databaseConfigId: _db, ...summary } = row;
			return summary;
		}),
		updateMany: jest.fn(async ({ where, data }: any) => {
			const hit = mockRows.filter((r) => mockMatches(r, where));
			hit.forEach((r) => Object.assign(r, data));
			return { count: hit.length };
		}),
	},
};

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));
jest.mock("crypto", () => {
	const actual = jest.requireActual("crypto");
	return { ...actual, timingSafeEqual: jest.fn((a: Buffer, b: Buffer) => actual.timingSafeEqual(a, b)) };
});
const requireRouteAccess = jest.fn();
jest.mock("@/lib/access/route-access", () => ({ requireRouteAccess: (...a: unknown[]) => requireRouteAccess(...a) }));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/offboarding/lifecycle", () => ({ isDatabaseConfigReadOnly: jest.fn(async () => false) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_admin", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/platform/collector/policy", () => ({
	getCollectorPolicy: jest.fn(),
	getGuardFingerprintKey: jest.fn(async () => "fp-key"),
}));
jest.mock("@/lib/platform/collector/ingest", () => ({
	ingestCollectorEvents: jest.fn(async ({ events }: { events: unknown[] }) => ({ accepted: events.length, unknown: 0, byTable: {} })),
	MAX_EVENTS_PER_REQUEST: 2000,
}));
jest.mock("@/lib/platform/collector/overrides", () => ({ collectionLookupCached: jest.fn() }));
const mockConsume = jest.fn(async (_bucket: string, _limit?: number, _windowMs?: number) => ({ allowed: true, resetMs: 0 }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: mockConsume }) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { timingSafeEqual } from "crypto";
import * as Keys from "@/app/api/collector/proxy-keys/route";
import * as KeyById from "@/app/api/collector/proxy-keys/[id]/route";
import * as Resolve from "@/app/api/internal/hosted-proxy/resolve/route";
import * as Events from "@/app/api/internal/hosted-proxy/events/route";
import { hashSecret } from "@/lib/platform/collector/enrollment";
import { HOSTED_PROXY_SECRET_HEADER, hostedTenantId, PROXY_KEY_PREFIX } from "@/lib/platform/collector/proxy-keys";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { isDatabaseConfigReadOnly } from "@/lib/offboarding/lifecycle";
import { writeAuditEvent } from "@/lib/audit/record";
import { getCollectorPolicy } from "@/lib/platform/collector/policy";
import { ingestCollectorEvents } from "@/lib/platform/collector/ingest";
import { collectionLookupCached } from "@/lib/platform/collector/overrides";
import { exemptFromLicense } from "@/lib/licensing/enforcement";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const SECRET = "hosted-proxy-service-secret-0123456789abcdef";
const EVERYTHING = { browsing: "full", network: "fingerprints", contentCapture: "full" };

const call = (handler: unknown, request: Request, context: unknown = {}) =>
	(handler as (r: Request, c: unknown) => Promise<Response>)(request, context);

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
	return new Request(`https://app.shield360.ai${path}`, {
		method: "POST",
		headers: { "content-type": "application/json", ...headers },
		body: typeof body === "string" ? body : JSON.stringify(body),
	});
}

const internal = (path: string, body: unknown, secret: string | null = SECRET, extra: Record<string, string> = {}) =>
	post(`/api/internal/hosted-proxy/${path}`, body, { ...(secret === null ? {} : { [HOSTED_PROXY_SECRET_HEADER]: secret }), ...extra });

function key(tag: string) {
	return PROXY_KEY_PREFIX + tag.repeat(43).slice(0, 43);
}

function seed(tag: string, databaseConfigId: string, extra: Partial<Row> = {}) {
	const k = key(tag);
	mockRows.push({
		id: `pk_${tag}`,
		databaseConfigId,
		name: tag,
		keyHash: hashSecret(k),
		prefix: k.slice(0, 12),
		createdBy: "user_admin",
		createdAt: new Date(),
		lastUsedAt: null,
		expiresAt: null,
		revokedAt: null,
		...extra,
	});
	return k;
}

beforeEach(() => {
	jest.clearAllMocks();
	mockRows.length = 0;
	process.env.SHIELD360_HOSTED_PROXY_SECRET = SECRET;
	process.env.SHIELD360_HOSTED_PROXY_URL = "https://proxy.shield360.ai";
	process.env.SHIELD360_HOSTED_PROXY_REGION = "AWS us-east-2";
	requireRouteAccess.mockResolvedValue(null);
	mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_admin", databaseConfigId: "db_current" }]);
	mocked(isDatabaseConfigReadOnly).mockResolvedValue(false);
	mocked(getCollectorPolicy).mockResolvedValue({ aiGuard: "mask", aiGuardKinds: { ssn: "block" }, aiTools: { openai: "warn" }, guardFailClosed: true, browsing: "full" });
	mocked(collectionLookupCached).mockResolvedValue({ org: EVERYTHING, narrowed: false, forPeople: () => EVERYTHING });
	mockConsume.mockResolvedValue({ allowed: true, resetMs: 0 });
});

describe("proxy keys (session)", () => {
	it("needs collector.read to list and collector.manage to create or revoke", async () => {
		await call(Keys.GET, new Request("https://app.shield360.ai/api/collector/proxy-keys"));
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.read", expect.anything());
		await call(Keys.POST, post("/api/collector/proxy-keys", { name: "apps" }));
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.manage", expect.anything());
		await call(KeyById.DELETE, new Request("https://app.shield360.ai/api/collector/proxy-keys/pk_1", { method: "DELETE" }), { params: { id: "pk_1" } });
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.manage", expect.anything());

		requireRouteAccess.mockResolvedValue(Response.json({ err: "Forbidden" }, { status: 403 }));
		mockPrisma.proxyKey.create.mockClear();
		const res = await call(Keys.POST, post("/api/collector/proxy-keys", { name: "apps" }));
		expect(res.status).toBe(403);
		expect(mockPrisma.proxyKey.create).not.toHaveBeenCalled();
	});

	it("creates a key shown once, stores only its hash, and keeps it out of the audit log", async () => {
		const res = await call(Keys.POST, post("/api/collector/proxy-keys", { name: "Production apps", expiresInDays: 30 }));
		expect(res.status).toBe(200);
		const body = (await res.json()) as { proxyKey: string; key: Record<string, unknown> };
		expect(body.proxyKey).toMatch(/^s360p_[A-Za-z0-9_-]{43}$/);
		expect(body.key).not.toHaveProperty("keyHash");
		expect(mockRows).toHaveLength(1);
		const row = mockRows[0];
		expect(row.databaseConfigId).toBe("db_current");
		expect(row.keyHash).toBe(hashSecret(body.proxyKey));
		expect(JSON.stringify(row)).not.toContain(body.proxyKey);
		// No character of the key is stored or returned: the type marker and the record id tell keys apart.
		expect(row.prefix).toBe("s360p_");
		expect(String(body.key.prefix)).toMatch(/^s360p_… #/);
		expect(JSON.stringify(body.key)).not.toContain(body.proxyKey.slice(6, 9));
		expect(row.expiresAt!.getTime()).toBeGreaterThan(Date.now() + 29 * 86400_000);

		expect(writeAuditEvent).toHaveBeenCalledTimes(1);
		const audit = JSON.stringify(mocked(writeAuditEvent).mock.calls);
		expect(audit).not.toContain(body.proxyKey);
		expect(audit).not.toContain(row.keyHash);
		expect(audit).toContain("collector.proxy-keys.create");

		// The list never carries a key or a hash.
		const list = (await (await call(Keys.GET, new Request("https://app.shield360.ai/api/collector/proxy-keys"))).json()) as { keys: Row[] };
		expect(JSON.stringify(list)).not.toContain(body.proxyKey);
	});

	it("validates input", async () => {
		const cases: [unknown, number][] = [
			["{not json", 400],
			[[1, 2], 400],
			[{ name: "" }, 400],
			[{ name: "x".repeat(129) }, 400],
			[{ name: "ok", expiresInDays: 0 }, 400],
			[{ name: "ok", expiresInDays: 1.5 }, 400],
			[{ name: "ok", expiresInDays: "30" }, 400],
			[{ name: "ok", expiresInDays: 731 }, 400],
		];
		for (const [body, status] of cases) {
			const res = await call(Keys.POST, post("/api/collector/proxy-keys", body));
			expect([body, res.status]).toEqual([body, status]);
		}
		expect(mockPrisma.proxyKey.create).not.toHaveBeenCalled();
	});

	it("makes no key where no hosted proxy runs, for a closing organization, or past the limit", async () => {
		delete process.env.SHIELD360_HOSTED_PROXY_SECRET;
		expect((await call(Keys.POST, post("/api/collector/proxy-keys", { name: "a" }))).status).toBe(404);
		process.env.SHIELD360_HOSTED_PROXY_SECRET = SECRET;

		mocked(isDatabaseConfigReadOnly).mockResolvedValue(true);
		expect((await call(Keys.POST, post("/api/collector/proxy-keys", { name: "a" }))).status).toBe(403);
		mocked(isDatabaseConfigReadOnly).mockResolvedValue(false);

		for (let i = 0; i < 50; i++) seed(`k${i}`, "db_current");
		expect((await call(Keys.POST, post("/api/collector/proxy-keys", { name: "a" }))).status).toBe(400);
		expect(mockPrisma.proxyKey.create).not.toHaveBeenCalled();
	});

	it("revokes only the current environment's keys", async () => {
		seed("mine", "db_current");
		seed("theirs", "db_other");
		const del = (id: string) =>
			call(KeyById.DELETE, new Request(`https://app.shield360.ai/api/collector/proxy-keys/${id}`, { method: "DELETE" }), { params: { id } });
		expect((await del("pk_theirs")).status).toBe(404);
		expect(mockRows.find((r) => r.id === "pk_theirs")!.revokedAt).toBeNull();
		expect((await del("pk_mine")).status).toBe(200);
		expect(mockRows.find((r) => r.id === "pk_mine")!.revokedAt).not.toBeNull();
		expect((await del("pk_mine")).status).toBe(404);
		expect((await del("../x")).status).toBe(400);
	});

	it("keeps revocation open while a license is read-only, but not creation", () => {
		expect(exemptFromLicense("/api/collector/proxy-keys/pk_1", "DELETE")).toBe(true);
		expect(exemptFromLicense("/api/collector/proxy-keys", "POST")).toBe(false);
	});
});

describe("POST /api/internal/hosted-proxy/resolve", () => {
	it("does not exist without a service secret, and refuses a missing or wrong one", async () => {
		const k = seed("a", "db_a");
		delete process.env.SHIELD360_HOSTED_PROXY_SECRET;
		expect((await call(Resolve.POST, internal("resolve", { keys: [k] }))).status).toBe(404);
		expect((await call(Events.POST, internal("events", { batches: [] }))).status).toBe(404);
		process.env.SHIELD360_HOSTED_PROXY_SECRET = "short";
		expect((await call(Resolve.POST, internal("resolve", { keys: [k] }))).status).toBe(404);
		process.env.SHIELD360_HOSTED_PROXY_SECRET = SECRET;

		expect((await call(Resolve.POST, internal("resolve", { keys: [k] }, null))).status).toBe(401);
		mocked(timingSafeEqual).mockClear();
		expect((await call(Resolve.POST, internal("resolve", { keys: [k] }, "x"))).status).toBe(401);
		// Hashed before comparing: equal lengths whatever was presented.
		const [a, b] = mocked(timingSafeEqual).mock.calls[0] as [Buffer, Buffer];
		expect(a.length).toBe(32);
		expect(b.length).toBe(32);
		expect((await call(Resolve.POST, internal("resolve", { keys: [k] }, `${SECRET}x`))).status).toBe(401);
		expect((await call(Events.POST, internal("events", { batches: [] }, "wrong"))).status).toBe(401);
		// A session cookie is not a credential here.
		expect((await call(Resolve.POST, internal("resolve", { keys: [k] }, null, { cookie: "next-auth.session-token=abc" }))).status).toBe(401);
		expect(mockPrisma.proxyKey.findMany).not.toHaveBeenCalled();
	});

	it("answers each key in order without saying why one is invalid", async () => {
		const valid = seed("a", "db_a");
		const second = seed("b", "db_a");
		const revoked = seed("r", "db_a", { revokedAt: new Date() });
		const expired = seed("e", "db_a", { expiresAt: new Date(Date.now() - 1000) });
		const soon = seed("s", "db_b", { expiresAt: new Date(Date.now() + 20_000) });
		const res = await call(Resolve.POST, internal("resolve", { keys: [valid, revoked, key("u"), expired, "garbage", second, soon] }));
		expect(res.status).toBe(200);
		const { results } = (await res.json()) as { results: any[] };
		expect(results).toHaveLength(7);
		expect(results[1]).toEqual({ valid: false });
		expect(results[2]).toEqual({ valid: false });
		expect(results[3]).toEqual({ valid: false });
		expect(results[4]).toEqual({ valid: false });
		expect(results[0]).toMatchObject({ valid: true, keyId: "pk_a", ttlSeconds: 60 });
		// The tenant is opaque, not the environment's id, and shared by its keys.
		expect(results[0].tenant).toBe(hostedTenantId("db_a", SECRET));
		expect(results[0].tenant).not.toContain("db_a");
		expect(results[5].tenant).toBe(results[0].tenant);
		expect(results[6].tenant).not.toBe(results[0].tenant);
		expect(results[6].ttlSeconds).toBeLessThanOrEqual(20);
		expect(results[0].policy).toEqual({
			aiGuard: "mask",
			aiGuardKinds: { ssn: "block" },
			aiTools: { openai: "warn" },
			guardFailClosed: true,
			guardFingerprintKey: "fp-key",
			version: expect.stringMatching(/^[0-9a-f]{16}$/),
		});
		// Only the AI part of the policy.
		expect(results[0].policy).not.toHaveProperty("browsing");
		expect(JSON.stringify(results)).not.toContain("db_a");
		// Last used, for the valid keys only.
		expect(mockRows.find((r) => r.id === "pk_a")!.lastUsedAt).not.toBeNull();
		expect(mockRows.find((r) => r.id === "pk_r")!.lastUsedAt).toBeNull();
	});

	it("records use at most once a minute", async () => {
		const k = seed("a", "db_a");
		await call(Resolve.POST, internal("resolve", { keys: [k] }));
		const first = mockRows[0].lastUsedAt!;
		await call(Resolve.POST, internal("resolve", { keys: [k] }));
		expect(mockRows[0].lastUsedAt).toBe(first);
	});

	it("bounds and validates the request", async () => {
		const many = Array.from({ length: 101 }, (_, i) => key(`k${i}`));
		expect((await call(Resolve.POST, internal("resolve", { keys: many }))).status).toBe(413);
		expect((await call(Resolve.POST, internal("resolve", "{nope"))).status).toBe(400);
		expect((await call(Resolve.POST, internal("resolve", { keys: "x" }))).status).toBe(400);
		expect((await call(Resolve.POST, internal("resolve", { keys: [1] }))).status).toBe(400);
	});

	it("keeps resolving for a closing organization and under a read-only license", async () => {
		const k = seed("a", "db_a");
		mocked(isDatabaseConfigReadOnly).mockResolvedValue(true);
		const prev = process.env.SHIELD360_DEPLOYMENT;
		process.env.SHIELD360_DEPLOYMENT = "self-hosted";
		try {
			const { results } = (await (await call(Resolve.POST, internal("resolve", { keys: [k] }))).json()) as { results: any[] };
			expect(results[0].valid).toBe(true);
		} finally {
			if (prev === undefined) delete process.env.SHIELD360_DEPLOYMENT;
			else process.env.SHIELD360_DEPLOYMENT = prev;
		}
	});

	it("answers 503 when the policy cannot be read, so the proxy keeps its last answer", async () => {
		const k = seed("a", "db_a");
		mocked(getCollectorPolicy).mockRejectedValue(new Error("postgres down"));
		expect((await call(Resolve.POST, internal("resolve", { keys: [k] }))).status).toBe(503);
	});
});

describe("POST /api/internal/hosted-proxy/events", () => {
	const decision = (attrs: Record<string, unknown> = {}) => ({
		name: "shield360.guard.decision",
		time: "2026-09-30T12:00:00Z",
		attrs: {
			"shield360.guard.event_id": "ev1",
			"shield360.guard.source": "proxy",
			"shield360.guard.client": "openai-api",
			"shield360.guard.action": "blocked",
			"shield360.guard.kinds": "email",
			"shield360.guard.findings": '[{"kind":"email","masked":"j***@a***.com"}]',
			"shield360.guard.name": "prompt-protection",
			"shield360.guard.policy_version": "v1",
			"gen_ai.request.model": "gpt-4o",
			"user.name": "alice",
			...attrs,
		},
	});

	it("writes each batch into its key's environment, whatever the body claims", async () => {
		const a = seed("a", "db_a");
		const b = seed("b", "db_b");
		const res = await call(
			Events.POST,
			internal("events", {
				tenant: "db_b",
				databaseConfigId: "db_b",
				batches: [
					{
						key: a,
						databaseConfigId: "db_b",
						events: [
							decision({
								database_config_id: "db_b",
								collector_id: "dev_other",
								"shield360.guard.source": "sdk",
								"shield360.guard.client": "evil",
								"shield360.guard.target": "file",
								"host.name": "laptop",
								"shield360.guard.subject": "secret stuff",
								"user.name": "bad\u0000name",
							}),
							{ name: "shield360.collector.heartbeat", attrs: {} },
							decision({ "shield360.guard.action": "exfiltrate" }),
						],
					},
					{ key: b, events: [decision()] },
				],
			})
		);
		expect(res.status).toBe(200);
		const { results } = (await res.json()) as { results: any[] };
		expect(results).toEqual([
			{ valid: true, accepted: 1, withheld: 2 },
			{ valid: true, accepted: 1, withheld: 0 },
		]);
		const calls = mocked(ingestCollectorEvents).mock.calls.map((c) => c[0]);
		expect(calls.map((c) => [c.tenantId, c.collectorId])).toEqual([
			["db_a", "proxykey_pk_a"],
			["db_b", "proxykey_pk_b"],
		]);
		const attrs = calls[0].events[0].attrs;
		expect(attrs).toEqual({
			"shield360.guard.source": "proxy",
			"shield360.guard.target": "prompt",
			"shield360.guard.action": "blocked",
			"shield360.guard.client": "proxy-api",
			"shield360.guard.name": "prompt-protection",
			"user.name": "",
			"host.name": "hosted-proxy",
			"shield360.guard.event_id": "ev1",
			"shield360.guard.kinds": "email",
			"shield360.guard.findings": '[{"kind":"email","masked":"j***@a***.com"}]',
			"shield360.guard.policy_version": "v1",
			"gen_ai.request.model": "gpt-4o",
		});
		expect(calls[0].resource).toEqual({ "host.name": "hosted-proxy" });
		expect(calls[1].events[0].attrs["user.name"]).toBe("alice");
		expect(calls[1].events[0].attrs["shield360.guard.client"]).toBe("openai-api");
	});

	// SHIELD: agent authorization — the proxy's refusals of an agent's call keep their name.
	it("keeps the agent-authorization guard name and falls back for an unknown one", async () => {
		const a = seed("a", "db_a");
		await call(Events.POST, internal("events", { batches: [{ key: a, events: [decision({ "shield360.guard.name": "agent-authorization" }), decision({ "shield360.guard.name": "made-up" })] }] }));
		const names = mocked(ingestCollectorEvents).mock.calls.at(-1)![0].events.map((e: { attrs: Record<string, unknown> }) => e.attrs["shield360.guard.name"]);
		expect(names).toEqual(["agent-authorization", "prompt-protection"]);
	});

	it("keeps decisions made just before a key was revoked, and tells the proxy to forget it", async () => {
		const recent = seed("r", "db_a", { revokedAt: new Date(Date.now() - 60_000) });
		const old = seed("o", "db_a", { revokedAt: new Date(Date.now() - 3600_000) });
		const lapsed = seed("x", "db_a", { expiresAt: new Date(Date.now() - 120_000) });
		const { results } = (await (
			await call(Events.POST, internal("events", { batches: [{ key: recent, events: [decision()] }, { key: old, events: [decision()] }, { key: lapsed, events: [decision()] }] }))
		).json()) as { results: any[] };
		expect(results).toEqual([
			{ valid: false, accepted: 1, withheld: 0 },
			{ valid: false, accepted: 0 },
			{ valid: false, accepted: 1, withheld: 0 },
		]);
		expect(mocked(ingestCollectorEvents).mock.calls.map((x) => x[0].collectorId)).toEqual(["proxykey_pk_r", "proxykey_pk_x"]);
	});

	it("reports invalid keys without writing, throttles per key and withholds a closing organization's", async () => {
		const revoked = seed("r", "db_a", { revokedAt: new Date(Date.now() - 3600_000) });
		const a = seed("a", "db_a");
		const c = seed("c", "db_c");
		const t = seed("t", "db_t");
		mocked(isDatabaseConfigReadOnly).mockImplementation(async (id: string) => id === "db_c");
		mockConsume.mockImplementation(async (bucket: string) => ({ allowed: !bucket.endsWith("pk_t"), resetMs: 1000 }));
		const { results } = (await (
			await call(
				Events.POST,
				internal("events", {
					batches: [
						{ key: revoked, events: [decision()] },
						{ key: "garbage", events: [decision()] },
						{ key: a, events: [decision()] },
						{ key: c, events: [decision()] },
						{ key: t, events: [decision()] },
					],
				})
			)
		).json()) as { results: any[] };
		expect(results).toEqual([
			{ valid: false, accepted: 0 },
			{ valid: false, accepted: 0 },
			{ valid: true, accepted: 1, withheld: 0 },
			{ valid: true, accepted: 0, withheld: 1 },
			{ valid: true, accepted: 0, throttled: true },
		]);
		expect(mocked(ingestCollectorEvents).mock.calls.map((x) => x[0].tenantId)).toEqual(["db_a"]);
	});

	it("applies the device route's limits and rejects malformed bodies", async () => {
		const a = seed("a", "db_a");
		const tooMany = Array.from({ length: 2001 }, () => decision());
		expect((await call(Events.POST, internal("events", { batches: [{ key: a, events: tooMany }] }))).status).toBe(413);
		const batches = Array.from({ length: 101 }, () => ({ key: a, events: [] }));
		expect((await call(Events.POST, internal("events", { batches }))).status).toBe(413);
		expect((await call(Events.POST, internal("events", "{nope"))).status).toBe(400);
		expect((await call(Events.POST, internal("events", { batches: "x" }))).status).toBe(400);
		expect((await call(Events.POST, internal("events", { batches: [null] }))).status).toBe(400);
		expect(ingestCollectorEvents).not.toHaveBeenCalled();
	});

	it("answers 503 when ingest fails, so the proxy keeps the batch", async () => {
		const a = seed("a", "db_a");
		mocked(ingestCollectorEvents).mockRejectedValueOnce(new Error("clickhouse down"));
		expect((await call(Events.POST, internal("events", { batches: [{ key: a, events: [decision()] }] }))).status).toBe(503);
	});
});
