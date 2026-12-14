/**
 * @jest-environment node
 *
 * SHIELD: feature flags — the management routes and the SDK rules feed.
 * Sign-in and permissions are enforced on the server; malformed JSON is a
 * 400; a flag of another environment is never found; every save is a version
 * and an audit record (field names only); change control holds a change for
 * a second person when approval is required and a freeze answers 423; the
 * SDK feed needs an API key, leaves archived flags out and answers 304 when
 * nothing changed.
 */

type Row = Record<string, any>;

function fakeDb() {
	const configs: Row[] = [
		{ id: "cfg_a", projectId: "proj_a", project: { organisationId: "org_a" } },
		{ id: "cfg_b", projectId: "proj_b", project: { organisationId: "org_b" } },
	];
	const flags: Row[] = [];
	const versions: Row[] = [];
	const pending: Row[] = [];
	const control = new Map<string, Row>();
	let n = 0;
	const match = (row: Row, where: Row = {}) =>
		Object.entries(where).every(([k, v]) => {
			if (v && typeof v === "object" && !(v instanceof Date)) {
				if ("not" in v) return row[k] !== v.not;
				if ("in" in v) return (v.in as unknown[]).includes(row[k]);
				if ("notIn" in v) return !(v.notIn as unknown[]).includes(row[k]);
			}
			return row[k] === v;
		});
	const db: Row = {
		flags,
		versions,
		pending,
		control,
		databaseConfig: { findUnique: jest.fn(async ({ where }: Row) => configs.find((c) => c.id === where.id) || null) },
		user: { findMany: jest.fn(async () => [{ id: "author", email: "author@example.com" }, { id: "approver", email: "approver@example.com" }]) },
		policyChangeControl: { findUnique: jest.fn(async ({ where }: Row) => control.get(where.organisationId) || null) },
		featureFlag: {
			findMany: jest.fn(async ({ where }: Row) => flags.filter((r) => match(r, where)).sort((a, b) => (a.key < b.key ? -1 : 1))),
			findFirst: jest.fn(async ({ where }: Row) => flags.find((r) => match(r, where)) || null),
			count: jest.fn(async ({ where }: Row) => flags.filter((r) => match(r, where)).length),
			create: jest.fn(async ({ data }: Row) => {
				const row = { id: `flag${++n}`, createdAt: new Date(), updatedAt: new Date(), ...JSON.parse(JSON.stringify(data)) };
				flags.push(row);
				return row;
			}),
			updateMany: jest.fn(async ({ where, data }: Row) => {
				const hit = flags.filter((r) => match(r, where));
				for (const r of hit) Object.assign(r, JSON.parse(JSON.stringify(data)), { updatedAt: new Date() });
				return { count: hit.length };
			}),
		},
		// SHIELD: segments ride along in the feed; none in these tests.
		featureFlagSegment: { findMany: jest.fn(async () => []) },
		featureFlagVersion: {
			create: jest.fn(async ({ data }: Row) => {
				versions.push({ comment: "", approvedByUserId: null, ...JSON.parse(JSON.stringify(data)), createdAt: new Date() });
				return data;
			}),
			findMany: jest.fn(async ({ where }: Row) => versions.filter((v) => v.flagId === where.flagId).sort((a, b) => b.version - a.version)),
			findFirst: jest.fn(async ({ where }: Row) => versions.find((v) => match(v, where)) || null),
		},
		pendingPolicyChange: {
			create: jest.fn(async ({ data }: Row) => {
				const row = { id: `chg${++n}`, decidedByUserId: null, decidedAt: null, decisionComment: "", appliedAt: null, createdAt: new Date(), updatedAt: new Date(), ...data };
				pending.push(row);
				return row;
			}),
			count: jest.fn(async ({ where }: Row) => pending.filter((r) => match(r, where)).length),
			findMany: jest.fn(async ({ where }: Row) => pending.filter((r) => match(r, where))),
			findFirst: jest.fn(async ({ where }: Row) => pending.find((r) => match(r, where)) || null),
			updateMany: jest.fn(async ({ where, data }: Row) => {
				const hit = pending.filter((r) => match(r, where));
				for (const r of hit) Object.assign(r, data);
				return { count: hit.length };
			}),
			update: jest.fn(async ({ where, data }: Row) => Object.assign(pending.find((r) => r.id === where.id)!, data)),
		},
	};
	db.$transaction = jest.fn(async (work: (tx: Row) => Promise<unknown>) => {
		const snapshot = { flags: flags.map((r) => ({ ...r })), versions: [...versions], pending: pending.map((p) => ({ ...p })) };
		try {
			return await work(db);
		} catch (err) {
			flags.splice(0, flags.length, ...snapshot.flags);
			versions.splice(0, versions.length, ...snapshot.versions);
			pending.splice(0, pending.length, ...snapshot.pending);
			throw err;
		}
	});
	return db;
}

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/helpers/server/auth", () => ({ resolveRequestAuth: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/status", () => ({
	licenseRequired: jest.fn(() => false),
	licenseAllowsChange: jest.fn(async () => ({ allowed: true })),
}));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "author", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Flags from "@/app/api/flags/route";
import * as Flag from "@/app/api/flags/[id]/route";
import * as Toggle from "@/app/api/flags/[id]/toggle/route";
import * as Archive from "@/app/api/flags/[id]/archive/route";
import * as Revert from "@/app/api/flags/[id]/revert/route";
import * as Rules from "@/app/api/flags/rules/route";
import { POST as APPROVE } from "@/app/api/compliance/change-control/changes/[id]/approve/route";
import { GET as LIST_CHANGES } from "@/app/api/compliance/change-control/changes/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { writeAuditEvent } from "@/lib/audit/record";
import { evaluate } from "@/lib/platform/flags/engine";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const READER = ["flags.read", "observability.read"];
const MANAGER = [...READER, "flags.manage"];
const APPROVER = [...MANAGER, "policies.approve"];

