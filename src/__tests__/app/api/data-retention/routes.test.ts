/**
 * @jest-environment node
 *
 * SHIELD: Settings → Data retention's API. Only the organisation role's
 * data_retention.manage may change it (a widened project role cannot);
 * malformed JSON and invalid settings are refused; turning storage on needs
 * confirmation; an environment can only store less, and only one of the
 * caller's organisation; every change is audited with before and after.
 */
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: { findUnique: jest.fn(), findMany: jest.fn() },
		dataRetentionPolicy: { findUnique: jest.fn(), upsert: jest.fn() },
		dataRetentionOverride: { findUnique: jest.fn(), findMany: jest.fn(), upsert: jest.fn(), deleteMany: jest.fn() },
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
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/rbac/entitlements", () => ({ entitled: jest.fn(async () => null) }));

import prisma from "@/lib/prisma";
import * as RetentionRoute from "@/app/api/data-retention/route";
import * as EnvironmentRoute from "@/app/api/data-retention/environments/[id]/route";
import * as CurrentRoute from "@/app/api/data-retention/current/route";
import { combineGrants, currentPrincipal } from "@/lib/rbac/permissions";
import { writeAuditEvent } from "@/lib/audit/record";
import { syncRetentionToCollector } from "@/lib/platform/ingest/sync";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";
import { entitled } from "@/lib/rbac/entitlements";

// Handlers as the tests call them (the test Response stands in for the real one).
const Retention = RetentionRoute as any;
const Environment = EnvironmentRoute as any;
const Current = CurrentRoute as any;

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
};
const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const audits = () => mocked(writeAuditEvent).mock.calls.map(([event]) => event);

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

// SHIELD: activity provenance — tokenized actions are on by default.
const OFF = { storeContent: false, storeToolContent: false, storeSensitiveValues: false, storeFreeText: false, storeActions: true, maskPii: true, keepKinds: [] as string[] };
const ON = { storeContent: true, storeToolContent: true, storeSensitiveValues: true, storeFreeText: true, storeActions: true, maskPii: false, keepKinds: [] as string[] };
let stored: Record<string, unknown> | null;

beforeEach(() => {
	jest.clearAllMocks();
	stored = { ...OFF, noticeSince: new Date("2026-10-03T09:00:00Z"), updatedAt: new Date(), updatedByUserId: null };
	db.dataRetentionPolicy.findUnique.mockImplementation(async () => stored);
	db.dataRetentionPolicy.upsert.mockImplementation(async ({ update }: { update: Record<string, unknown> }) => {
		stored = { ...stored, ...update, updatedAt: new Date() };
		return stored;
	});
	db.databaseConfig.findMany.mockResolvedValue([{ id: "cfg_a", name: "Production", environment: "production", project: { id: "p1", name: "App" } }]);
	db.databaseConfig.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
		where.id === "cfg_a" ? { project: { organisationId: "org_a" } } : where.id === "cfg_b" ? { project: { organisationId: "org_b" } } : null
	);
	db.dataRetentionOverride.findMany.mockResolvedValue([]);
	db.dataRetentionOverride.findUnique.mockResolvedValue(null);
	db.dataRetentionOverride.upsert.mockImplementation(async ({ update }: { update: Record<string, unknown> }) => update);
});

describe("GET /api/data-retention", () => {
	it("shows the organization's setting, its environments and whether the caller may edit", async () => {
		as(role("member"));
		const res = (await Retention.GET(get("/api/data-retention"), {})) as FullResponse;
		expect(res.status).toBe(200);
		const { data } = await res.json();
		expect(data.organisation).toEqual(OFF);
		expect(data.canEdit).toBe(false);
		expect(data.noticeSince).toBe("2026-10-03T09:00:00.000Z");
		expect(data.environments).toEqual([expect.objectContaining({ databaseConfigId: "cfg_a", override: {}, effective: OFF })]);
		as(role("admin"));
		expect((await (await Retention.GET(get("/api/data-retention"), {})).json()).data.canEdit).toBe(true);
	});

	it("needs a signed-in member of an organization", async () => {
		as(null);
		expect(((await Retention.GET(get("/api/data-retention"), {})) as FullResponse).status).toBe(401);
	});
});

