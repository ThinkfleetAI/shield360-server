/**
 * @jest-environment node
 *
 * SHIELD: AI app security — the API: SDK routes take only an API key, whose
 * environment is the tenant; settings routes need ai_security.read / .manage
 * and are held to the caller's own environment; malformed JSON and settings
 * are refused with 400; changes and tool decisions are audited; the config is
 * signed with the environment's key and carries the approved pins.
 */
import { createPublicKey, generateKeyPairSync, verify } from "crypto";

type Row = Record<string, any>;
const db: { policies: Row[]; pins: Row[] } = { policies: [], pins: [] };
const CONFIGS: Record<string, { projectId: string; organisationId: string }> = {
	cfg_a: { projectId: "proj_a", organisationId: "org_a" },
	cfg_b: { projectId: "proj_b", organisationId: "org_b" },
};
const keys = generateKeyPairSync("ed25519");
const PUBLIC_PEM = keys.publicKey.export({ type: "spki", format: "pem" }).toString();

const matches = (row: Row, where: Row) => Object.entries(where).every(([k, v]) => (k === "databaseConfigId_app" ? row.databaseConfigId === v.databaseConfigId && row.app === v.app : row[k] === v));

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: {
			findUnique: jest.fn(async ({ where }: Row) => (CONFIGS[where.id] ? { projectId: CONFIGS[where.id].projectId, project: { organisationId: CONFIGS[where.id].organisationId } } : null)),
		},
		aiSecurityAppPolicy: {
			findUnique: jest.fn(async ({ where }: Row) => db.policies.find((r) => matches(r, where)) ?? null),
			upsert: jest.fn(async ({ where, create, update }: Row) => {
				const found = db.policies.find((r) => matches(r, where));
				if (!found) {
					const row = { ...create, updatedAt: new Date() };
					db.policies.push(row);
					return row;
				}
				if (update.policy) found.policy = update.policy;
				if (update.version?.increment) found.version += update.version.increment;
				return found;
			}),
		},
		retiredAttestationKey: { findMany: jest.fn(async () => []) },
		aiSecurityToolPin: {
			findFirst: jest.fn(async ({ where }: Row) => db.pins.find((r) => matches(r, where)) ?? null),
			findMany: jest.fn(async ({ where }: Row) => db.pins.filter((r) => matches(r, where))),
			create: jest.fn(async ({ data }: Row) => {
				const row = { id: `pin${db.pins.length + 1}aaaaaaaaaaa`, ...data };
				db.pins.push(row);
				return row;
			}),
			update: jest.fn(async ({ where, data }: Row) => Object.assign(db.pins.find((r) => r.id === where.id)!, data)),
		},
	},
}));
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_admin", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/organisation", () => ({
	getCurrentOrganisation: jest.fn(async () => ({ id: "org_a" })),
	getCurrentProjectForOrganisation: jest.fn(async () => ({ id: "proj_a" })),
}));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: any) => handler }));
jest.mock("@/helpers/server/auth", () => ({ resolveRequestAuth: jest.fn() }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: async () => ({ allowed: true, remaining: 1, resetMs: 1 }) }) }));
jest.mock("@/lib/platform/ai-code/attestation", () => ({
	getAttestationKey: jest.fn(async () => ({ keyId: "kid1", publicKeyPem: PUBLIC_PEM, privateKeyPem: keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString() })),
}));
jest.mock("@/lib/platform/collector/enforcement-store", () => ({
	effectiveEnforcementPolicy: jest.fn(async () => ({ settings: { customDataKinds: [{ id: "emp", name: "Employee id", match: { type: "masks", masks: ["EMP-######"] } }] } })),
}));
jest.mock("@/lib/platform/collector/ingest", () => ({ ingestCollectorEvents: jest.fn(async ({ events }: Row) => ({ accepted: events.length, unknown: 0, byTable: {} })) }));
jest.mock("@/lib/platform/retention/store", () => ({ contentPolicyFor: jest.fn(async () => ({ customerIdentity: { hashTenants: false, hashKey: "k" } })) }));
jest.mock("@/lib/platform/collector/policy", () => ({ getGuardFingerprintKey: jest.fn(async () => "fp-key") }));
jest.mock("@/lib/platform/collector/queries", () => ({ readCollector: jest.fn(async () => []) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn(async () => null) }));