function as(userId: string, permissions: string[], organisationId = "org_a") {
	mocked(currentPrincipal).mockResolvedValue({ kind: "user", userId, organisationId, roleKey: "custom", permissions: new Set(permissions) });
}

function req(method: string, path: string, body?: unknown, raw?: string, headers: Record<string, string> = {}) {
	return new Request(`https://app.shield360.ai${path}`, {
		method,
		headers: body === undefined && raw === undefined ? headers : { "content-type": "application/json", ...headers },
		body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body),
	});
}

async function call(handler: any, request: Request, params?: Record<string, string>) {
	const response = await handler(request, { params: params || {} });
	const text = await response.text();
	return { status: response.status as number, body: (text ? JSON.parse(text) : null) as any, headers: response.headers as Headers };
}

const FLAG = {
	key: "new-checkout",
	name: "New checkout",
	type: "boolean",
	variations: [
		{ key: "on", value: true },
		{ key: "off", value: false },
	],
	offVariation: "off",
	rules: [{ id: "beta", conditions: [{ attribute: "plan", operator: "in", values: ["pro", "team"] }], serve: { variation: "on" } }],
	fallthrough: { rollout: { weights: [{ variation: "on", weight: 25000 }, { variation: "off", weight: 75000 }] } },
};

let db: any;

beforeEach(() => {
	jest.clearAllMocks();
	db = mockHolder.db = fakeDb();
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	as("author", MANAGER);
});

const actions = () => mocked(writeAuditEvent).mock.calls.map(([r]) => r.action);
const create = async (body: Row = FLAG) => {
	const res = await call(Flags.POST, req("POST", "/api/flags", body));
	expect(res.status).toBe(201);
	return res.body.data.id as string;
};

describe("access", () => {
	it("refuses a caller who is not signed in", async () => {
		mocked(currentPrincipal).mockResolvedValue(null);
		expect((await call(Flags.GET, req("GET", "/api/flags"))).status).toBe(401);
		expect((await call(Flags.POST, req("POST", "/api/flags", FLAG))).status).toBe(401);
	});

	it("lets a reader list flags but not change them", async () => {
		const id = await create();
		as("viewer", READER);
		const list = await call(Flags.GET, req("GET", "/api/flags"));
		expect(list.status).toBe(200);
		expect(list.body.data).toMatchObject({ canManage: false, flags: [{ key: "new-checkout", on: false, version: 1 }] });
		expect((await call(Flags.POST, req("POST", "/api/flags", { ...FLAG, key: "other" }))).status).toBe(403);
		expect((await call(Flag.PATCH, req("PATCH", `/api/flags/${id}`, { name: "x" }), { id })).status).toBe(403);
		expect((await call(Toggle.POST, req("POST", `/api/flags/${id}/toggle`, { on: true }), { id })).status).toBe(403);
		expect((await call(Archive.POST, req("POST", `/api/flags/${id}/archive`, { archived: true }), { id })).status).toBe(403);
		expect(db.flags[0]).toMatchObject({ on: false, archived: false, version: 1 });
	});

	it("refuses a caller without the read permission", async () => {
		as("nobody", ["metrics.read"]);
		expect((await call(Flags.GET, req("GET", "/api/flags"))).status).toBe(403);
	});

	it("never finds a flag of another environment", async () => {
		const id = await create();
		mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_b"]);
		as("other", MANAGER, "org_b");
		expect((await call(Flag.GET, req("GET", `/api/flags/${id}`), { id })).status).toBe(404);
		expect((await call(Toggle.POST, req("POST", `/api/flags/${id}/toggle`, { on: true }), { id })).status).toBe(404);
		expect((await call(Flags.GET, req("GET", "/api/flags"))).body.data.flags).toEqual([]);
		expect(db.flags[0].on).toBe(false);
	});

	it("refuses an environment outside the caller's organisation", async () => {
		mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_b"]);
		expect((await call(Flags.POST, req("POST", "/api/flags", FLAG))).status).toBe(403);
		expect(db.flags).toHaveLength(0);
	});

	it("rejects a malformed id", async () => {
		expect((await call(Flag.GET, req("GET", "/api/flags/..%2Fx"), { id: "../x" })).status).toBe(404);
	});
});

