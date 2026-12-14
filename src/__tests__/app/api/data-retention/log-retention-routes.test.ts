/**
 * @jest-environment node
 *
 * SHIELD: log retention's API. Only the organisation role's
 * data_retention.manage may change it (a widened project role cannot);
 * malformed JSON and invalid periods are refused; every change first answers
 * 409 with what it would do; once confirmed it is saved, applied to each
 * environment's tables and audited with the periods before and after. An
 * environment keeps logs for less, never more, and only one of the caller's
 * organisation. Content storage never changes.
 */
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: { findUnique: jest.fn(), findMany: jest.fn() },
		dataRetentionPolicy: { findUnique: jest.fn(), upsert: jest.fn() },
		dataRetentionOverride: { findUnique: jest.fn(), findMany: jest.fn(), upsert: jest.fn(), deleteMany: jest.fn() },
		euAiActProfile: { findMany: jest.fn() },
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
import * as LogRoute from "@/app/api/data-retention/log-retention/route";
import * as EnvironmentLogRoute from "@/app/api/data-retention/environments/[id]/log-retention/route";
import { combineGrants, currentPrincipal } from "@/lib/rbac/permissions";
import { writeAuditEvent } from "@/lib/audit/record";
import { rawRetentionMs } from "@/lib/platform/otlp/retention";
import { applyLogRetention } from "@/lib/platform/retention/log-retention-apply";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";

const Retention = RetentionRoute as any;
const Log = LogRoute as any;
const EnvironmentLog = EnvironmentLogRoute as any;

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
const ORG = "/api/data-retention/log-retention";
const envPath = (id: string) => `/api/data-retention/environments/${id}/log-retention`;
const putOrg = (body: unknown) => Log.PUT(put(ORG, typeof body === "string" ? body : JSON.stringify(body)), {}) as Promise<FullResponse>;
const putEnv = (id: string, body: unknown) => EnvironmentLog.PUT(put(envPath(id), typeof body === "string" ? body : JSON.stringify(body)), { params: { id } }) as Promise<FullResponse>;

const OFF = { storeContent: false, storeToolContent: false, storeSensitiveValues: false, storeFreeText: false, storeActions: true, maskPii: true, keepKinds: [] as string[] };
let policy: Record<string, unknown> | null;
let overrides: Record<string, Record<string, unknown>>;
// What each environment's tables keep, in hours.
let applied: Record<string, number>;

