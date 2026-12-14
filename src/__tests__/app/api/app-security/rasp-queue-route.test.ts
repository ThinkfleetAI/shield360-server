/**
 * @jest-environment node
 *
 * SHIELD: RASP decision queue routes. Reading needs Data protection;
 * deciding and undoing need policies.manage, checked on the server. The
 * environment is the caller's current one and must belong to their
 * organisation (another project's config is refused, another project's
 * decision is not found); malformed JSON and bad fields are 400 and write
 * nothing. A decision changes the app's RASP settings row (the signed
 * config's source) in a transaction and is audited; undo puts it back.
 */
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null), withLicensedChange: (handler: unknown) => handler }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined), withAccessLog: (_a: unknown, handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/platform/retention/store", () => ({ contentPolicyFor: jest.fn(async () => ({ settings: { storeContent: false } })) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/prisma", () => {
	const client = {
		databaseConfig: { findUnique: jest.fn() },
		raspSetting: { findUnique: jest.fn(), upsert: jest.fn() },
		raspQueueDecision: { findMany: jest.fn(), findFirst: jest.fn(), create: jest.fn(), update: jest.fn() },
		user: { findMany: jest.fn(async () => []) },
		$transaction: jest.fn(),
	};
	client.$transaction.mockImplementation(async (work: (tx: unknown) => unknown) => work(client));
	return { __esModule: true, default: client };
});

import { POST as QUEUE } from "@/app/api/app-security/rasp/queue/route";
import { POST as DECIDE } from "@/app/api/app-security/rasp/queue/decisions/route";
import { POST as UNDO } from "@/app/api/app-security/rasp/queue/decisions/[id]/undo/route";
import { recordAuditEvent } from "@/lib/audit/route";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { contentPolicyFor } from "@/lib/platform/retention/store";
import prisma from "@/lib/prisma";
import { currentPrincipal } from "@/lib/rbac/permissions";

const READ = ["compliance.dataprotection.view"];
const MANAGE = ["compliance.dataprotection.view", "policies.manage"];
const as = (permissions: string[] | null, organisationId = "org_a") =>
	(currentPrincipal as jest.Mock).mockResolvedValue(permissions ? { kind: "user", userId: "u1", organisationId, roleKey: "custom", permissions: new Set(permissions) } : null);

const json = (body: unknown) => (typeof body === "string" ? body : JSON.stringify(body));
const queue = (body: unknown = {}) => QUEUE(new Request("http://localhost/api/app-security/rasp/queue", { method: "POST", body: json(body), headers: { "Content-Type": "application/json" } }));
const decide = (body: unknown) => DECIDE(new Request("http://localhost/api/app-security/rasp/queue/decisions", { method: "POST", body: json(body), headers: { "Content-Type": "application/json" } }));
const undo = (id: string) => UNDO(new Request(`http://localhost/api/app-security/rasp/queue/decisions/${id}/undo`, { method: "POST" }), { params: Promise.resolve({ id }) });

const KEY = { app: "orders-api", attack: "sql_injection", rule: "sqli.userinput", route: "/api/orders/:id" };
const DECISION_ID = "ckqueuedecision0000000001";
const storedRow = (over: Record<string, unknown> = {}) => ({
	app: "orders-api",
	enabled: true,
	killSwitch: false,
	snippets: false,
	mode: "monitor",
	attacks: {},
	allowCommands: [],
	allowHosts: [],
	allowFileRoots: [],
	sinks: [],
	patches: [],
	updatedAt: new Date("2026-10-29T00:00:00Z"),
	...over,
});
const decisionRow = (over: Record<string, unknown> = {}) => ({
	id: DECISION_ID,
	...KEY,
	action: "block",
	change: { kind: "attack_mode", attack: "sql_injection", before: null, after: "block" },
	note: null,
	snoozeUntil: null,
	decidedByUserId: "u1",
	undoneAt: null,
	createdAt: new Date("2026-10-29T10:00:00Z"),
	...over,
});

