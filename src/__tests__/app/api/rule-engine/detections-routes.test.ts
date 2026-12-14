/**
 * @jest-environment node
 *
 * SHIELD: the detection-rule API — who may read, change and preview what;
 * that every read and write is held to the caller's organisation and current
 * config; that a rule cannot read a signal its author may not; that
 * malformed bodies and ids are refused; that each change is versioned and
 * audited; and that the scan answers only the cron.
 */

type Row = Record<string, any>;

function fakeDb() {
	const configs: Row[] = [
		{ id: "cfg_a", projectId: "proj_a", project: { organisationId: "org_a" } },
		{ id: "cfg_b", projectId: "proj_b", project: { organisationId: "org_b" } },
	];
	const rules: Row[] = [];
	const versions: Row[] = [];
	let n = 0;
	const match = (row: Row, where: Row = {}) =>
		Object.entries(where).every(([k, v]) => {
			if (v && typeof v === "object" && !(v instanceof Date)) {
				if ("not" in v) return row[k] !== v.not;
				if ("in" in v) return (v.in as unknown[]).includes(row[k]);
			}
			return row[k] === v;
		});
	return {
		rules,
		versions,
		databaseConfig: { findUnique: jest.fn(async ({ where }: Row) => configs.find((c) => c.id === where.id) || null) },
		user: { findMany: jest.fn(async () => [{ id: "user_admin", email: "admin@example.com" }]) },
		// SHIELD: change control — no settings: changes apply at once, as before.
		policyChangeControl: { findUnique: jest.fn(async () => null) },
		detectionRule: {
			findMany: jest.fn(async ({ where }: Row) => rules.filter((r) => match(r, where))),
			findFirst: jest.fn(async ({ where }: Row) => rules.find((r) => match(r, where)) || null),
			count: jest.fn(async ({ where }: Row) => rules.filter((r) => match(r, where)).length),
			create: jest.fn(async ({ data }: Row) => {
				const row = {
					id: `rule${++n}`,
					lastRunAt: null,
					lastMatchAt: null,
					lastMatchCount: 0,
					lastError: null,
					lastErrorAt: null,
					createdAt: new Date(),
					updatedAt: new Date(),
					...data,
				};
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
				versions.push({ ...data, createdAt: new Date() });
				return data;
			}),
			findMany: jest.fn(async ({ where }: Row) => versions.filter((v) => v.ruleId === where.ruleId).sort((a, b) => b.version - a.version)),
			// SHIELD: agent containment — a revert reads the version it restores.
			findFirst: jest.fn(async ({ where }: Row) => versions.find((v) => v.ruleId === where.ruleId && v.version === where.version) || null),
		},
	};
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
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_admin", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/platform/common", () => ({
	dataCollector: jest.fn(async () => ({ data: [], err: null })),
	connectorDataCollector: jest.fn(async () => ({ data: [], err: null })),
	intelligenceDataCollector: jest.fn(async () => ({ data: [], err: null })),
}));
jest.mock("@/lib/platform/detections/run", () => ({
	...jest.requireActual("@/lib/platform/detections/run"),
	runDetectionScan: jest.fn(async () => ({ due: 0, evaluated: 0, matched: 0, alerts: 0, suppressed: 0, failed: 0, skipped: 0, results: [] })),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Rules from "@/app/api/rule-engine/detections/route";
import * as Rule from "@/app/api/rule-engine/detections/[id]/route";
import * as Preview from "@/app/api/rule-engine/detections/preview/route";
import * as Templates from "@/app/api/rule-engine/detections/templates/route";
import * as Cron from "@/app/api/rule-engine/detections/cron/route";
import * as Revert from "@/app/api/rule-engine/detections/[id]/revert/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { writeAuditEvent } from "@/lib/audit/record";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { runDetectionScan } from "@/lib/platform/detections/run";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;

function as(permissions: string[], organisationId: string | null = "org_a") {
	mocked(currentPrincipal).mockResolvedValue({
		kind: "user",
		userId: "user_admin",
		organisationId: organisationId ?? undefined,
		roleKey: "custom",
		permissions: new Set(permissions),
	});
}

function req(method: string, path: string, body?: unknown, raw?: string, headers: Record<string, string> = {}) {
	const text = raw ?? (body === undefined ? "" : JSON.stringify(body));
	const request = {
		method,
		url: `https://app.shield360.ai${path}`,
		headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
		json: async () => JSON.parse(text),
		clone: () => request,
	};
	return request as unknown as Request;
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
const MANAGER = ["rule_engine.configure", "collector.read", "compliance.dataprotection.view"];

let db: ReturnType<typeof fakeDb>;

beforeEach(() => {
	jest.clearAllMocks();
	db = mockHolder.db = fakeDb();
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	as(["*"]);
});

const create = async (body: unknown = RULE) => call(Rules.POST, req("POST", "/api/rule-engine/detections", body));

describe("permissions", () => {
	it("refuses callers who are not signed in or have no organization", async () => {
		mocked(currentPrincipal).mockResolvedValue(null);
		expect((await call(Rules.GET, req("GET", "/api/rule-engine/detections"))).status).toBe(401);
		as(["collector.read"], null);
		expect((await call(Rules.GET, req("GET", "/api/rule-engine/detections"))).status).toBe(403);
	});

	it("needs collector.read to read and rule_engine.configure to change", async () => {
		as(["metrics.read"]);
		expect((await call(Rules.GET, req("GET", "/api/rule-engine/detections"))).status).toBe(403);
		expect((await call(Templates.GET, req("GET", "/api/rule-engine/detections/templates"))).status).toBe(403);
		expect((await call(Preview.POST, req("POST", "/api/rule-engine/detections/preview", { definition: DEFINITION }))).status).toBe(403);
		as(["collector.read", "compliance.dataprotection.view"]);
		const list = await call(Rules.GET, req("GET", "/api/rule-engine/detections"));
		expect(list.status).toBe(200);
		expect(list.body.data.canManage).toBe(false);
		for (const [handler, request, params] of [
			[Rules.POST, req("POST", "/api/rule-engine/detections", RULE), undefined],
			[Rule.PATCH, req("PATCH", "/api/rule-engine/detections/rule1", { enabled: true }), { id: "rule1" }],
			[Rule.DELETE, req("DELETE", "/api/rule-engine/detections/rule1"), { id: "rule1" }],
			[Templates.POST, req("POST", "/api/rule-engine/detections/templates", { key: "injection-burst" }), undefined],
		] as const) {
			expect((await call(handler, request, params as Record<string, string> | undefined)).status).toBe(403);
		}
		expect(db.detectionRule.create).not.toHaveBeenCalled();
	});

	it("refuses a rule over a signal the caller may not read, when saving and previewing", async () => {
		as(MANAGER);
		const audit = { ...RULE, definition: { ...DEFINITION, signal: "audit_events", filters: [], groupBy: "person" } };
		const res = await create(audit);
		expect(res.status).toBe(403);
		expect((await call(Preview.POST, req("POST", "/api/rule-engine/detections/preview", { definition: audit.definition }))).status).toBe(403);
		as([...MANAGER, "compliance.audit.view"]);
		expect((await create(audit)).status).toBe(201);
	});

	// SHIELD: detections from logs — a log template needs the logs permission, on enabling as on saving.
	it("refuses a log template to a role that cannot read logs", async () => {
		as(MANAGER);
		expect((await call(Templates.POST, req("POST", "/api/rule-engine/detections/templates", { key: "logs-auth-failure-burst-ip" }))).status).toBe(403);
		expect(db.rules).toHaveLength(0);
		as([...MANAGER, "logs.read"]);
		expect((await call(Templates.POST, req("POST", "/api/rule-engine/detections/templates", { key: "logs-auth-failure-burst-ip" }))).status).toBe(200);
	});

	it("marks which signals the caller may build on", async () => {
		as(["collector.read"]);
		const { body } = await call(Rules.GET, req("GET", "/api/rule-engine/detections"));
		const allowed = Object.fromEntries(body.data.signals.map((s: any) => [s.key, s.allowed]));
		expect(allowed).toMatchObject({ collector_heartbeats: true, audit_events: false, guard_decisions: false });
		expect(JSON.stringify(body.data.signals)).not.toContain("database_config_id");
	});
});

describe("tenancy", () => {
	it("refuses a config that belongs to another organization", async () => {
		mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_b"]);
		expect((await call(Rules.GET, req("GET", "/api/rule-engine/detections"))).status).toBe(403);
		expect((await create()).status).toBe(403);
		mocked(resolveCollectorTenant).mockResolvedValue(["No database configuration is selected.", null]);
		expect((await call(Rules.GET, req("GET", "/api/rule-engine/detections"))).status).toBe(403);
	});

	it("never reads, changes or deletes another config's rule", async () => {
		db.rules.push({ id: "other", databaseConfigId: "cfg_b", name: "x", description: "", kind: "threshold", severity: "warning", enabled: true, definition: DEFINITION, actions: {}, scheduleMinutes: 15, cooldownMinutes: 60, templateKey: null, version: 1, createdAt: new Date(), updatedAt: new Date() });
		expect((await call(Rule.GET, req("GET", "/api/rule-engine/detections/other"), { id: "other" })).status).toBe(404);
		expect((await call(Rule.PATCH, req("PATCH", "/api/rule-engine/detections/other", { enabled: false }), { id: "other" })).status).toBe(404);
		expect((await call(Rule.DELETE, req("DELETE", "/api/rule-engine/detections/other"), { id: "other" })).status).toBe(404);
		expect((await call(Preview.POST, req("POST", "/api/rule-engine/detections/preview", { ruleId: "other" }))).status).toBe(404);
		expect(db.rules[0]).toMatchObject({ enabled: true, version: 1 });
		const list = await call(Rules.GET, req("GET", "/api/rule-engine/detections"));
		expect(list.body.data.rules).toEqual([]);
	});

	it("takes the config from the session, never the body", async () => {
		const res = await create({ ...RULE, databaseConfigId: "cfg_b" });
		expect(res.status).toBe(400);
		expect(db.rules).toHaveLength(0);
	});
});

describe("input", () => {
	it("answers malformed JSON with 400", async () => {
		const bad = "{not json";
		expect((await call(Rules.POST, req("POST", "/api/rule-engine/detections", undefined, bad))).status).toBe(400);
		expect((await call(Rule.PATCH, req("PATCH", "/api/rule-engine/detections/rule1", undefined, bad), { id: "rule1" })).status).toBe(400);
		expect((await call(Preview.POST, req("POST", "/api/rule-engine/detections/preview", undefined, bad))).status).toBe(400);
		expect((await call(Templates.POST, req("POST", "/api/rule-engine/detections/templates", undefined, bad))).status).toBe(400);
	});

	it("refuses invalid ids without a lookup", async () => {
		for (const id of ["../x", "a b", "x".repeat(65), ""]) {
			expect((await call(Rule.GET, req("GET", `/api/rule-engine/detections/${id}`), { id })).status).toBe(404);
		}
		expect((await call(Preview.POST, req("POST", "/api/rule-engine/detections/preview", { ruleId: "../x" }))).status).toBe(404);
		expect(db.detectionRule.findFirst).not.toHaveBeenCalled();
	});

	it("says what is wrong with a definition", async () => {
		const res = await create({ ...RULE, definition: { ...DEFINITION, groupBy: "domain" } });
		expect(res.status).toBe(400);
		expect(res.body.detail).toEqual({ code: "bad_dimension", path: "groupBy" });
		expect((await call(Preview.POST, req("POST", "/api/rule-engine/detections/preview", { definition: DEFINITION, range: "1y" }))).status).toBe(400);
	});
});

describe("rules", () => {
	it("creates, versions and audits a rule", async () => {
		const res = await create();
		expect(res.status).toBe(201);
		expect(res.body.data).toMatchObject({ name: "Blocks spike", kind: "threshold", enabled: false, version: 1, nextRunAt: null });
		expect(db.rules[0]).toMatchObject({ organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", createdByUserId: "user_admin" });
		expect(db.versions).toEqual([expect.objectContaining({ ruleId: "rule1", version: 1, change: "created" })]);
		expect(mocked(writeAuditEvent)).toHaveBeenCalledWith(expect.objectContaining({ action: "detection-rule.create", targetType: "detection_rule", targetId: "rule1" }), expect.anything());
	});

	it("switches a rule on as a version of its own, due at once", async () => {
		await create();
		const res = await call(Rule.PATCH, req("PATCH", "/api/rule-engine/detections/rule1", { enabled: true }), { id: "rule1" });
		expect(res.status).toBe(200);
		expect(res.body.data).toMatchObject({ enabled: true, version: 2 });
		expect(db.rules[0].nextRunAt).toBeInstanceOf(Date);
		expect(db.versions.map((v) => v.change)).toEqual(["created", "enabled"]);
		expect(mocked(writeAuditEvent)).toHaveBeenLastCalledWith(expect.objectContaining({ action: "detection-rule.enable", metadata: expect.objectContaining({ changes: "enabled", version: 2 }) }), expect.anything());
		const detail = await call(Rule.GET, req("GET", "/api/rule-engine/detections/rule1"), { id: "rule1" });
		expect(detail.body.data.versions[0]).toMatchObject({ version: 2, change: "enabled", changedBy: "admin@example.com" });
	});

	it("refuses a save that lost a race", async () => {
		await create();
		db.detectionRule.updateMany.mockResolvedValueOnce({ count: 0 });
		expect((await call(Rule.PATCH, req("PATCH", "/api/rule-engine/detections/rule1", { name: "Renamed" }), { id: "rule1" })).status).toBe(409);
	});

	it("deletes and audits", async () => {
		await create();
		expect((await call(Rule.DELETE, req("DELETE", "/api/rule-engine/detections/rule1"), { id: "rule1" })).status).toBe(200);
		expect(db.rules).toHaveLength(0);
		expect(mocked(writeAuditEvent)).toHaveBeenLastCalledWith(expect.objectContaining({ action: "detection-rule.delete" }), expect.anything());
	});
});

describe("templates", () => {
	it("lists every template off, and enables one with one click, once", async () => {
		const list = await call(Templates.GET, req("GET", "/api/rule-engine/detections/templates"));
		expect(list.body.data.templates).toHaveLength(49);
		expect(list.body.data.templates.every((t: any) => !t.enabled && !t.ruleId)).toBe(true);
		const first = await call(Templates.POST, req("POST", "/api/rule-engine/detections/templates", { key: "injection-burst" }));
		expect(first.status).toBe(200);
		expect(first.body.data).toMatchObject({ enabled: true, templateKey: "injection-burst", kind: "threshold", name: "Prompt-injection burst" });
		await call(Rule.PATCH, req("PATCH", `/api/rule-engine/detections/${first.body.data.id}`, { enabled: false }), { id: first.body.data.id });
		await call(Templates.POST, req("POST", "/api/rule-engine/detections/templates", { key: "injection-burst" }));
		expect(db.rules).toHaveLength(1);
		expect(db.rules[0].enabled).toBe(true);
		expect((await call(Templates.POST, req("POST", "/api/rule-engine/detections/templates", { key: "../etc" }))).status).toBe(404);
	});

	// SHIELD: enforcement coverage — hook removal now raises collector.tamper, so the tamper template can be enabled.
	it("enables the tamper template now that collector.tamper is emitted", async () => {
		const list = await call(Templates.GET, req("GET", "/api/rule-engine/detections/templates"));
		expect(list.body.data.templates.find((t: any) => t.key === "tamper-then-bypass-machine")).toMatchObject({ available: true, enabled: false });
		expect(list.body.data.templates.filter((t: any) => t.available)).toHaveLength(49);
		const res = await call(Templates.POST, req("POST", "/api/rule-engine/detections/templates", { key: "tamper-then-bypass-machine" }));
		expect(res.status).toBe(200);
		expect(db.rules).toHaveLength(1);
	});
});

describe("preview", () => {
	it("evaluates for the caller's config and changes nothing", async () => {
		const res = await call(Preview.POST, req("POST", "/api/rule-engine/detections/preview", { definition: DEFINITION, range: "7d" }));
		expect(res.status).toBe(200);
		expect(res.body.data).toMatchObject({ range: "7d", matches: [], truncated: false });
		const [{ query }, , tenant] = mocked(intelligenceDataCollector).mock.calls[0];
		expect(tenant).toBe("cfg_a");
		expect(query).toContain("database_config_id = 'cfg_a'");
		expect(db.detectionRule.create).not.toHaveBeenCalled();
		expect(db.detectionRule.updateMany).not.toHaveBeenCalled();
	});

	it("refuses a range too long for the window", async () => {
		const res = await call(Preview.POST, req("POST", "/api/rule-engine/detections/preview", { definition: { ...DEFINITION, windowMinutes: 5 }, range: "30d" }));
		expect(res.status).toBe(400);
		expect(res.body.detail.code).toBe("range_too_long");
	});
});

describe("cron", () => {
	it("answers only the cron", async () => {
		expect((await call(Cron.POST, req("POST", "/api/rule-engine/detections/cron"))).status).toBe(401);
		expect((await call(Cron.POST, req("POST", "/api/rule-engine/detections/cron", undefined, undefined, { "x-cron-job": "wrong" }))).status).toBe(401);
		expect(runDetectionScan).not.toHaveBeenCalled();
		const ok = await call(Cron.POST, req("POST", "/api/rule-engine/detections/cron", undefined, undefined, { "x-cron-job": "true" }));
		expect(ok.status).toBe(200);
		expect(runDetectionScan).toHaveBeenCalledTimes(1);
	});
});

// SHIELD: agent containment — a rule that pulls kill switches needs the kill switch's permission.
describe("containment", () => {
	const GATEWAY = { kind: "threshold", signal: "gateway_tool_calls", filters: [], aggregate: { fn: "count" }, groupBy: "agent", comparator: "gte", value: 10, windowMinutes: 15 };
	const CONTAINING = { name: "Rogue agent", severity: "critical", enabled: true, definition: GATEWAY, actions: { alert: true, contain: true } };
	const EDITOR = ["rule_engine.configure", "collector.read", "agent_access.read"];
	const KILLER = [...EDITOR, "agent_authorization.manage"];
	const make = async () => {
		as(KILLER);
		const res = await create(CONTAINING);
		expect(res.status).toBe(201);
		return res.body.data.id as string;
	};
	const patch = (id: string, body: unknown) => call(Rule.PATCH, req("PATCH", `/api/rule-engine/detections/${id}`, body), { id });

	it("says whether the caller may turn it on", async () => {
		as(EDITOR);
		expect((await call(Rules.GET, req("GET", "/api/rule-engine/detections"))).body.data.canContain).toBe(false);
		as(KILLER);
		const list = await call(Rules.GET, req("GET", "/api/rule-engine/detections"));
		expect(list.body.data.canContain).toBe(true);
		expect(list.body.data.signals.find((s: any) => s.key === "gateway_tool_calls")).toMatchObject({ agentIdentity: true, allowed: true });
	});

	it("refuses to make a containing rule without the kill switch's permission", async () => {
		as(EDITOR);
		const res = await create(CONTAINING);
		expect(res.status).toBe(403);
		expect(res.body.detail).toEqual({ code: "contain_forbidden", path: "actions.contain" });
		expect(db.detectionRule.create).not.toHaveBeenCalled();
		// The same rule without containment is theirs to make.
		expect((await create({ ...CONTAINING, actions: { alert: true } })).status).toBe(201);
	});

	it("refuses an auditor, whatever their grants say", async () => {
		mocked(currentPrincipal).mockResolvedValue({ kind: "user", userId: "user_admin", organisationId: "org_a", roleKey: "auditor", auditor: true, permissions: new Set(KILLER) });
		expect((await create(CONTAINING)).status).toBe(403);
	});

	it("makes one with it, storing the action", async () => {
		const id = await make();
		expect(db.rules[0]).toMatchObject({ id, actions: expect.objectContaining({ contain: true }), createdByUserId: "user_admin", updatedByUserId: "user_admin" });
	});

	it("refuses containment on a rule that names no gateway agent", async () => {
		as(KILLER);
		const res = await create({ ...CONTAINING, definition: { ...GATEWAY, groupBy: "tool" } });
		expect(res.status).toBe(400);
		expect(res.body.detail).toEqual({ code: "contain_unsupported", path: "actions.contain" });
	});

	it("refuses turning it on, or changing what a containing rule matches, without the permission", async () => {
		as(KILLER);
		const plain = (await create({ ...CONTAINING, actions: { alert: true } })).body.data.id as string;
		const id = await make();
		as(EDITOR);
		expect((await patch(plain, { actions: { alert: true, contain: true } })).status).toBe(403);
		expect((await patch(id, { definition: { ...GATEWAY, value: 1 } })).status).toBe(403);
		expect((await patch(id, { cooldownMinutes: 0 })).status).toBe(403);
		expect(db.rules.find((r) => r.id === id)).toMatchObject({ version: 1 });
	});

	it("lets anyone who may change rules switch it off, turn containment off, or rename it", async () => {
		const id = await make();
		as(EDITOR);
		expect((await patch(id, { name: "Rogue agent (gateway)" })).status).toBe(200);
		expect((await patch(id, { enabled: false })).status).toBe(200);
		// Switched off, it cannot act; switching it back on needs the permission again.
		expect((await patch(id, { enabled: true })).status).toBe(403);
		expect((await patch(id, { enabled: true, actions: { alert: true } })).status).toBe(200);
		expect(db.rules.find((r) => r.id === id)?.actions).not.toHaveProperty("contain");
	});

	it("needs the permission to restore a version that contains", async () => {
		const id = await make();
		as(KILLER);
		expect((await patch(id, { actions: { alert: true } })).status).toBe(200);
		as(EDITOR);
		const res = await call(Revert.POST, req("POST", `/api/rule-engine/detections/${id}/revert`, { version: 1 }), { id });
		expect(res.status).toBe(403);
		as(KILLER);
		expect((await call(Revert.POST, req("POST", `/api/rule-engine/detections/${id}/revert`, { version: 1 }), { id })).status).toBe(200);
	});
});