describe("PUT /api/data-retention", () => {
	it("is refused to a role without data_retention.manage", async () => {
		as(role("member"));
		const res = (await Retention.PUT(put("/api/data-retention", JSON.stringify({ settings: OFF })), {})) as FullResponse;
		expect(res.status).toBe(403);
		expect(db.dataRetentionPolicy.upsert).not.toHaveBeenCalled();
	});

	it("is out of reach of a project role that grants more than the organization role", async () => {
		const organisation = role("member");
		const widened = combineGrants({ roleKey: "member", permissions: organisation }, { permissions: role("admin") });
		// A project role cannot even carry it…
		expect(widened).not.toContain("data_retention.manage");
		// …and naming it outright does not get past the organisation role.
		as([...widened, "data_retention.manage"], organisation);
		const res = (await Retention.PUT(put("/api/data-retention", JSON.stringify({ settings: OFF })), {})) as FullResponse;
		expect(res.status).toBe(403);
		expect(db.dataRetentionPolicy.upsert).not.toHaveBeenCalled();
	});

	it("refuses malformed JSON and invalid settings with 400", async () => {
		as(role("admin"));
		expect(((await Retention.PUT(put("/api/data-retention", "{not json"), {})) as FullResponse).status).toBe(400);
		expect(((await Retention.PUT(put("/api/data-retention", JSON.stringify({ settings: { ...OFF, storeContent: "yes" } })), {})) as FullResponse).status).toBe(400);
		expect(((await Retention.PUT(put("/api/data-retention", JSON.stringify({ settings: { storeContent: true } })), {})) as FullResponse).status).toBe(400);
		expect(db.dataRetentionPolicy.upsert).not.toHaveBeenCalled();
	});

	it("needs confirmation to store more, and says what it would store", async () => {
		as(role("admin"));
		const res = (await Retention.PUT(put("/api/data-retention", JSON.stringify({ settings: { ...OFF, storeContent: true } })), {})) as FullResponse;
		expect(res.status).toBe(409);
		expect((await res.json()).confirm).toEqual(["storeContent"]);
		expect(db.dataRetentionPolicy.upsert).not.toHaveBeenCalled();
	});

	it("saves, audits before and after (never content), and pushes the setting to the collector", async () => {
		as(role("admin"));
		const res = (await Retention.PUT(put("/api/data-retention", JSON.stringify({ settings: ON, confirm: true })), {})) as FullResponse;
		expect(res.status).toBe(200);
		expect((await res.json()).data.organisation).toEqual(ON);
		const [event] = audits();
		expect(event).toMatchObject({
			action: "data_retention.update",
			targetType: "data_retention_policy",
			targetId: "org_a",
			metadata: expect.objectContaining({ before: OFF, after: ON, confirmed: true }),
		});
		expect(event.metadata.changed).toEqual(["storeContent", "storeToolContent", "storeSensitiveValues", "storeFreeText", "maskPii"]);
		expect(syncRetentionToCollector).toHaveBeenCalledWith(["cfg_a"]);
	});

	it("needs no confirmation to store less, and records nothing when nothing changed", async () => {
		stored = { ...ON, noticeSince: null, updatedAt: new Date() };
		as(role("owner"));
		expect(((await Retention.PUT(put("/api/data-retention", JSON.stringify({ settings: OFF })), {})) as FullResponse).status).toBe(200);
		expect(audits()).toHaveLength(1);
		expect(((await Retention.PUT(put("/api/data-retention", JSON.stringify({ settings: OFF })), {})) as FullResponse).status).toBe(200);
		expect(audits()).toHaveLength(1);
	});
});

// SHIELD: activity provenance.
describe("PUT /api/data-retention from a client that predates Actions (tokenized)", () => {
	it("keeps the organization's storeActions when the body leaves it out", async () => {
		stored = { ...OFF, storeActions: false, noticeSince: null, updatedAt: new Date() };
		as(role("admin"));
		const { storeActions: _omit, ...legacy } = OFF;
		const res = (await Retention.PUT(put("/api/data-retention", JSON.stringify({ settings: legacy })), {})) as FullResponse;
		expect(res.status).toBe(200);
		expect((await res.json()).data.organisation.storeActions).toBe(false);
	});
});

describe("PUT /api/data-retention/environments/{id}", () => {
	const ctx = (id: string) => ({ params: { id } });

	it("lets an environment store less, and audits it", async () => {
		stored = { ...ON, noticeSince: null, updatedAt: new Date() };
		as(role("admin"));
		const res = (await Environment.PUT(put("/api/data-retention/environments/cfg_a", JSON.stringify({ override: { storeContent: false, maskPii: true } })), ctx("cfg_a"))) as FullResponse;
		expect(res.status).toBe(200);
		expect(db.dataRetentionOverride.upsert.mock.calls[0][0].update).toMatchObject({ storeContent: false, maskPii: true, storeToolContent: null });
		expect(audits()[0]).toMatchObject({ action: "data_retention.override.update", targetId: "cfg_a", metadata: expect.objectContaining({ changed: ["storeContent", "maskPii"] }) });
	});

	it("never lets an environment store more than its organization", async () => {
		as(role("admin"));
		const res = (await Environment.PUT(put("/api/data-retention/environments/cfg_a", JSON.stringify({ override: { storeContent: true } })), ctx("cfg_a"))) as FullResponse;
		expect(res.status).toBe(400);
		expect(db.dataRetentionOverride.upsert).not.toHaveBeenCalled();
	});

	it("refuses another organization's environment, an invalid id, malformed JSON and a role without the permission", async () => {
		as(role("admin"));
		expect(((await Environment.PUT(put("/x", JSON.stringify({ override: {} })), ctx("cfg_b"))) as FullResponse).status).toBe(404);
		expect(((await Environment.PUT(put("/x", JSON.stringify({ override: {} })), ctx("../etc"))) as FullResponse).status).toBe(404);
		expect(((await Environment.PUT(put("/x", "nope"), ctx("cfg_a"))) as FullResponse).status).toBe(400);
		as(role("member"));
		expect(((await Environment.PUT(put("/x", JSON.stringify({ override: {} })), ctx("cfg_a"))) as FullResponse).status).toBe(403);
		expect(db.dataRetentionOverride.upsert).not.toHaveBeenCalled();
		expect(db.dataRetentionOverride.deleteMany).not.toHaveBeenCalled();
	});
});

