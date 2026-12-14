/**
 * @jest-environment node
 *
 * SHIELD: runtime protection retention — the tenant chooses how long the
 * RASP tables keep exploit attempts, reported packages and snippets. Only
 * the organisation role's data_retention.manage may change it; malformed JSON
 * and out-of-range periods are 400; a longer period saves at once and removes
 * nothing; a shorter one answers 409 with the environments it shortens, and
 * once confirmed saves, removes each environment's older rows and is audited
 * with the periods and what was removed. An environment keeps rows for less,
 * never more, and only one of the caller's organisation.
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
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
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
jest.mock("@/lib/platform/otlp/retention", () => ({ rawRetentionMs: jest.fn(async () => ({ traces: null, logs: null, metrics: null })) }));
jest.mock("@/lib/platform/retention/log-retention-apply", () => ({ applyLogRetention: jest.fn() }));
jest.mock("@/lib/platform/retention/rasp-retention-apply", () => ({ purgeShortenedRasp: jest.fn() }));

import prisma from "@/lib/prisma";
import * as RetentionRoute from "@/app/api/data-retention/route";
import * as OrgRoute from "@/app/api/data-retention/rasp-retention/route";
import * as EnvRoute from "@/app/api/data-retention/environments/[id]/rasp-retention/route";
import * as EnvironmentLogRoute from "@/app/api/data-retention/environments/[id]/log-retention/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { writeAuditEvent } from "@/lib/audit/record";
import { purgeShortenedRasp } from "@/lib/platform/retention/rasp-retention-apply";
import { applyLogRetention } from "@/lib/platform/retention/log-retention-apply";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";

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

const db = prisma as unknown as Record<string, Record<string, jest.Mock>>;
const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const audits = () => mocked(writeAuditEvent).mock.calls.map(([event]) => event);
const as = (permissions: string[] | null) =>
	mocked(currentPrincipal).mockResolvedValue(permissions ? { kind: "user", userId: "user_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null);

const req = (path: string, body: unknown) => new Request(`http://localhost${path}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
const putOrg = (body: unknown) => (OrgRoute as any).PUT(req("/api/data-retention/rasp-retention", body), {}) as Promise<FullResponse>;
const putEnv = (id: string, body: unknown) => (EnvRoute as any).PUT(req(`/api/data-retention/environments/${id}/rasp-retention`, body), { params: { id } }) as Promise<FullResponse>;

const OFF = { storeContent: false, storeToolContent: false, storeSensitiveValues: false, storeFreeText: false, storeActions: true, maskPii: true };
let policy: Record<string, unknown>;
let overrides: Record<string, Record<string, unknown>>;

beforeEach(() => {
	jest.clearAllMocks();
	policy = { ...OFF, logRetentionDays: null, raspEventsDays: null, raspComponentsDays: null, raspSnippetsDays: null, noticeSince: null, updatedAt: new Date(), updatedByUserId: null };
	overrides = {};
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
	db.euAiActProfile.findMany.mockResolvedValue([]);
	mocked(purgeShortenedRasp).mockImplementation(async (id: string) => ({ databaseConfigId: id, status: "applied", statements: [{ kind: "events", table: "shield360_rasp_events", ok: true }] }));
});

describe("GET /api/data-retention: runtime protection data", () => {
	it("shows the defaults, the organisation's periods and each environment's", async () => {
		overrides.cfg_s = { raspEventsDays: 30 };
		as(role("member"));
		const { data } = await ((await (RetentionRoute as any).GET(new Request("http://localhost/api/data-retention"), {})) as FullResponse).json();
		expect(data.raspRetention).toMatchObject({
			organisation: { events: null, components: null, snippets: null },
			organisationDays: { events: 400, components: 90, snippets: 30 },
			defaults: { events: 400, components: 90, snippets: 30 },
		});
		expect(data.raspRetention.environments).toEqual([
			expect.objectContaining({ databaseConfigId: "cfg_a", override: null, effective: { events: 400, components: 90, snippets: 30 } }),
			expect.objectContaining({ databaseConfigId: "cfg_s", override: { events: 30, components: null, snippets: null }, effective: { events: 30, components: 90, snippets: 30 } }),
		]);
	});
});

describe("PUT /api/data-retention/rasp-retention", () => {
	it("needs data_retention.manage", async () => {
		as(role("member"));
		expect((await putOrg({ events: 500 })).status).toBe(403);
		expect(db.dataRetentionPolicy.upsert).not.toHaveBeenCalled();
	});

	it("answers 400 to malformed JSON and out-of-range periods", async () => {
		as(role("admin"));
		for (const body of ["{nope", { events: 0 }, { events: 4000 }, { snippets: 31 }, { components: 1.5 }, { events: "30" }, [1]]) {
			expect((await putOrg(body)).status).toBe(400);
		}
		expect(db.dataRetentionPolicy.upsert).not.toHaveBeenCalled();
	});

	it("saves a longer period at once and removes nothing", async () => {
		as(role("admin"));
		const res = await putOrg({ events: 730, components: null, snippets: null });
		expect(res.status).toBe(200);
		expect(policy.raspEventsDays).toBe(730);
		expect(purgeShortenedRasp).not.toHaveBeenCalled();
		expect(audits()).toContainEqual(expect.objectContaining({ action: "data_retention.rasp_retention.update" }));
	});

	it("asks before shortening, then removes each environment's older rows and audits it", async () => {
		as(role("admin"));
		const first = await putOrg({ events: 60, snippets: 7 });
		expect(first.status).toBe(409);
		const { preview } = await first.json();
		expect(preview.environments.map((e: { databaseConfigId: string }) => e.databaseConfigId)).toEqual(["cfg_a", "cfg_s"]);
		expect(preview.environments[0].shortened).toEqual({ events: 60, snippets: 7 });
		expect(db.dataRetentionPolicy.upsert).not.toHaveBeenCalled();
		expect(purgeShortenedRasp).not.toHaveBeenCalled();

		const res = await putOrg({ events: 60, snippets: 7, confirm: true });
		expect(res.status).toBe(200);
		expect(policy).toMatchObject({ raspEventsDays: 60, raspSnippetsDays: 7, raspComponentsDays: null });
		expect(mocked(purgeShortenedRasp).mock.calls).toEqual([
			["cfg_a", { events: 60, snippets: 7 }],
			["cfg_s", { events: 60, snippets: 7 }],
		]);
		const audit = audits().find((a) => a.action === "data_retention.rasp_retention.update");
		expect(audit.metadata).toMatchObject({ after: { events: 60, snippets: 7 }, purged: [expect.objectContaining({ tenantId: "cfg_a", status: "applied" }), expect.objectContaining({ tenantId: "cfg_s" })] });
		expect((await res.json()).data.purged).toHaveLength(2);
	});

	it("does not purge an environment that already keeps less than the new period", async () => {
		overrides.cfg_s = { raspEventsDays: 10 };
		as(role("admin"));
		await putOrg({ events: 60, confirm: true });
		expect(mocked(purgeShortenedRasp).mock.calls.map(([id]) => id)).toEqual(["cfg_a"]);
	});
});

describe("PUT /api/data-retention/environments/{id}/rasp-retention", () => {
	it("refuses a longer period than the organisation's, and another organisation's environment", async () => {
		as(role("admin"));
		expect((await putEnv("cfg_a", { events: 500 })).status).toBe(400);
		expect((await putEnv("cfg_b", { events: 10, confirm: true })).status).toBe(404);
		expect((await putEnv("bad id", { events: 10 })).status).toBe(404);
		expect(db.dataRetentionOverride.upsert).not.toHaveBeenCalled();
	});

	it("asks before shortening one environment, then removes only its rows", async () => {
		as(role("admin"));
		expect((await putEnv("cfg_s", { components: 14 })).status).toBe(409);
		const res = await putEnv("cfg_s", { components: 14, confirm: true });
		expect(res.status).toBe(200);
		expect(overrides.cfg_s).toMatchObject({ raspComponentsDays: 14, raspEventsDays: null });
		expect(mocked(purgeShortenedRasp).mock.calls).toEqual([["cfg_s", { components: 14 }]]);
		expect(audits()).toContainEqual(expect.objectContaining({ action: "data_retention.rasp_retention.override.update", targetId: "cfg_s" }));
	});

	it("following the organisation again removes nothing and drops a row that overrides nothing", async () => {
		overrides.cfg_s = { raspEventsDays: 10 };
		as(role("admin"));
		const res = await putEnv("cfg_s", { events: null });
		expect(res.status).toBe(200);
		expect(purgeShortenedRasp).not.toHaveBeenCalled();
		expect(overrides.cfg_s).toBeUndefined();
	});

	it("clearing an environment's log period keeps its RASP periods", async () => {
		overrides.cfg_s = { raspEventsDays: 10, logRetentionDays: 7 };
		mocked(applyLogRetention).mockImplementation(async (id: string, hours: number) => ({ databaseConfigId: id, hours, ok: true, tables: [] }));
		as(role("admin"));
		const res = (await (EnvironmentLogRoute as any).PUT(req("/api/data-retention/environments/cfg_s/log-retention", { days: null, confirm: true }), { params: { id: "cfg_s" } })) as FullResponse;
		expect(res.status).toBe(200);
		expect(overrides.cfg_s).toMatchObject({ raspEventsDays: 10 });
	});
});