beforeEach(() => {
	jest.clearAllMocks();
	policy = { ...OFF, logRetentionDays: null, noticeSince: null, updatedAt: new Date(), updatedByUserId: null };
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

describe("GET /api/data-retention: log retention", () => {
	it("shows the period, each environment and suggests the preset where a deployer's logs are short", async () => {
		as(role("member"));
		const { data } = await ((await Retention.GET(get("/api/data-retention"), {})) as FullResponse).json();
		expect(data.logRetention).toMatchObject({ organisationDays: null, defaultHours: 730, euAiActDays: 183, tables: ["otel_traces", "otel_traces_trace_id_ts", "otel_logs"], suggestEuAiAct: true });
		expect(data.logRetention.environments).toEqual([
			expect.objectContaining({ databaseConfigId: "cfg_a", euRole: true, meetsEuAiAct: false, effectiveHours: 730, appliedHours: 730 }),
			expect.objectContaining({ databaseConfigId: "cfg_s", euRole: false, meetsEuAiAct: false }),
		]);
	});

	it("does not suggest it where no role that keeps logs is recorded", async () => {
		db.euAiActProfile.findMany.mockResolvedValue([{ databaseConfigId: "cfg_a", roles: ["importer"] }]);
		as(role("member"));
		const { data } = await ((await Retention.GET(get("/api/data-retention"), {})) as FullResponse).json();
		expect(data.logRetention.suggestEuAiAct).toBe(false);
	});
});

describe("PUT /api/data-retention/log-retention", () => {
	it("is refused to a role without data_retention.manage, and to a widened project role", async () => {
		as(role("member"));
		expect((await putOrg({ preset: "eu_ai_act_logs", confirm: true })).status).toBe(403);
		const organisation = role("member");
		const widened = combineGrants({ roleKey: "member", permissions: organisation }, { permissions: role("admin") });
		as([...widened, "data_retention.manage"], organisation);
		expect((await putOrg({ preset: "eu_ai_act_logs", confirm: true })).status).toBe(403);
		expect(db.dataRetentionPolicy.upsert).not.toHaveBeenCalled();
		expect(applyLogRetention).not.toHaveBeenCalled();
	});

	it("refuses malformed JSON and invalid periods with 400", async () => {
		as(role("admin"));
		expect((await putOrg("{not json")).status).toBe(400);
		for (const body of [{ preset: "forever" }, { days: 0 }, { days: 9999 }, { days: "183" }, {}]) expect((await putOrg(body)).status).toBe(400);
		expect(db.dataRetentionPolicy.upsert).not.toHaveBeenCalled();
	});

	it("answers 409 with the preset's effect before it is confirmed, and changes nothing", async () => {
		overrides.cfg_s = { logRetentionDays: 7 };
		applied.cfg_s = 168;
		as(role("admin"));
		const res = await putOrg({ preset: "eu_ai_act_logs" });
		expect(res.status).toBe(409);
		const { preview } = await res.json();
		expect(preview).toMatchObject({ beforeDays: null, afterDays: 183, beforeHours: 730, afterHours: 4392, storageFactor: 6, tables: ["otel_traces", "otel_traces_trace_id_ts", "otel_logs"] });
		expect(preview.environments).toEqual([
			expect.objectContaining({ databaseConfigId: "cfg_a", beforeHours: 730, afterHours: 4392, narrowed: false, meetsEuAiAct: true }),
			expect.objectContaining({ databaseConfigId: "cfg_s", beforeHours: 168, afterHours: 168, narrowed: true }),
		]);
		expect(db.dataRetentionPolicy.upsert).not.toHaveBeenCalled();
		expect(applyLogRetention).not.toHaveBeenCalled();
	});

	it("applies the preset once confirmed: saved, applied to every environment, audited, content untouched", async () => {
		overrides.cfg_s = { logRetentionDays: 7 };
		applied.cfg_s = 168;
		as(role("admin"));
		const res = await putOrg({ preset: "eu_ai_act_logs", confirm: true });
		expect(res.status).toBe(200);
		const { data } = await res.json();
		expect(policy?.logRetentionDays).toBe(183);
		// Content storage does not change.
		expect(data.organisation).toEqual(OFF);
		expect(db.dataRetentionPolicy.upsert.mock.calls[0][0].update).toEqual({ logRetentionDays: 183, updatedByUserId: "user_a" });
		expect(mocked(applyLogRetention).mock.calls).toEqual([
			["cfg_a", 4392],
			["cfg_s", 168],
		]);
		expect(data.logRetention).toMatchObject({ organisationDays: 183, suggestEuAiAct: false });
		expect(data.applied).toHaveLength(2);
		const [event] = audits();
		expect(event).toMatchObject({
			action: "data_retention.log_retention.update",
			targetType: "data_retention_policy",
			targetId: "org_a",
			metadata: expect.objectContaining({ preset: "eu_ai_act_logs", before: { days: null, hours: 730 }, after: { days: 183, hours: 4392 } }),
		});
		expect(event.metadata.environments).toEqual([
			{ tenantId: "cfg_a", beforeHours: 730, afterHours: 4392, narrowed: false },
			{ tenantId: "cfg_s", beforeHours: 168, afterHours: 168, narrowed: true },
		]);
	});

	it("lowers back to the default the same way, and does nothing when nothing would change", async () => {
		policy = { ...policy, logRetentionDays: 183 };
		applied = { cfg_a: 4392, cfg_s: 4392 };
		as(role("owner"));
		expect((await putOrg({ preset: "default" })).status).toBe(409);
		const res = await putOrg({ preset: "default", confirm: true });
		expect(res.status).toBe(200);
		expect(policy?.logRetentionDays).toBeNull();
		expect(mocked(applyLogRetention).mock.calls).toEqual([
			["cfg_a", 730],
			["cfg_s", 730],
		]);
		expect(audits()[0].metadata).toMatchObject({ before: { days: 183, hours: 4392 }, after: { days: null, hours: 730 } });
		jest.clearAllMocks();
		const again = await putOrg({ preset: "default" });
		expect(again.status).toBe(200);
		expect(applyLogRetention).not.toHaveBeenCalled();
		expect(audits()).toHaveLength(0);
	});
});

describe("PUT /api/data-retention/environments/{id}/log-retention", () => {
	beforeEach(() => {
		policy = { ...policy, logRetentionDays: 183 };
		applied = { cfg_a: 4392, cfg_s: 4392 };
	});

	it("lets an environment keep logs for less, after confirmation, and audits it", async () => {
		as(role("admin"));
		const preview = await putEnv("cfg_s", { days: 30 });
		expect(preview.status).toBe(409);
		expect((await preview.json()).preview.environments[0]).toMatchObject({ databaseConfigId: "cfg_s", afterHours: 720, narrowed: true, deletes: true });
		expect(applyLogRetention).not.toHaveBeenCalled();
		const res = await putEnv("cfg_s", { days: 30, confirm: true });
		expect(res.status).toBe(200);
		expect(overrides.cfg_s.logRetentionDays).toBe(30);
		expect(applyLogRetention).toHaveBeenCalledWith("cfg_s", 720);
		expect(audits()[0]).toMatchObject({
			action: "data_retention.log_retention.override.update",
			targetType: "data_retention_override",
			targetId: "cfg_s",
			metadata: expect.objectContaining({ before: { days: null, hours: 4392 }, after: { days: 30, hours: 720 } }),
		});
	});

	it("refuses an environment more than the organization", async () => {
		as(role("admin"));
		const res = await putEnv("cfg_s", { days: 365, confirm: true });
		expect(res.status).toBe(400);
		expect(db.dataRetentionOverride.upsert).not.toHaveBeenCalled();
		expect(applyLogRetention).not.toHaveBeenCalled();
	});

	it("follows the organization again on null, keeping the environment's content override", async () => {
		overrides.cfg_s = { logRetentionDays: 30, storeActions: false };
		applied.cfg_s = 720;
		as(role("admin"));
		expect((await putEnv("cfg_s", { days: null, confirm: true })).status).toBe(200);
		expect(overrides.cfg_s).toMatchObject({ logRetentionDays: null, storeActions: false });
		expect(applyLogRetention).toHaveBeenCalledWith("cfg_s", 4392);
	});

	it("refuses another organization's environment, a bad id, malformed JSON and the wrong role", async () => {
		as(role("admin"));
		expect((await putEnv("cfg_b", { days: 7, confirm: true })).status).toBe(404);
		expect((await putEnv("bad id!", { days: 7, confirm: true })).status).toBe(404);
		expect((await putEnv("cfg_s", "{nope")).status).toBe(400);
		expect((await putEnv("cfg_s", { days: 1.5, confirm: true })).status).toBe(400);
		as(role("member"));
		expect((await putEnv("cfg_s", { days: 7, confirm: true })).status).toBe(403);
		expect(applyLogRetention).not.toHaveBeenCalled();
	});
});