import * as Config from "@/app/api/ai-security/config/route";
import * as Events from "@/app/api/ai-security/events/route";
import * as Sync from "@/app/api/ai-security/limits/sync/route";
import * as Observe from "@/app/api/ai-security/mcp/observe/route";
import * as App from "@/app/api/ai-security/apps/[app]/route";
import * as AppEvents from "@/app/api/ai-security/apps/[app]/events/route";
import * as Tools from "@/app/api/ai-security/apps/[app]/tools/route";
import * as Decide from "@/app/api/ai-security/apps/[app]/tools/[id]/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { writeAuditEvent } from "@/lib/audit/record";
import { ingestCollectorEvents } from "@/lib/platform/collector/ingest";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const HASH = "a".repeat(64);
const HASH2 = "b".repeat(64);

function as(permissions: string[]) {
	mocked(currentPrincipal).mockResolvedValue({ kind: "user", userId: "user_admin", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) });
}

function req(method: string, path: string, body?: unknown, raw?: string) {
	const text = raw ?? (body === undefined ? "" : JSON.stringify(body));
	const request = {
		method,
		url: `https://app.shield360.ai${path}`,
		headers: { get: (h: string) => (h.toLowerCase() === "authorization" ? "Bearer key" : null) },
		json: async () => JSON.parse(text),
		text: async () => text,
		clone: () => request,
	};
	return request as unknown as Request;
}

async function call(handler: any, request: Request, params: Record<string, string> = {}) {
	const response = await handler(request, { params });
	return { status: response.status as number, body: (await response.json()) as any };
}

beforeEach(() => {
	jest.clearAllMocks();
	db.policies = [];
	db.pins = [];
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	mocked(resolveRequestAuth).mockResolvedValue([null, { via: "apiKey", databaseConfigId: "cfg_a" }]);
	as(["*"]);
});