describe("input", () => {
	it.each([
		["POST /api/flags", () => call(Flags.POST, req("POST", "/api/flags", undefined, "{bad"))],
		["PATCH /api/flags/[id]", () => call(Flag.PATCH, req("PATCH", "/api/flags/x", undefined, "{bad"), { id: "x" })],
		["toggle", () => call(Toggle.POST, req("POST", "/api/flags/x/toggle", undefined, "nope"), { id: "x" })],
		["archive", () => call(Archive.POST, req("POST", "/api/flags/x/archive", undefined, "[1]"), { id: "x" })],
		["revert", () => call(Revert.POST, req("POST", "/api/flags/x/revert", undefined, ""), { id: "x" })],
	])("answers 400 to malformed JSON on %s", async (_name, send) => {
		expect((await send()).status).toBe(400);
	});

	it("says what is wrong with a flag and where", async () => {
		const res = await call(Flags.POST, req("POST", "/api/flags", { ...FLAG, fallthrough: { rollout: { weights: [{ variation: "on", weight: 50000 }, { variation: "off", weight: 40000 }] } } }));
		expect(res.status).toBe(400);
		expect(res.body.detail).toEqual({ code: "weights_sum", path: "fallthrough.rollout.weights" });
		const badKey = await call(Flags.POST, req("POST", "/api/flags", { ...FLAG, key: "Bad Key" }));
		expect(badKey.body.detail).toEqual({ code: "key_invalid", path: "key" });
		const extra = await call(Flags.POST, req("POST", "/api/flags", { ...FLAG, salt: "mine" }));
		expect(extra.body.detail).toEqual({ code: "unknown_field", path: "salt" });
		expect(db.flags).toHaveLength(0);
	});

	it("refuses a duplicate key and a key change", async () => {
		const id = await create();
		const dup = await call(Flags.POST, req("POST", "/api/flags", FLAG));
		expect(dup.status).toBe(409);
		const rename = await call(Flag.PATCH, req("PATCH", `/api/flags/${id}`, { key: "renamed" }), { id });
		expect(rename.status).toBe(400);
		expect(rename.body.detail.code).toBe("key_immutable");
	});
});

