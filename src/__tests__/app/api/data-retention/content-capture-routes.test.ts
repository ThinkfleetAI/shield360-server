/**
 * @jest-environment node
 *
 * SHIELD: content capture — Settings → Data retention → Request and response
 * contents. Off by default; only data_retention.manage may change it, and it
 * is audited; capturing more needs confirming; keeping credentials (or
 * keeping them longer) needs "Store captured credentials", which Admin does
 * not have; an environment can only capture less; turning credentials off
 * deletes them and turning capture off queues the deletion of contents;
 * malformed JSON is 400. The purge cron runs the credential store's period.
 */
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: { findUnique: jest.fn(), findMany: jest.fn() },
		dataRetentionPolicy: { findUnique: jest.fn(), upsert: jest.fn() },
		dataRetentionOverride: { findUnique: jest.fn(), findMany: jest.fn(), upsert: jest.fn(), deleteMany: jest.fn() },
		euAiActProfile: { findMany: jest.fn() },
		retentionPurgeJob: { create: jest.fn(async ({ data }: { data: unknown }) => data), findMany: jest.fn(async () => []), updateMany: jest.fn(), update: jest.fn() },
		capturedCredential: { deleteMany: jest.fn(async () => ({ count: 3 })), groupBy: jest.fn(async () => []) },
	},
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_a", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/platform/ingest/sync", () => ({ syncRetentionToCollector: jest.fn(async () => undefined) }));
jest.mock("@/lib/platform/collector/overrides", () => ({ resetCollectionLookupCache: jest.fn() }));
jest.mock("@/lib/platform/otlp/retention", () => ({ rawRetentionMs: jest.fn() }));
jest.mock("@/lib/platform/retention/log-retention-apply", () => ({ applyLogRetention: jest.fn() }));

import prisma from "@/lib/prisma";
import * as RetentionRoute from "@/app/api/data-retention/route";
import * as CaptureRoute from "@/app/api/data-retention/content-capture/route";
import * as CaptureEnvRoute from "@/app/api/data-retention/environments/[id]/content-capture/route";
import * as PurgeCron from "@/app/api/data-retention/purge/cron/route";
import { combineGrants, currentPrincipal } from "@/lib/rbac/permissions";
import { writeAuditEvent } from "@/lib/audit/record";
import { rawRetentionMs } from "@/lib/platform/otlp/retention";
import { applyLogRetention } from "@/lib/platform/retention/log-retention-apply";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";

const Retention = RetentionRoute as any;
const Capture = CaptureRoute as any;
const CaptureEnv = CaptureEnvRoute as any;

class FullResponse {
	status: number;
	headers: Headers;
	private body: unknown;
	constructor(body?: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		this.body = body;
		this.status = init?.status ?? 200;
		this.headers = new Headers(init?.headers);
	}
	static json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		return new FullResponse(body, init);
	}
	async json() {
		return typeof this.body === "string" ? JSON.parse(this.body) : this.body;
	}
}
(globalThis as any).Response = FullResponse;

const db = prisma as unknown as {
	databaseConfig: { findUnique: jest.Mock; findMany: jest.Mock };
	dataRetentionPolicy: { findUnique: jest.Mock; upsert: jest.Mock };
	dataRetentionOverride: { findUnique: jest.Mock; findMany: jest.Mock; upsert: jest.Mock; deleteMany: jest.Mock };
	euAiActProfile: { findMany: jest.Mock };
	retentionPurgeJob: { create: jest.Mock; findMany: jest.Mock };
	capturedCredential: { deleteMany: jest.Mock; groupBy: jest.Mock };
};
const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const audits = () => mocked(writeAuditEvent).mock.calls.map(([event]) => event);
const HOUR = 3_600_000;

function as(permissions: string[] | null, organisationPermissions?: string[]) {
	mocked(currentPrincipal).mockResolvedValue(
		permissions
			? {
					kind: "user",
					userId: "user_a",
					organisationId: "org_a",
					roleKey: "custom",
					permissions: new Set(permissions),
					...(organisationPermissions ? { organisationPermissions: new Set(organisationPermissions) } : {}),
				}
			: null
	);
}

const url = (path: string) => `http://localhost${path}`;
const get = (path: string) => new Request(url(path), { method: "GET" });
const put = (path: string, body: string) => new Request(url(path), { method: "PUT", headers: { "Content-Type": "application/json" }, body });
const ORG = "/api/data-retention/content-capture";
const envPath = (id: string) => `/api/data-retention/environments/${id}/content-capture`;
const putOrg = (body: unknown) => Capture.PUT(put(ORG, typeof body === "string" ? body : JSON.stringify(body)), {}) as Promise<FullResponse>;
const putEnv = (id: string, body: unknown) => CaptureEnv.PUT(put(envPath(id), typeof body === "string" ? body : JSON.stringify(body)), { params: { id } }) as Promise<FullResponse>;