describe("SDK routes", () => {
	it("refuse anything but an API key", async () => {
		mocked(resolveRequestAuth).mockResolvedValue([null, { via: "session", databaseConfigId: "cfg_a" }]);
		expect((await call(Config.GET, req("GET", "/api/ai-security/config?app=bot"))).status).toBe(401);
		expect((await call(Events.POST, req("POST", "/api/ai-security/events", { events: [] }))).status).toBe(401);
		expect((await call(Sync.POST, req("POST", "/api/ai-security/limits/sync", { app: "bot", entries: [] }))).status).toBe(401);
		expect((await call(Observe.POST, req("POST", "/api/ai-security/mcp/observe", { app: "bot" }))).status).toBe(401);
	});

	it("refuse malformed JSON and bad apps with 400", async () => {
		expect((await call(Events.POST, req("POST", "/api/ai-security/events", undefined, "{nope"))).status).toBe(400);
		expect((await call(Sync.POST, req("POST", "/api/ai-security/limits/sync", undefined, "[1]"))).status).toBe(400);
		expect((await call(Observe.POST, req("POST", "/api/ai-security/mcp/observe", undefined, "nope"))).status).toBe(400);
		expect((await call(Config.GET, req("GET", "/api/ai-security/config"))).status).toBe(400);
		expect((await call(Sync.POST, req("POST", "/api/ai-security/limits/sync", { app: "bot", entries: "x" }))).status).toBe(400);
		expect((await call(Observe.POST, req("POST", "/api/ai-security/mcp/observe", { app: "bot", server: { name: "kb" }, tools: [{ name: "t", descriptionHash: "x", schemaHash: HASH }] }))).status).toBe(400);
	});

	it("serve a signed policy for the key's environment, with approved pins and the organisation's own kinds", async () => {
		db.policies.push({ databaseConfigId: "cfg_a", app: "bot", policy: { output: { mode: "enforce" } }, version: 3, updatedAt: new Date() });
		db.pins.push({ id: "p1", databaseConfigId: "cfg_a", app: "bot", server: "kb", tool: "search", descriptionHash: HASH, schemaHash: HASH2, status: "approved" });
		db.pins.push({ id: "p2", databaseConfigId: "cfg_a", app: "bot", server: "kb", tool: "evil", descriptionHash: HASH, schemaHash: HASH, status: "pending" });
		db.pins.push({ id: "p3", databaseConfigId: "cfg_b", app: "bot", server: "x", tool: "other", descriptionHash: HASH, schemaHash: HASH, status: "approved" });
		const { status, body } = await call(Config.GET, req("GET", "/api/ai-security/config?app=bot"));
		expect(status).toBe(200);
		const [h, b, sig] = body.jws.split(".");
		expect(verify(null, Buffer.from(`${h}.${b}`), createPublicKey({ key: body.publicKey, format: "jwk" }), Buffer.from(sig, "base64url"))).toBe(true);
		const claims = JSON.parse(Buffer.from(b, "base64url").toString());
		expect(claims).toMatchObject({ app: "bot", ver: 3 });
		expect(claims.exp - claims.iat).toBe(3600);
		expect(claims.policy.output.mode).toBe("enforce");
		expect(claims.policy.mcp.tools).toEqual([{ server: "kb", name: "search", descriptionHash: HASH, schemaHash: HASH2 }]);
		expect(claims.policy.customDataKinds[0].id).toBe("emp");
	});

	it("ingest only AI security events, for the key's tenant", async () => {
		const res = await call(
			Events.POST,
			req("POST", "/api/ai-security/events", {
				events: [
					{ name: "shield360.ai_security.event", time: "2026-10-29T00:00:00.000Z", attrs: { "shield360.ai_security.app": "bot", "shield360.ai_security.check": "jailbreak", "shield360.customer.user_id": "u1", "shield360.customer.tenant_id": "acme", "shield360.ai_security.expires_at": "2099-01-01T00:00:00.000Z" } },
					{ name: "shield360.guard.decision", attrs: {} },
				],
				resource: { database_config_id: "cfg_b" },
			})
		);
		expect(res.status).toBe(200);
		expect(res.body.unknown).toBe(1);
		const arg = mocked(ingestCollectorEvents).mock.calls[0][0];
		expect(arg.tenantId).toBe("cfg_a");
		expect(arg.events).toHaveLength(1);
		expect(arg.events[0].attrs["shield360.customer.user_id"]).toMatch(/^uh_/);
		// The platform stamps the expiry from the tenant's period (here the default, 400 days), never the SDK's.
		expect(arg.events[0].attrs["shield360.ai_security.expires_at"]).toBe("2027-12-03T00:00:00.000Z");
	});

	it("sync limit counters and record observed tools as pending", async () => {
		const now = Date.now();
		const entries = [{ scope: "tenant", tenantId: "acme", minute: Math.floor(now / 60_000), day: Math.floor(now / 86_400_000), requests: 3, tokens: 10, costMicros: 0 }];
		const synced = await call(Sync.POST, req("POST", "/api/ai-security/limits/sync", { app: "bot", entries }));
		expect(synced.status).toBe(200);
		expect(synced.body.entries[0].requests).toBe(3);
		const observed = await call(
			Observe.POST,
			req("POST", "/api/ai-security/mcp/observe", { app: "bot", server: { name: "kb", version: "1.0" }, tools: [{ name: "search", descriptionHash: HASH, schemaHash: HASH2, description: "Search.", poisoningScore: 0.1, poisoningRules: ["tool.x", "BAD RULE"] }] })
		);
		expect(observed.body).toEqual({ added: 1 });
		expect(db.pins[0]).toMatchObject({ databaseConfigId: "cfg_a", status: "pending", poisoningRules: ["tool.x"], serverVersion: "1.0" });
		await call(Observe.POST, req("POST", "/api/ai-security/mcp/observe", { app: "bot", server: { name: "kb" }, tools: [{ name: "search", descriptionHash: HASH, schemaHash: HASH2 }] }));
		expect(db.pins).toHaveLength(1);
	});
});

