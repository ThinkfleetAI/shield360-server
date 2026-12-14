/**
 * @jest-environment node
 *
 * SHIELD: change control for detection rules — with approval required a
 * create, change, delete, template or revert becomes a pending change and
 * the rule is untouched until someone else approves it; approval applies the
 * submitted rule only while the rule is still the version it was made
 * against; a freeze answers 423; revert restores an earlier version.
 */

type Row = Record<string, any>;

function fakeDb() {
	const configs: Row[] = [
		{ id: "cfg_a", projectId: "proj_a", project: { organisationId: "org_a" } },
		{ id: "cfg_b", projectId: "proj_b", project: { organisationId: "org_b" } },
	];
	const rules: Row[] = [];
	const versions: Row[] = [];
	const pending: Row[] = [];
	const control = new Map<string, Row>();
	let n = 0;
	const match = (row: Row, where: Row = {}) =>
		Object.entries(where).every(([k, v]) => {
			if (v && typeof v === "object" && !(v instanceof Date)) {
				if ("not" in v) return row[k] !== v.not;
				if ("in" in v) return (v.in as unknown[]).includes(row[k]);
			}
			return row[k] === v;
		});
	const db: Row = {
		rules,
		versions,
		pending,
		control,
		databaseConfig: { findUnique: jest.fn(async ({ where }: Row) => configs.find((c) => c.id === where.id) || null) },
		user: { findMany: jest.fn(async () => [{ id: "author", email: "author@example.com" }, { id: "approver", email: "approver@example.com" }]) },
		policyChangeControl: { findUnique: jest.fn(async ({ where }: Row) => control.get(where.organisationId) || null) },
		detectionRule: {
			findMany: jest.fn(async ({ where }: Row) => rules.filter((r) => match(r, where))),
			findFirst: jest.fn(async ({ where }: Row) => rules.find((r) => match(r, where)) || null),
			count: jest.fn(async ({ where }: Row) => rules.filter((r) => match(r, where)).length),
			create: jest.fn(async ({ data }: Row) => {
				const row = { id: `rule${++n}`, lastRunAt: null, lastMatchAt: null, lastMatchCount: 0, lastError: null, lastErrorAt: null, createdAt: new Date(), updatedAt: new Date(), ...data };
				rules.push(row);
				return row;
			}),
			updateMany: jest.fn(async ({ where, data }: Row) => {
				const hit = rules.filter((r) => match(r, where));
				for (const r of hit) Object.assign(r, data, { updatedAt: new Date() });
				return { count: hit.length };
			}),
			deleteMany: jest.fn(async ({ where }: Row) => {
				const doomed = rules.filter((r) => match(r, where));
				for (const d of doomed) rules.splice(rules.indexOf(d), 1);
				return { count: doomed.length };
			}),
		},
		detectionRuleVersion: {
			create: jest.fn(async ({ data }: Row) => {
				versions.push({ comment: "", approvedByUserId: null, ...data, createdAt: new Date() });
				return data;
			}),
			findMany: jest.fn(async ({ where }: Row) => versions.filter((v) => v.ruleId === where.ruleId).sort((a, b) => b.version - a.version)),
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
	// Interactive transactions: everything or nothing.
	db.$transaction = jest.fn(async (work: (tx: Row) => Promise<unknown>) => {
		const snapshot = { rules: rules.map((r) => ({ ...r })), versions: [...versions], pending: pending.map((p) => ({ ...p })) };
		try {
			return await work(db);
		} catch (err) {
			rules.splice(0, rules.length, ...snapshot.rules);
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

import * as Rules from "@/app/api/rule-engine/detections/route";
import * as Rule from "@/app/api/rule-engine/detections/[id]/route";
import * as Revert from "@/app/api/rule-engine/detections/[id]/revert/route";
import * as Templates from "@/app/api/rule-engine/detections/templates/route";
import { POST as APPROVE } from "@/app/api/compliance/change-control/changes/[id]/approve/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { writeAuditEvent } from "@/lib/audit/record";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const MANAGER = ["rule_engine.configure", "collector.read", "compliance.dataprotection.view", "policies.read"];
const APPROVER = [...MANAGER, "policies.approve"];

function as(userId: string, permissions: string[], organisationId = "org_a") {
	mocked(currentPrincipal).mockResolvedValue({ kind: "user", userId, organisationId, roleKey: "custom", permissions: new Set(permissions) });
}

function req(method: string, path: string, body?: unknown) {
	return new Request(`https://app.shield360.ai${path}`, {
		method,
		headers: body === undefined ? {} : { "content-type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
}

async function call(handler: any, request: Request, params?: Record<string, string>) {
	const response = await handler(request, { params: params || {} });
	return { status: response.status as number, body: (await response.json()) as any };
}

const DEFINITION = {
	kind: "threshold",
	signal: "guard_decisions",
	filters: [{ field: "outcome", operator: "equals", value: "blocked" }],
	aggregate: { fn: "count" },
	groupBy: "person",
	comparator: "gt",
	value: 20,
	windowMinutes: 60,
};
const RULE = { name: "Blocks spike", severity: "warning", definition: DEFINITION };

let db: any;

beforeEach(() => {
	jest.clearAllMocks();
	db = mockHolder.db = fakeDb();
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	as("author", MANAGER);
});

const create = async () => {
	const res = await call(Rules.POST, req("POST", "/api/rule-engine/detections", RULE));
	expect(res.status).toBe(201);
	return res.body.data.id as string;
};
const requireApproval = () => db.control.set("org_a", { requireApproval: true, commentMode: "off", freezeEnabled: false, freezeExceptionUserIds: [], freezeReason: "", updatedAt: new Date() });
const approve = async (id: string, who = "approver") => {
	as(who, APPROVER);
	const res = await call(APPROVE, req("POST", `/api/compliance/change-control/changes/${id}/approve`, {}), { id });
	as("author", MANAGER);
	return res;
};

describe("approval required", () => {
	it("holds a change as pending, then applies exactly it when someone else approves", async () => {
		const id = await create();
		requireApproval();
		const res = await call(Rule.PATCH, req("PATCH", `/api/rule-engine/detections/${id}`, { severity: "critical", changeComment: "Escalate" }), { id });
		expect(res.status).toBe(202);
		expect(res.body.pendingChange).toMatchObject({ targetType: "detection_rule", targetId: id, status: "pending", comment: "Escalate", diff: [{ path: "severity", before: "warning", after: "critical" }] });
		expect(db.rules[0]).toMatchObject({ severity: "warning", version: 1 });
		expect((await approve(res.body.pendingChange.id, "author")).status).toBe(403);
		const approved = await approve(res.body.pendingChange.id);
		expect(approved.status).toBe(200);
		expect(db.rules[0]).toMatchObject({ severity: "critical", version: 2, updatedByUserId: "author" });
		expect(db.versions.at(-1)).toMatchObject({ version: 2, change: "updated", comment: "Escalate", approvedByUserId: "approver" });
		expect(mocked(writeAuditEvent).mock.calls.map(([r]) => r.action)).toEqual(expect.arrayContaining(["policy-change.submit", "detection-rule.update", "policy-change.apply"]));
	});

	it("makes a new rule only on approval, and records which rule it became", async () => {
		requireApproval();
		const res = await call(Rules.POST, req("POST", "/api/rule-engine/detections", RULE));
		expect(res.status).toBe(202);
		expect(db.rules).toHaveLength(0);
		const change = res.body.pendingChange.id;
		expect((await approve(change)).status).toBe(200);
		expect(db.rules).toHaveLength(1);
		expect(db.pending[0].targetId).toBe(db.rules[0].id);
	});

	it("deletes only on approval, and a template enables through approval too", async () => {
		const id = await create();
		requireApproval();
		const del = await call(Rule.DELETE, req("DELETE", `/api/rule-engine/detections/${id}`), { id });
		expect(del.status).toBe(202);
		expect(db.rules).toHaveLength(1);
		expect((await approve(del.body.pendingChange.id)).status).toBe(200);
		expect(db.rules).toHaveLength(0);
		const templates = await call(Templates.GET, req("GET", "/api/rule-engine/detections/templates"));
		const key = templates.body.data.templates.find((t: { available: boolean }) => t.available)?.key;
		if (key) {
			const enabled = await call(Templates.POST, req("POST", "/api/rule-engine/detections/templates", { key }));
			expect(enabled.status).toBe(202);
			expect(db.rules).toHaveLength(0);
		}
	});

	it("marks the change stale when the rule was saved again in between", async () => {
		const id = await create();
		requireApproval();
		const first = await call(Rule.PATCH, req("PATCH", `/api/rule-engine/detections/${id}`, { severity: "critical" }), { id });
		const second = await call(Rule.PATCH, req("PATCH", `/api/rule-engine/detections/${id}`, { severity: "info" }), { id });
		expect((await approve(second.body.pendingChange.id)).status).toBe(200);
		const stale = await approve(first.body.pendingChange.id);
		expect(stale.status).toBe(409);
		expect(stale.body.code).toBe("stale");
		expect(db.rules[0].severity).toBe("info");
		expect(db.pending.find((p: Row) => p.id === first.body.pendingChange.id).status).toBe("stale");
	});
});

describe("freeze", () => {
	it("answers 423 to every rule change except for its exceptions", async () => {
		const id = await create();
		db.control.set("org_a", { requireApproval: false, commentMode: "off", freezeEnabled: true, freezeReason: "Audit week", freezeExceptionUserIds: ["exempt"], updatedAt: new Date() });
		const patch = await call(Rule.PATCH, req("PATCH", `/api/rule-engine/detections/${id}`, { severity: "critical" }), { id });
		expect(patch.status).toBe(423);
		expect(patch.body.err).toContain("Audit week");
		expect((await call(Rules.POST, req("POST", "/api/rule-engine/detections", RULE))).status).toBe(423);
		expect((await call(Rule.DELETE, req("DELETE", `/api/rule-engine/detections/${id}`), { id })).status).toBe(423);
		expect((await call(Revert.POST, req("POST", `/api/rule-engine/detections/${id}/revert`, { version: 1 }), { id })).status).toBe(423);
		expect(db.rules[0].severity).toBe("warning");
		as("exempt", MANAGER);
		expect((await call(Rule.PATCH, req("PATCH", `/api/rule-engine/detections/${id}`, { severity: "critical" }), { id })).status).toBe(200);
	});
});

describe("revert", () => {
	it("restores an earlier version as a new one", async () => {
		const id = await create();
		await call(Rule.PATCH, req("PATCH", `/api/rule-engine/detections/${id}`, { severity: "critical" }), { id });
		const res = await call(Revert.POST, req("POST", `/api/rule-engine/detections/${id}/revert`, { version: 1, changeComment: "Too noisy" }), { id });
		expect(res.status).toBe(200);
		expect(db.rules[0]).toMatchObject({ severity: "warning", version: 3 });
		expect(db.versions.at(-1)).toMatchObject({ version: 3, change: "reverted", comment: "Too noisy" });
	});

	it("validates its input and stays in the caller's config", async () => {
		const id = await create();
		expect((await call(Revert.POST, req("POST", `/api/rule-engine/detections/${id}/revert`, { version: "1" }), { id })).status).toBe(400);
		expect((await call(Revert.POST, req("POST", `/api/rule-engine/detections/${id}/revert`, { version: 9 }), { id })).status).toBe(404);
		mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_b"]);
		as("author", MANAGER, "org_b");
		expect((await call(Revert.POST, req("POST", `/api/rule-engine/detections/${id}/revert`, { version: 1 }), { id })).status).toBe(404);
	});

	it("goes through approval when approval is required", async () => {
		const id = await create();
		await call(Rule.PATCH, req("PATCH", `/api/rule-engine/detections/${id}`, { severity: "critical" }), { id });
		requireApproval();
		const res = await call(Revert.POST, req("POST", `/api/rule-engine/detections/${id}/revert`, { version: 1 }), { id });
		expect(res.status).toBe(202);
		expect(res.body.pendingChange.operation).toBe("revert");
		expect(db.rules[0].severity).toBe("critical");
		expect((await approve(res.body.pendingChange.id)).status).toBe(200);
		expect(db.rules[0].severity).toBe("warning");
		expect(db.versions.at(-1)).toMatchObject({ change: "reverted", approvedByUserId: "approver" });
	});
});

describe("tenancy", () => {
	it("never approves another organization's detection change", async () => {
		const id = await create();
		requireApproval();
		const res = await call(Rule.PATCH, req("PATCH", `/api/rule-engine/detections/${id}`, { severity: "critical" }), { id });
		as("approver", APPROVER, "org_b");
		const change = res.body.pendingChange.id;
		expect((await call(APPROVE, req("POST", `/api/compliance/change-control/changes/${change}/approve`, {}), { id: change })).status).toBe(404);
		expect(db.rules[0].severity).toBe("warning");
	});
});