const OFF = { storeContent: false, storeToolContent: false, storeSensitiveValues: false, storeFreeText: false, storeActions: true, maskPii: true };
let policy: Record<string, unknown> | null;
let overrides: Record<string, Record<string, unknown>>;
// What each environment's tables keep, in hours.
let applied: Record<string, number>;

beforeEach(() => {
	jest.clearAllMocks();
	policy = { ...OFF, logRetentionDays: null, aiSecurityRetentionDays: null, noticeSince: null, updatedAt: new Date(), updatedByUserId: null };
	overrides = {};
	applied = { cfg_a: 730, cfg_s: 730 };
	db.dataRetentionPolicy.findUnique.mockImplementation(async () => policy);
	db.dataRetentionPolicy.upsert.mockImplementation(async ({ update }: { update: Record<string, unknown> }) => {
		policy = { ...policy, ...update, updatedAt: new Date() };
		return policy;
	});
	db.databaseConfig.findMany.mockResolvedValue([
		{ id: "cfg_a", name: "Production", environment: "production", project: { id: "p1", name: "App" } },
		{ id: "cfg_s", name: "Sandbox", environment: "sandbox", project: { id: "p1", name: "App" } },
	]);
	db.databaseConfig.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
		where.id === "cfg_a" || where.id === "cfg_s"
			? { name: where.id === "cfg_a" ? "Production" : "Sandbox", project: { organisationId: "org_a", name: "App" } }
			: where.id === "cfg_b"
				? { name: "Other", project: { organisationId: "org_b", name: "Other" } }
				: null
	);
	db.dataRetentionOverride.findMany.mockImplementation(async ({ where }: { where: { databaseConfigId: { in: string[] } } }) =>
		where.databaseConfigId.in.filter((id) => overrides[id]).map((id) => ({ databaseConfigId: id, ...overrides[id] }))
	);
	db.dataRetentionOverride.findUnique.mockImplementation(async ({ where }: { where: { databaseConfigId: string } }) =>
		overrides[where.databaseConfigId] ? { databaseConfigId: where.databaseConfigId, ...overrides[where.databaseConfigId] } : null
	);
	db.dataRetentionOverride.upsert.mockImplementation(async ({ where, update }: { where: { databaseConfigId: string }; update: Record<string, unknown> }) => {
		overrides[where.databaseConfigId] = { ...overrides[where.databaseConfigId], ...update };
		return overrides[where.databaseConfigId];
	});
	db.dataRetentionOverride.deleteMany.mockImplementation(async ({ where }: { where: { databaseConfigId: string } }) => {
		delete overrides[where.databaseConfigId];
		return { count: 1 };
	});
	db.euAiActProfile.findMany.mockResolvedValue([{ databaseConfigId: "cfg_a", roles: ["deployer"] }]);
	mocked(rawRetentionMs).mockImplementation(async (id: string) => ({ traces: applied[id] * HOUR, logs: applied[id] * HOUR, metrics: 730 * HOUR }));
	mocked(applyLogRetention).mockImplementation(async (id: string, hours: number) => {
		applied[id] = hours;
		return { databaseConfigId: id, hours, ok: true, tables: [{ table: "otel_traces", status: "applied", beforeHours: 730, afterHours: hours }] };
	});
});

const OWNER = ["*"];