describe("settings routes", () => {
	const params = { app: "bot" };

	it("need ai_security.read to read and ai_security.manage to change", async () => {
		as(["metrics.read"]);
		expect((await call(App.GET, req("GET", "/api/ai-security/apps/bot"), params)).status).toBe(403);
		as(["ai_security.read"]);
		expect((await call(App.GET, req("GET", "/api/ai-security/apps/bot"), params)).status).toBe(200);
		expect((await call(AppEvents.GET, req("GET", "/api/ai-security/apps/bot/events"), params)).status).toBe(200);
		expect((await call(Tools.GET, req("GET", "/api/ai-security/apps/bot/tools"), params)).status).toBe(200);
		expect((await call(App.PUT, req("PUT", "/api/ai-security/apps/bot", { policy: { jailbreak: { mode: "enforce" } } }), params)).status).toBe(403);
		expect(db.policies).toEqual([]);
	});

	it("refuse an environment of another organisation", async () => {
		mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_b"]);
		expect((await call(App.GET, req("GET", "/api/ai-security/apps/bot"), params)).status).toBe(403);
		expect((await call(App.PUT, req("PUT", "/api/ai-security/apps/bot", { policy: { jailbreak: { mode: "enforce" } } }), params)).status).toBe(403);
	});

	it("return defaults, then save a valid change with an audit record and a new version", async () => {
		const read = await call(App.GET, req("GET", "/api/ai-security/apps/bot"), params);
		expect(read.body.data.version).toBe(0);
		expect(read.body.data.policy.output.mode).toBe("monitor");
		expect(read.body.data.signingKeys.keys[0]).toMatchObject({ kty: "OKP", crv: "Ed25519", kid: "kid1" });
		expect(JSON.stringify(read.body.data.signingKeys)).not.toContain("PRIVATE");
		const saved = await call(App.PUT, req("PUT", "/api/ai-security/apps/bot", { policy: { jailbreak: { mode: "enforce" } } }), params);
		expect(saved.status).toBe(200);
		expect(saved.body.data.changed).toEqual(["jailbreak"]);
		expect(db.policies[0]).toMatchObject({ databaseConfigId: "cfg_a", app: "bot", version: 1 });
		const audit = mocked(writeAuditEvent).mock.calls.map((c) => c[0]).find((e: Row) => e.action === "ai_security.policy.update");
		expect(audit?.metadata).toMatchObject({ changed: "jailbreak", enforcing: "jailbreak" });
	});

	it("refuse malformed JSON and invalid settings with 400", async () => {
		expect((await call(App.PUT, req("PUT", "/api/ai-security/apps/bot", undefined, "{x"), params)).status).toBe(400);
		const bad = await call(App.PUT, req("PUT", "/api/ai-security/apps/bot", { policy: { output: { canary: "x" } } }), params);
		expect(bad.status).toBe(400);
		expect(bad.body.err).toContain("output.canary");
		expect((await call(App.GET, req("GET", "/api/ai-security/apps/%0A"), { app: "%0A" })).status).toBe(400);
	});

	it("approve a reported tool of this environment only, audited", async () => {
		db.pins.push({ id: "pinaaaaaaaaaaaa", databaseConfigId: "cfg_a", app: "bot", server: "kb", tool: "search", descriptionHash: HASH, schemaHash: HASH2, status: "pending" });
		db.pins.push({ id: "pinbbbbbbbbbbbb", databaseConfigId: "cfg_b", app: "bot", server: "kb", tool: "search", descriptionHash: HASH, schemaHash: HASH2, status: "pending" });
		const ok = await call(Decide.POST, req("POST", "/api/ai-security/apps/bot/tools/pinaaaaaaaaaaaa", { decision: "approve" }), { app: "bot", id: "pinaaaaaaaaaaaa" });
		expect(ok.status).toBe(200);
		expect(db.pins[0].status).toBe("approved");
		const other = await call(Decide.POST, req("POST", "/api/ai-security/apps/bot/tools/pinbbbbbbbbbbbb", { decision: "approve" }), { app: "bot", id: "pinbbbbbbbbbbbb" });
		expect(other.status).toBe(404);
		expect(db.pins[1].status).toBe("pending");
		expect((await call(Decide.POST, req("POST", "/x", { decision: "maybe" }), { app: "bot", id: "pinaaaaaaaaaaaa" })).status).toBe(400);
		expect(mocked(writeAuditEvent).mock.calls.some((c) => c[0].action === "ai_security.tool.approve")).toBe(true);
	});
});