beforeEach(() => {
	jest.clearAllMocks();
	(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "cfg_a"]);
	(prisma.databaseConfig.findUnique as jest.Mock).mockImplementation(async ({ where }: { where: { id: string } }) =>
		where.id === "cfg_a" ? { projectId: "proj_a", project: { organisationId: "org_a" } } : { projectId: "proj_b", project: { organisationId: "org_b" } }
	);
	(prisma.raspSetting.findUnique as jest.Mock).mockResolvedValue(null);
	(prisma.raspSetting.upsert as jest.Mock).mockImplementation(async ({ create }: { create: Record<string, unknown> }) => ({ ...storedRow(), ...create, updatedAt: new Date() }));
	(prisma.raspQueueDecision.findMany as jest.Mock).mockResolvedValue([]);
	(prisma.raspQueueDecision.findFirst as jest.Mock).mockResolvedValue(null);
	(prisma.raspQueueDecision.create as jest.Mock).mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: DECISION_ID, undoneAt: null, createdAt: new Date(), note: null, snoozeUntil: null, ...data }));
	(prisma.raspQueueDecision.update as jest.Mock).mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ ...decisionRow(), ...data }));
	(intelligenceDataCollector as jest.Mock).mockResolvedValue({ data: [] });
});

describe("POST /api/app-security/rasp/queue", () => {
	it("needs Data protection", async () => {
		as(null);
		expect((await queue()).status).toBe(401);
		as(["metrics.read"]);
		expect((await queue()).status).toBe(403);
		expect(intelligenceDataCollector).not.toHaveBeenCalled();
	});

	it("reads the caller's own environment, whatever the body names, and joins decisions in force", async () => {
		as(READ);
		(intelligenceDataCollector as jest.Mock).mockResolvedValue({
			data: [{ ...KEY, events: "12", first_seen: "2026-10-28 09:00:00", last_seen: "2026-10-29 11:00:00", methods: ["GET"], example_sink: "pg.query", example_input_key: "query.id", example_snippet: "should not be read" }],
		});
		(prisma.raspQueueDecision.findMany as jest.Mock).mockResolvedValue([decisionRow()]);
		const res = await queue({ tenantId: "cfg_b", databaseConfigId: "cfg_b" });
		expect(res.status).toBe(200);
		const { data } = await res.json();
		const [query, kind, tenant] = (intelligenceDataCollector as jest.Mock).mock.calls[0];
		expect(tenant).toBe("cfg_a");
		expect(kind).toBe("query");
		expect(query.query).toContain("'cfg_a'");
		expect(query.query).not.toContain("cfg_b");
		expect((prisma.raspQueueDecision.findMany as jest.Mock).mock.calls[0][0].where).toMatchObject({ databaseConfigId: "cfg_a", undoneAt: null });
		expect(data.canManage).toBe(false);
		expect(data.items[0]).toMatchObject({ ...KEY, events: 12, methods: ["GET"], canBlock: true, canPatch: true, decision: { id: DECISION_ID, action: "block" }, stillReported: true });
		// Without stored content no snippet is read or shown.
		expect(query.query).not.toContain("snippet");
		expect(data.items[0].example.snippet).toBeNull();
	});

	it("masks a stored snippet again before showing it", async () => {
		as(READ);
		(contentPolicyFor as jest.Mock).mockResolvedValueOnce({ settings: { storeContent: true } });
		(intelligenceDataCollector as jest.Mock).mockResolvedValue({ data: [{ ...KEY, events: 1, example_snippet: "id=1 OR 1=1 sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }] });
		const { data } = await (await queue()).json();
		expect(data.items[0].example.snippet).toBeTruthy();
		expect(data.items[0].example.snippet).not.toContain("AAAAAAAAAAAAAAAAAAAA");
	});

	it("answers 400 to malformed JSON, a bad app or window, and reads nothing", async () => {
		as(READ);
		expect((await queue("{not json")).status).toBe(400);
		expect((await queue([1])).status).toBe(400);
		expect((await queue({ app: "x' OR 1=1 --" })).status).toBe(400);
		expect((await queue({ timeLimit: { start: "2026-10-27T00:00:00Z", end: "2026-10-20T00:00:00Z" } })).status).toBe(400);
		expect(intelligenceDataCollector).not.toHaveBeenCalled();
	});

	it("refuses a config of another organisation's project", async () => {
		as(MANAGE);
		(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "cfg_b"]);
		expect((await queue()).status).toBe(403);
		expect(intelligenceDataCollector).not.toHaveBeenCalled();
	});
});

describe("POST /api/app-security/rasp/queue/decisions", () => {
	it("needs policies.manage", async () => {
		as(null);
		expect((await decide({ ...KEY, action: "block" })).status).toBe(401);
		as(READ);
		expect((await decide({ ...KEY, action: "block" })).status).toBe(403);
		expect(prisma.raspSetting.upsert).not.toHaveBeenCalled();
		expect(prisma.raspQueueDecision.create).not.toHaveBeenCalled();
	});

	it.each([
		["a marker holding a credential", { ...KEY, action: "patch", markers: ["sk-ant-api03-CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC"] }],
		["malformed JSON", "{not json"],
		["an array body", [KEY]],
		["an unknown action", { ...KEY, action: "nuke" }],
		["a rule of another attack type", { ...KEY, rule: "cmdi.full", action: "block" }],
		["a bad route", { ...KEY, route: "not a route", action: "block" }],
		["a snooze of 0 days", { ...KEY, action: "snooze", days: 0 }],
		["blocking XSS", { ...KEY, attack: "xss", rule: "xss.reflected", action: "block" }],
		["patching without a route", { ...KEY, route: "", action: "patch" }],
		["an allow entry for a rule without an allow-list", { ...KEY, action: "false_positive", value: "git" }],
		["an invalid host", { ...KEY, attack: "outbound", rule: "outbound.not_allowed", action: "false_positive", value: "https://x" }],
	])("answers 400 to %s and writes nothing", async (_label, body) => {
		as(MANAGE);
		expect((await decide(body)).status).toBe(400);
		expect(prisma.raspSetting.upsert).not.toHaveBeenCalled();
		expect(prisma.raspQueueDecision.create).not.toHaveBeenCalled();
		expect(recordAuditEvent).not.toHaveBeenCalled();
	});

	it("block: sets that attack type to block in the caller's environment, records the change and audits it", async () => {
		as(MANAGE);
		(prisma.raspSetting.findUnique as jest.Mock).mockResolvedValue(storedRow({ attacks: { ssrf: "off" }, sinks: [{ id: "sink.example.query", module: "m", target: "f", check: "sql", arg: 0, action: "monitor" }] }));
		const res = await decide({ ...KEY, action: "block", databaseConfigId: "cfg_b", note: "token sk-ant-api03-BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB" });
		expect(res.status).toBe(201);
		const upsert = (prisma.raspSetting.upsert as jest.Mock).mock.calls[0][0];
		expect(upsert.where).toEqual({ databaseConfigId_app: { databaseConfigId: "cfg_a", app: "orders-api" } });
		expect(upsert.update).toMatchObject({ attacks: { ssrf: "off", sql_injection: "block" }, mode: "monitor", updatedByUserId: "u1" });
		expect(upsert.update.sinks).toHaveLength(1);
		const created = (prisma.raspQueueDecision.create as jest.Mock).mock.calls[0][0].data;
		expect(created).toMatchObject({ databaseConfigId: "cfg_a", ...KEY, action: "block", change: { kind: "attack_mode", attack: "sql_injection", before: null, after: "block" }, decidedByUserId: "u1" });
		expect(created.note).not.toContain("BBBBBBBBBBBBBBBBBBBB");
		expect((prisma.$transaction as jest.Mock).mock.calls[0][1]).toEqual({ isolationLevel: "Serializable" });
		const audit = (recordAuditEvent as jest.Mock).mock.calls[0][0];
		expect(audit).toMatchObject({ action: "rasp.queue.decide", targetType: "app", targetId: "orders-api", metadata: { tenantId: "cfg_a", projectId: "proj_a", action: "block" } });
		expect(audit.metadata.before.attacks).toEqual({ ssrf: "off" });
		expect(audit.metadata.after.attacks).toEqual({ ssrf: "off", sql_injection: "block" });
		expect(JSON.stringify(audit)).not.toContain("BBBBBBBBBBBBBBBBBBBB");
	});

	it("patch: stores a route patch on the app's settings row", async () => {
		as(MANAGE);
		expect((await decide({ ...KEY, action: "patch", methods: ["GET"], enforce: true })).status).toBe(201);
		const upsert = (prisma.raspSetting.upsert as jest.Mock).mock.calls[0][0];
		expect(upsert.create.patches).toEqual([expect.objectContaining({ id: expect.stringMatching(/^vp\.route\./), action: "block" })]);
		expect(upsert.create.attacks).toEqual({ virtual_patch: "block" });
	});

	it("false positive: allow-lists the entry where the contract has a list, else dismisses without touching settings", async () => {
		as(MANAGE);
		expect((await decide({ ...KEY, attack: "outbound", rule: "outbound.not_allowed", action: "false_positive", value: "Partner.Example.com" })).status).toBe(201);
		expect((prisma.raspSetting.upsert as jest.Mock).mock.calls[0][0].create.allowHosts).toEqual(["partner.example.com"]);
		jest.clearAllMocks();
		(prisma.raspQueueDecision.findMany as jest.Mock).mockResolvedValue([]);
		expect((await decide({ ...KEY, action: "false_positive" })).status).toBe(201);
		expect(prisma.raspSetting.upsert).not.toHaveBeenCalled();
		expect((prisma.raspQueueDecision.create as jest.Mock).mock.calls[0][0].data).toMatchObject({ action: "dismiss", change: { kind: "none" } });
	});

	it("snooze: records an end date and leaves settings alone", async () => {
		as(MANAGE);
		expect((await decide({ ...KEY, action: "snooze", days: 7 })).status).toBe(201);
		expect(prisma.raspSetting.upsert).not.toHaveBeenCalled();
		expect((prisma.raspQueueDecision.create as jest.Mock).mock.calls[0][0].data.snoozeUntil).toBeInstanceOf(Date);
	});

	it("answers 409 when the group already has a decision in force", async () => {
		as(MANAGE);
		(prisma.raspQueueDecision.findMany as jest.Mock).mockResolvedValue([decisionRow()]);
		expect((await decide({ ...KEY, action: "block" })).status).toBe(409);
		expect(prisma.raspSetting.upsert).not.toHaveBeenCalled();
		expect((prisma.raspQueueDecision.findMany as jest.Mock).mock.calls[0][0].where).toMatchObject({ databaseConfigId: "cfg_a", ...KEY });
	});

	it("answers 409 when a concurrent change made the transaction fail", async () => {
		as(MANAGE);
		(prisma.$transaction as jest.Mock).mockRejectedValueOnce(Object.assign(new Error("serialize"), { code: "P2034" }));
		expect((await decide({ ...KEY, action: "block" })).status).toBe(409);
	});

	it("refuses a config of another organisation's project", async () => {
		as(MANAGE);
		(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "cfg_b"]);
		expect((await decide({ ...KEY, action: "block" })).status).toBe(403);
		expect(prisma.raspSetting.upsert).not.toHaveBeenCalled();
		expect(recordAuditEvent).not.toHaveBeenCalled();
	});
});

describe("POST /api/app-security/rasp/queue/decisions/:id/undo", () => {
	it("needs policies.manage", async () => {
		as(READ);
		expect((await undo(DECISION_ID)).status).toBe(403);
		expect(prisma.raspQueueDecision.update).not.toHaveBeenCalled();
	});

	it("answers 400 to an id that is not one", async () => {
		as(MANAGE);
		expect((await undo("x'; drop")).status).toBe(400);
		expect(prisma.raspQueueDecision.findFirst).not.toHaveBeenCalled();
	});

	it("finds the decision only in the caller's environment (another project's is 404)", async () => {
		as(MANAGE);
		expect((await undo(DECISION_ID)).status).toBe(404);
		expect((prisma.raspQueueDecision.findFirst as jest.Mock).mock.calls[0][0].where).toEqual({ id: DECISION_ID, databaseConfigId: "cfg_a", undoneAt: null });
		expect(prisma.raspSetting.upsert).not.toHaveBeenCalled();
	});

	it("puts back what the decision changed, marks it undone and audits it", async () => {
		as(MANAGE);
		(prisma.raspQueueDecision.findFirst as jest.Mock).mockResolvedValue(decisionRow());
		(prisma.raspSetting.findUnique as jest.Mock).mockResolvedValue(storedRow({ attacks: { sql_injection: "block", ssrf: "off" } }));
		const res = await undo(DECISION_ID);
		expect(res.status).toBe(200);
		expect((prisma.raspSetting.upsert as jest.Mock).mock.calls[0][0].update.attacks).toEqual({ ssrf: "off" });
		expect((prisma.raspQueueDecision.update as jest.Mock).mock.calls[0][0]).toMatchObject({ where: { id: DECISION_ID }, data: { undoneByUserId: "u1", undoneAt: expect.any(Date) } });
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "rasp.queue.undo", targetId: "orders-api", metadata: expect.objectContaining({ tenantId: "cfg_a", decisionId: DECISION_ID }) }));
	});

	it("answers 409 when the settings were changed after the decision, and changes nothing", async () => {
		as(MANAGE);
		(prisma.raspQueueDecision.findFirst as jest.Mock).mockResolvedValue(decisionRow());
		(prisma.raspSetting.findUnique as jest.Mock).mockResolvedValue(storedRow({ attacks: { sql_injection: "monitor" } }));
		expect((await undo(DECISION_ID)).status).toBe(409);
		expect(prisma.raspSetting.upsert).not.toHaveBeenCalled();
		expect(prisma.raspQueueDecision.update).not.toHaveBeenCalled();
	});

	it("keeps a mode another decision in force needs, and hands the earlier mode to it", async () => {
		as(MANAGE);
		const other = decisionRow({ id: "ckqueuedecision0000000002", route: "/api/other", change: { kind: "attack_mode", attack: "sql_injection", before: "block", after: "block" }, createdAt: new Date("2026-10-29T11:00:00Z") });
		(prisma.raspQueueDecision.findFirst as jest.Mock).mockResolvedValue(decisionRow());
		(prisma.raspQueueDecision.findMany as jest.Mock).mockResolvedValue([other]);
		(prisma.raspSetting.findUnique as jest.Mock).mockResolvedValue(storedRow({ attacks: { sql_injection: "block" } }));
		expect((await undo(DECISION_ID)).status).toBe(200);
		const others = (prisma.raspQueueDecision.findMany as jest.Mock).mock.calls[0][0];
		expect(others.where).toMatchObject({ databaseConfigId: "cfg_a", app: "orders-api", undoneAt: null, id: { not: DECISION_ID } });
		expect((prisma.raspSetting.upsert as jest.Mock).mock.calls[0][0].update.attacks).toEqual({ sql_injection: "block" });
		expect(prisma.raspQueueDecision.update).toHaveBeenCalledWith({ where: { id: other.id }, data: { change: { kind: "attack_mode", attack: "sql_injection", before: null, after: "block" } } });
	});

	it("undoes a snooze without touching settings", async () => {
		as(MANAGE);
		(prisma.raspQueueDecision.findFirst as jest.Mock).mockResolvedValue(decisionRow({ action: "snooze", change: { kind: "none" }, snoozeUntil: new Date("2099-01-01T00:00:00Z") }));
		expect((await undo(DECISION_ID)).status).toBe(200);
		expect(prisma.raspSetting.upsert).not.toHaveBeenCalled();
		expect(prisma.raspQueueDecision.update).toHaveBeenCalled();
	});
});