describe("changes", () => {
	it("creates a flag off, with a salt, a first version and an audit record", async () => {
		const id = await create();
		expect(db.flags[0]).toMatchObject({ id, key: "new-checkout", on: false, archived: false, version: 1, databaseConfigId: "cfg_a", projectId: "proj_a", organisationId: "org_a" });
		expect(db.flags[0].salt).toMatch(/^[A-Za-z0-9_-]{16}$/);
		expect(db.versions).toEqual([expect.objectContaining({ flagId: id, version: 1, change: "created", changedByUserId: "author" })]);
		expect(actions()).toContain("feature-flag.create");
	});

	it("updates, toggles, archives and restores, each a version with only field names audited", async () => {
		const id = await create();
		const upd = await call(Flag.PATCH, req("PATCH", `/api/flags/${id}`, { name: "Checkout v2", changeComment: "Rename" }), { id });
		expect(upd.status).toBe(200);
		expect(upd.body.data).toMatchObject({ name: "Checkout v2", version: 2 });
		const on = await call(Toggle.POST, req("POST", `/api/flags/${id}/toggle`, { on: true }), { id });
		expect(on.body.data).toMatchObject({ on: true, version: 3 });
		const archived = await call(Archive.POST, req("POST", `/api/flags/${id}/archive`, { archived: true }), { id });
		expect(archived.body.data).toMatchObject({ archived: true, on: false, version: 4 });
		// An archived flag is read-only until restored.
		expect((await call(Toggle.POST, req("POST", `/api/flags/${id}/toggle`, { on: true }), { id })).status).toBe(409);
		const restored = await call(Archive.POST, req("POST", `/api/flags/${id}/archive`, { archived: false }), { id });
		expect(restored.body.data).toMatchObject({ archived: false, on: false, version: 5 });
		expect(db.versions.map((v: Row) => v.change)).toEqual(["created", "updated", "enabled", "archived", "restored"]);
		expect(db.versions[1].comment).toBe("Rename");
		expect(actions()).toEqual(expect.arrayContaining(["feature-flag.update", "feature-flag.enable", "feature-flag.restore"]));
		const metadata = mocked(writeAuditEvent).mock.calls.map(([r]) => JSON.stringify(r.metadata ?? {})).join(" ");
		expect(metadata).not.toContain("Checkout v2");
		const detail = await call(Flag.GET, req("GET", `/api/flags/${id}`), { id });
		expect(detail.body.data.versions.map((v: Row) => v.version)).toEqual([5, 4, 3, 2, 1]);
	});

	it("reverts what a flag serves to an earlier version, keeping whether it is on", async () => {
		const id = await create();
		await call(Toggle.POST, req("POST", `/api/flags/${id}/toggle`, { on: true }), { id });
		await call(Flag.PATCH, req("PATCH", `/api/flags/${id}`, { rules: [], fallthrough: { variation: "off" } }), { id });
		const res = await call(Revert.POST, req("POST", `/api/flags/${id}/revert`, { version: 1 }), { id });
		expect(res.status).toBe(200);
		expect(res.body.data).toMatchObject({ on: true, rules: FLAG.rules, fallthrough: FLAG.fallthrough, version: 4 });
		expect(db.versions.at(-1)).toMatchObject({ change: "reverted", version: 4 });
		expect((await call(Revert.POST, req("POST", `/api/flags/${id}/revert`, { version: 99 }), { id })).status).toBe(404);
	});
});

describe("change control", () => {
	const requireApproval = (extra: Row = {}) =>
		db.control.set("org_a", { requireApproval: true, commentMode: "off", freezeEnabled: false, freezeExceptionUserIds: [], freezeReason: "", updatedAt: new Date(), ...extra });
	const approve = async (id: string, who = "approver") => {
		as(who, APPROVER);
		const res = await call(APPROVE, req("POST", `/api/compliance/change-control/changes/${id}/approve`, {}), { id });
		as("author", MANAGER);
		return res;
	};

	it("holds a toggle for a second person, then applies exactly it", async () => {
		const id = await create();
		requireApproval();
		const res = await call(Toggle.POST, req("POST", `/api/flags/${id}/toggle`, { on: true, changeComment: "Launch" }), { id });
		expect(res.status).toBe(202);
		expect(res.body.pendingChange).toMatchObject({ targetType: "feature_flag", targetId: id, status: "pending", comment: "Launch", diff: [{ path: "on", before: "false", after: "true" }] });
		expect(db.flags[0]).toMatchObject({ on: false, version: 1 });
		expect((await approve(res.body.pendingChange.id, "author")).status).toBe(403);
		expect((await approve(res.body.pendingChange.id)).status).toBe(200);
		expect(db.flags[0]).toMatchObject({ on: true, version: 2, updatedByUserId: "author" });
		expect(db.versions.at(-1)).toMatchObject({ version: 2, change: "enabled", comment: "Launch", approvedByUserId: "approver" });
		expect(actions()).toEqual(expect.arrayContaining(["policy-change.submit", "feature-flag.enable", "policy-change.apply"]));
	});

	it("creates a flag only on approval, with the salt it was submitted with", async () => {
		requireApproval();
		const res = await call(Flags.POST, req("POST", "/api/flags", FLAG));
		expect(res.status).toBe(202);
		expect(db.flags).toHaveLength(0);
		const salt = JSON.parse(db.pending[0].payload).salt;
		expect((await approve(res.body.pendingChange.id)).status).toBe(200);
		expect(db.flags[0]).toMatchObject({ key: "new-checkout", salt, version: 1 });
		expect(db.pending[0].targetId).toBe(db.flags[0].id);
	});

	it("marks a change stale when the flag moved on before approval", async () => {
		const id = await create();
		requireApproval();
		const res = await call(Toggle.POST, req("POST", `/api/flags/${id}/toggle`, { on: true }), { id });
		db.flags[0].version = 2;
		db.flags[0].name = "Changed elsewhere";
		const approved = await approve(res.body.pendingChange.id);
		expect(approved.status).toBe(409);
		expect(db.pending[0].status).toBe("stale");
		expect(db.flags[0].on).toBe(false);
	});

	it("stops changes during a freeze", async () => {
		const id = await create();
		db.control.set("org_a", { requireApproval: false, commentMode: "off", freezeEnabled: true, freezeStartsAt: null, freezeEndsAt: null, freezeExceptionUserIds: [], freezeReason: "Release week", updatedAt: new Date() });
		const res = await call(Toggle.POST, req("POST", `/api/flags/${id}/toggle`, { on: true }), { id });
		expect(res.status).toBe(423);
		expect(db.flags[0].on).toBe(false);
	});

	it("requires a comment when the organisation asks for one", async () => {
		db.control.set("org_a", { requireApproval: false, commentMode: "required", freezeEnabled: false, freezeExceptionUserIds: [], freezeReason: "", updatedAt: new Date() });
		expect((await call(Flags.POST, req("POST", "/api/flags", FLAG))).status).toBe(400);
		expect((await call(Flags.POST, req("POST", "/api/flags", { ...FLAG, changeComment: "Checkout experiment" }))).status).toBe(201);
	});

	it("shows flag changes only to those who may read flags", async () => {
		const id = await create();
		requireApproval();
		await call(Toggle.POST, req("POST", `/api/flags/${id}/toggle`, { on: true }), { id });
		as("approver", [...APPROVER, "policies.read"]);
		expect((await call(LIST_CHANGES, req("GET", "/api/compliance/change-control/changes"))).body.changes).toHaveLength(1);
		as("policy-only", ["policies.approve", "policies.read"]);
		expect((await call(LIST_CHANGES, req("GET", "/api/compliance/change-control/changes"))).body.changes).toHaveLength(0);
	});
});