describe("GET /api/data-retention/current", () => {
	it("says whether the caller's environment stores content, and only for their own organization's", async () => {
		as(role("viewer") ?? role("member"));
		mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
		let { data } = await ((await Current.GET(get("/api/data-retention/current"))) as FullResponse).json();
		expect(data).toMatchObject({ storesContent: false, noticeSince: "2026-10-03T09:00:00.000Z" });
		stored = { ...stored, storeContent: true };
		mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_b"]);
		({ data } = await ((await Current.GET(get("/api/data-retention/current"))) as FullResponse).json());
		expect(data).toMatchObject({ storesContent: false, settings: null });
	});
});

// SHIELD: sensitive-value reveal — kinds of personal data kept for an audited reveal.
describe("PUT /api/data-retention keeping kinds of personal data", () => {
	const keeping = (kinds: string[], confirm = true) => put("/api/data-retention", JSON.stringify({ settings: { ...OFF, keepKinds: kinds }, confirm }));

	it("needs confirmation to keep a kind, and names it", async () => {
		as(role("admin"));
		const res = (await Retention.PUT(keeping(["email"], false), {})) as FullResponse;
		expect(res.status).toBe(409);
		expect((await res.json()).confirmKinds).toEqual(["email"]);
		expect(db.dataRetentionPolicy.upsert).not.toHaveBeenCalled();
	});

	it("saves and audits kept kinds", async () => {
		as(role("admin"));
		const res = (await Retention.PUT(keeping(["phone", "email"]), {})) as FullResponse;
		expect(res.status).toBe(200);
		expect((await res.json()).data.organisation.keepKinds).toEqual(["email", "phone"]);
		expect(audits()[0].metadata.changed).toEqual(["keepKinds"]);
	});

	it("refuses unknown kinds with 400", async () => {
		as(role("owner"));
		expect(((await Retention.PUT(keeping(["api_key"]), {})) as FullResponse).status).toBe(400);
	});

	it("keeps card numbers to the owner — an administrator is refused", async () => {
		as(role("admin"));
		expect(((await Retention.PUT(keeping(["payment_card"]), {})) as FullResponse).status).toBe(403);
		as(role("owner"));
		expect(((await Retention.PUT(keeping(["payment_card"]), {})) as FullResponse).status).toBe(200);
	});

	it("on the hosted SaaS, needs the plan feature for each kind (402)", async () => {
		as(role("owner"));
		mocked(entitled).mockImplementation(async (feature: string) => (feature === "secret_value_reveal" ? Response.json({ err: "plan" }, { status: 402 }) : null));
		expect(((await Retention.PUT(keeping(["payment_card"]), {})) as FullResponse).status).toBe(402);
		expect(((await Retention.PUT(keeping(["email"]), {})) as FullResponse).status).toBe(200);
		mocked(entitled).mockImplementation(async (feature: string) => (feature === "sensitive_value_reveal" ? Response.json({ err: "plan" }, { status: 402 }) : null));
		expect(((await Retention.PUT(keeping(["email", "phone"]), {})) as FullResponse).status).toBe(402);
		mocked(entitled).mockResolvedValue(null);
	});

	it("lets anyone who may edit stop keeping a kind, without the plan", async () => {
		stored = { ...OFF, keepKinds: ["email", "payment_card"], noticeSince: null, updatedAt: new Date() };
		as(role("admin"));
		mocked(entitled).mockResolvedValue(Response.json({ err: "plan" }, { status: 402 }));
		const res = (await Retention.PUT(keeping([], false), {})) as FullResponse;
		expect(res.status).toBe(200);
		expect((await res.json()).data.organisation.keepKinds).toEqual([]);
		mocked(entitled).mockResolvedValue(null);
	});

	it("keeps the organization's kinds when an older client leaves them out", async () => {
		stored = { ...OFF, keepKinds: ["email"], noticeSince: null, updatedAt: new Date() };
		as(role("admin"));
		const { keepKinds: _omit, ...legacy } = OFF;
		const res = (await Retention.PUT(put("/api/data-retention", JSON.stringify({ settings: legacy })), {})) as FullResponse;
		expect((await res.json()).data.organisation.keepKinds).toEqual(["email"]);
	});

	it("lets an environment mask every kind its organization keeps", async () => {
		stored = { ...OFF, keepKinds: ["email"], noticeSince: null, updatedAt: new Date() };
		as(role("admin"));
		const res = (await Environment.PUT(put("/api/data-retention/environments/cfg_a", JSON.stringify({ override: { maskPii: true } })), { params: { id: "cfg_a" } })) as FullResponse;
		expect(res.status).toBe(200);
		expect(db.dataRetentionOverride.upsert).toHaveBeenCalledWith(expect.objectContaining({ update: expect.objectContaining({ maskPii: true }) }));
	});
});
