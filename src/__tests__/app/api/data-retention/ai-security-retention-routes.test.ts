/**
 * @jest-environment node
 *
 * SHIELD: data retention — how long AI security findings are kept. Only
 * data_retention.manage may change it; malformed JSON and periods that are
 * not offered are refused with 400; a change is saved and audited with the
 * period before and after; a shorter period queues a purge per affected
 * environment; an environment keeps findings for less, never more, and only
 * one of the caller's organisation. The purge cron is cron-only.
 */
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: { findUnique: jest.fn(), findMany: jest.fn() },
		dataRetentionPolicy: { findUnique: jest.fn(), upsert: jest.fn() },
		dataRetentionOverride: { findUnique: jest.fn(), findMany: jest.fn(), upsert: jest.fn(), deleteMany: jest.fn() },
		euAiActProfile: { findMany: jest.fn() },
		retentionPurgeJob: { create: jest.fn(async ({ data }: { data: unknown }) => data) },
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
import * as AiRoute from "@/app/api/data-retention/ai-security/route";
import * as AiEnvRoute from "@/app/api/data-retention/ai-security/environments/[id]/route";
import * as PurgeCron from "@/app/api/data-retention/purge/cron/route";
import { combineGrants, currentPrincipal } from "@/lib/rbac/permissions";
import { writeAuditEvent } from "@/lib/audit/record";
import { rawRetentionMs } from "@/lib/platform/otlp/retention";
import { applyLogRetention } from "@/lib/platform/retention/log-retention-apply";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";

const Retention = RetentionRoute as any;
const Ai = AiRoute as any;
const AiEnv = AiEnvRoute as any;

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
	retentionPurgeJob: { create: jest.Mock };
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
const ORG = "/api/data-retention/ai-security";
const envPath = (id: string) => `/api/data-retention/ai-security/environments/${id}`;
const putOrg = (body: unknown) => Ai.PUT(put(ORG, typeof body === "string" ? body : JSON.stringify(body)), {}) as Promise<FullResponse>;
const putEnv = (id: string, body: unknown) => AiEnv.PUT(put(envPath(id), typeof body === "string" ? body : JSON.stringify(body)), { params: { id } }) as Promise<FullResponse>;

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

describe("AI security findings retention", () => {
	it("shows the default period and each environment", async () => {
		as(role("member"));
		const { data } = await ((await Retention.GET(get("/api/data-retention"), {})) as FullResponse).json();
		expect(data.aiSecurityRetention).toMatchObject({ organisationDays: null, effectiveDays: 400 });
		expect(data.aiSecurityRetention.environments.map((e: any) => [e.databaseConfigId, e.effectiveDays])).toEqual([
			["cfg_a", 400],
			["cfg_s", 400],
		]);
	});

	it("needs data_retention.manage", async () => {
		as(role("member"));
		expect((await putOrg({ days: 90 })).status).toBe(403);
		expect((await putEnv("cfg_a", { days: 30 })).status).toBe(403);
		expect(db.dataRetentionPolicy.upsert).not.toHaveBeenCalled();
	});

	it("refuses malformed JSON and periods that are not offered", async () => {
		as(role("admin"));
		expect((await putOrg("{nope")).status).toBe(400);
		expect((await putOrg({ days: 45 })).status).toBe(400);
		expect((await putEnv("cfg_a", { days: 12 })).status).toBe(400);
	});

	it("saves a shorter period, queues a purge per environment and audits it", async () => {
		as(role("admin"));
		const res = await putOrg({ days: 90 });
		expect(res.status).toBe(200);
		const { data } = await res.json();
		expect(data.aiSecurityRetention.effectiveDays).toBe(90);
		expect(data.purgesQueued).toBe(2);
		expect(db.retentionPurgeJob.create.mock.calls.map(([a]) => [a.data.databaseConfigId, a.data.days])).toEqual([
			["cfg_a", 90],
			["cfg_s", 90],
		]);
		expect(audits().find((e: any) => e.action === "data_retention.ai_security.update")?.metadata).toMatchObject({ before: { days: null, effective: 400 }, after: { days: 90, effective: 90 }, purgesQueued: 2 });
		// Longer again: nothing to purge.
		db.retentionPurgeJob.create.mockClear();
		expect((await (await putOrg({ days: 2557 })).json()).data.purgesQueued).toBe(0);
		expect(db.retentionPurgeJob.create).not.toHaveBeenCalled();
	});

	it("lets an environment keep findings for less, never more, and only its organisation's", async () => {
		as(role("admin"));
		policy = { ...policy, aiSecurityRetentionDays: 90 };
		expect((await putEnv("cfg_a", { days: 180 })).status).toBe(400);
		const ok = await putEnv("cfg_a", { days: 30 });
		expect(ok.status).toBe(200);
		expect(overrides.cfg_a.aiSecurityRetentionDays).toBe(30);
		expect(db.retentionPurgeJob.create).toHaveBeenCalledWith({ data: expect.objectContaining({ databaseConfigId: "cfg_a", days: 30 }) });
		expect(audits().some((e: any) => e.action === "data_retention.ai_security.override.update")).toBe(true);
		expect((await putEnv("cfg_b", { days: 30 })).status).toBe(404);
		expect((await putEnv("bad id!", { days: 30 })).status).toBe(404);
	});

	it("runs purges only for the cron", async () => {
		const res = (await PurgeCron.POST(new Request(url("/api/data-retention/purge/cron"), { method: "POST" }))) as unknown as FullResponse;
		expect(res.status).toBe(401);
	});
});