describe("SDK rules feed", () => {
	const key = (databaseConfigId = "cfg_a") => mocked(resolveRequestAuth).mockResolvedValue([null, { databaseConfigId, userId: "author", via: "apiKey" }]);

	it("needs the environment's API key; a session is refused", async () => {
		mocked(resolveRequestAuth).mockResolvedValue(["Unauthorized", null]);
		expect((await call(Rules.GET, req("GET", "/api/flags/rules"))).status).toBe(401);
		mocked(resolveRequestAuth).mockResolvedValue([null, { databaseConfigId: undefined, userId: "author", via: "session" }]);
		expect((await call(Rules.GET, req("GET", "/api/flags/rules"))).status).toBe(401);
	});

	it("serves the key's environment's live flags, evaluable by the engine, without names or authors", async () => {
		const id = await create();
		await create({ ...FLAG, key: "old-flag" });
		await call(Archive.POST, req("POST", `/api/flags/${db.flags[1].id}/archive`, { archived: true }), { id: db.flags[1].id });
		await call(Toggle.POST, req("POST", `/api/flags/${id}/toggle`, { on: true }), { id });
		key();
		const res = await call(Rules.GET, req("GET", "/api/flags/rules", undefined, undefined, { Authorization: "Bearer k" }));
		expect(res.status).toBe(200);
		expect(res.body.flags.map((f: Row) => f.key)).toEqual(["new-checkout"]);
		const flag = res.body.flags[0];
		expect(Object.keys(flag).sort()).toEqual(["appName", "archived", "fallthrough", "key", "offVariation", "on", "rules", "salt", "type", "variations", "version"].sort());
		expect(evaluate(flag, { key: "u1", plan: "pro" })).toMatchObject({ variation: "on", reason: { kind: "RULE_MATCH" } });
		expect(res.headers.get("etag")).toBe(`"${res.body.version}"`);
		// Another environment's key sees none of it.
		key("cfg_b");
		expect((await call(Rules.GET, req("GET", "/api/flags/rules"))).body.flags).toEqual([]);
	});

	it("answers 304 while nothing changed, and a new version after a change", async () => {
		const id = await create();
		key();
		const first = await call(Rules.GET, req("GET", "/api/flags/rules"));
		const etag = first.headers.get("etag")!;
		const again = await call(Rules.GET, req("GET", "/api/flags/rules", undefined, undefined, { "If-None-Match": etag }));
		expect(again.status).toBe(304);
		expect(again.body).toBeNull();
		await call(Toggle.POST, req("POST", `/api/flags/${id}/toggle`, { on: true }), { id });
		const changed = await call(Rules.GET, req("GET", "/api/flags/rules", undefined, undefined, { "If-None-Match": etag }));
		expect(changed.status).toBe(200);
		expect(changed.headers.get("etag")).not.toBe(etag);
	});
});