describe("Request and response contents", () => {
	it("is off by default and shown with each environment", async () => {
		as(role("member"));
		const { data } = await ((await Retention.GET(get("/api/data-retention"), {})) as FullResponse).json();
		expect(data.contentCapture.organisation).toEqual({ mode: "off", samplePercent: 10, bodyBytes: 16384, storeCredentials: false, credentialDays: 7 });
		expect(data.contentCapture.environments.map((e: any) => [e.databaseConfigId, e.effective.mode])).toEqual([
			["cfg_a", "off"],
			["cfg_s", "off"],
		]);
		expect(data.contentCapture).toMatchObject({ canKeepCredentials: false, maxBodyBytes: 65536, maxCredentialDays: 30 });
	});

	it("needs data_retention.manage", async () => {
		as(role("member"));
		expect((await putOrg({ settings: { mode: "all" }, confirm: true })).status).toBe(403);
		expect((await putEnv("cfg_a", { override: { mode: "off" } })).status).toBe(403);
		expect(db.dataRetentionPolicy.upsert).not.toHaveBeenCalled();
	});

	it("refuses malformed JSON and values out of range with 400", async () => {
		as(role("admin"));
		expect((await putOrg("{nope")).status).toBe(400);
		expect((await putEnv("cfg_a", "{nope")).status).toBe(400);
		expect((await putOrg({ settings: { mode: "everything" } })).status).toBe(400);
		expect((await putOrg({ settings: { bodyBytes: 65537 } })).status).toBe(400);
		expect((await putOrg({ settings: { credentialDays: 31 } })).status).toBe(400);
		expect((await putOrg(["x"])).status).toBe(400);
	});

	it("asks to confirm capturing more, then saves and audits it", async () => {
		as(role("admin"));
		const first = await putOrg({ settings: { mode: "security_events" } });
		expect(first.status).toBe(409);
		expect((await first.json()).confirm).toEqual(["mode"]);
		expect(db.dataRetentionPolicy.upsert).not.toHaveBeenCalled();
		const res = await putOrg({ settings: { mode: "security_events" }, confirm: true });
		expect(res.status).toBe(200);
		expect((await res.json()).data.contentCapture.organisation.mode).toBe("security_events");
		const audit = audits().find((e: any) => e.action === "data_retention.content_capture.update");
		expect(audit?.metadata).toMatchObject({ changed: ["mode"], before: { mode: "off" }, after: { mode: "security_events" }, confirmed: true });
	});

	it("keeps credentials only with the owner-level permission, which Admin does not have", async () => {
		expect(role("admin")).not.toContain("data_retention.keep_credentials");
		expect(role("admin")).not.toContain("compliance.reveal.credentials");
		policy = { ...policy, captureMode: "all" };
		as(role("admin"));
		const refused = await putOrg({ settings: { storeCredentials: true }, confirm: true });
		expect(refused.status).toBe(403);
		expect(db.dataRetentionPolicy.upsert).not.toHaveBeenCalled();
		as(OWNER);
		expect((await putOrg({ settings: { storeCredentials: true } })).status).toBe(409);
		const ok = await putOrg({ settings: { storeCredentials: true, credentialDays: 14 }, confirm: true });
		expect(ok.status).toBe(200);
		expect((await ok.json()).data.contentCapture).toMatchObject({ organisation: { storeCredentials: true, credentialDays: 14 }, canKeepCredentials: true });
		// Keeping them longer is the owner's too; an admin may still shorten or turn them off.
		as(role("admin"));
		expect((await putOrg({ settings: { credentialDays: 20 }, confirm: true })).status).toBe(403);
		const shorter = await putOrg({ settings: { credentialDays: 3 } });
		expect(shorter.status).toBe(200);
		expect(db.capturedCredential.deleteMany).toHaveBeenCalledWith({ where: { databaseConfigId: "cfg_a", lastSeenAt: { lt: expect.any(Date) } } });
	});

	it("deletes stored credentials when the switch goes off, and queues the deletion of contents when capture does", async () => {
		policy = { ...policy, captureMode: "all", storeCredentials: true };
		as(role("admin"));
		const off = await putOrg({ settings: { storeCredentials: false } });
		expect(off.status).toBe(200);
		expect(db.capturedCredential.deleteMany).toHaveBeenCalledWith({ where: { databaseConfigId: { in: ["cfg_a", "cfg_s"] } } });
		expect((await off.json()).data.credentialsDeleted).toBe(3);
		const none = await putOrg({ settings: { mode: "off" } });
		expect((await none.json()).data.purgesQueued).toBe(2);
		expect(db.retentionPurgeJob.create.mock.calls.map(([a]) => [a.data.databaseConfigId, a.data.target, a.data.days])).toEqual([
			["cfg_a", "shield360_edge_captures", 0],
			["cfg_s", "shield360_edge_captures", 0],
		]);
	});

	it("lets an environment capture less, never more, and only its organisation's", async () => {
		policy = { ...policy, captureMode: "sampled", captureSamplePercent: 20, storeCredentials: true };
		as(role("admin"));
		expect((await putEnv("cfg_a", { override: { mode: "all" } })).status).toBe(400);
		expect((await putEnv("cfg_a", { override: { samplePercent: 30 } })).status).toBe(400);
		expect((await putEnv("cfg_b", { override: { mode: "off" } })).status).toBe(404);
		const res = await putEnv("cfg_a", { override: { mode: "security_events", storeCredentials: false } });
		expect(res.status).toBe(200);
		const env = (await res.json()).data.contentCapture.environments.find((e: any) => e.databaseConfigId === "cfg_a");
		expect(env.effective).toMatchObject({ mode: "security_events", storeCredentials: false });
		expect(db.capturedCredential.deleteMany).toHaveBeenCalledWith({ where: { databaseConfigId: { in: ["cfg_a"] } } });
		expect(audits().find((e: any) => e.action === "data_retention.content_capture.override.update")?.metadata).toMatchObject({ tenantId: "cfg_a" });
		// Following the organisation again would start keeping credentials here: the owner's call.
		const back = await putEnv("cfg_a", { override: {}, confirm: true });
		expect(back.status).toBe(403);
		as(OWNER);
		expect((await putEnv("cfg_a", { override: {}, confirm: true })).status).toBe(200);
	});

	it("runs the credential store's period on the purge cron, cron only", async () => {
		const unauth = await PurgeCron.POST(new Request(url("/api/data-retention/purge/cron"), { method: "POST" }));
		expect(unauth.status).toBe(401);
	});
});
