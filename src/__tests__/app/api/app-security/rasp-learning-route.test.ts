/**
 * @jest-environment node
 *
 * SHIELD: RASP learning mode routes. Reading suggestions needs the same
 * permission as reading the decision queue (Data protection); running,
 * accepting, dismissing and the thresholds need policies.manage, checked on
 * the server. Everything is the caller's current environment: another
 * project's suggestion is not found. Accepting goes through the queue's
 * decision paths (settings row or custom rule, plus a queue decision) and is
 * audited as a queue decision; undo takes a learned rule back out.
 */
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ traceReadScope: jest.fn(async () => ({ table: "db_a.otel_traces", where: "1 = 1" })), queryScopedTracesSql: jest.fn(async () => ({ data: [] })) }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null), withLicensedChange: (handler: unknown) => handler }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined), withAccessLog: (_a: unknown, handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/helpers/server/cron-auth", () => ({ isValidCronJobRequest: (r: Request) => r.headers.get("X-CRON-JOB") === "ok" }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/prisma", () => {
	const client = {
		databaseConfig: { findUnique: jest.fn(), findMany: jest.fn(async () => []) },
		raspSetting: { findUnique: jest.fn(), findMany: jest.fn(async () => []), upsert: jest.fn() },
		raspEnvironmentDefaults: { findUnique: jest.fn(async () => null) },
		raspQueueDecision: { findMany: jest.fn(), findFirst: jest.fn(), create: jest.fn(), update: jest.fn() },
		raspCustomRule: { findMany: jest.fn(async () => []), findFirst: jest.fn(), count: jest.fn(async () => 0), create: jest.fn(async () => ({})), delete: jest.fn(async () => ({})) },
		// SHIELD: security rules engine — learned rules are rules of the rule set: its versions, newest last.
		securityRuleSetVersion: { findFirst: jest.fn(), create: jest.fn() },
		edgeSettings: { findUnique: jest.fn(async () => null) },
		raspLearningSuggestion: { findMany: jest.fn(async () => []), findFirst: jest.fn(), create: jest.fn(), updateMany: jest.fn(async () => ({ count: 1 })), deleteMany: jest.fn() },
		raspLearningSettings: { findUnique: jest.fn(async () => null), upsert: jest.fn() },
		user: { findMany: jest.fn(async () => []) },
		$transaction: jest.fn(),
	};
	client.$transaction.mockImplementation(async (work: unknown) => (typeof work === "function" ? work(client) : Promise.all(work as Promise<unknown>[])));
	return { __esModule: true, default: client };
});

import { GET as LIST } from "@/app/api/app-security/rasp/learning/route";
import { POST as RUN } from "@/app/api/app-security/rasp/learning/run/route";
import { PUT as SETTINGS } from "@/app/api/app-security/rasp/learning/settings/route";
import { POST as CRON } from "@/app/api/app-security/rasp/learning/cron/route";
import { POST as ACCEPT } from "@/app/api/app-security/rasp/learning/suggestions/[id]/accept/route";
import { POST as DISMISS } from "@/app/api/app-security/rasp/learning/suggestions/[id]/dismiss/route";
import { POST as UNDO } from "@/app/api/app-security/rasp/queue/decisions/[id]/undo/route";
import getMessage from "@/constants/messages";
import { recordAuditEvent } from "@/lib/audit/route";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import prisma from "@/lib/prisma";
import { currentPrincipal } from "@/lib/rbac/permissions";

const READ = ["compliance.dataprotection.view"];
const MANAGE = ["compliance.dataprotection.view", "policies.manage"];
const as = (permissions: string[] | null, organisationId = "org_a") =>
	(currentPrincipal as jest.Mock).mockResolvedValue(permissions ? { kind: "user", userId: "u1", organisationId, roleKey: "custom", permissions: new Set(permissions) } : null);

const mockVersions: Record<string, any>[] = [];
/** The rule set in force holds these RASP expression rules (the old custom rules, imported). */
function engineHas(rules: { id: string; name?: string; expression: string; action: string; enabled?: boolean; apps?: string[] }[]) {
	mockVersions.push({
		id: `v${mockVersions.length + 1}`,
		version: mockVersions.length + 1,
		hash: `h${mockVersions.length + 1}`,
		appRoutes: {},
		createdAt: new Date(),
		changedByUserId: null,
		rules: {
			rules: rules.map((r) => ({ id: r.id, name: r.name ?? "r", enabled: r.enabled ?? true, threat: { kind: "rasp_expression", expression: r.expression, raspId: r.id }, target: { apps: r.apps ?? [] }, action: { type: r.action }, enforcedAt: "rasp" })),
			groups: {},
		},
	});
}
const ruleIdsInForce = () => (mockVersions[mockVersions.length - 1]?.rules.rules ?? []).map((r: { id: string }) => r.id);
const SID = "cklearnsuggestion00000001";
const DECISION_ID = "ckqueuedecision0000000001";
const body = (b: unknown) => ({ method: "POST", body: typeof b === "string" ? b : JSON.stringify(b), headers: { "Content-Type": "application/json" } });
const list = () => LIST(new Request("http://localhost/api/app-security/rasp/learning"));
const run = () => RUN(new Request("http://localhost/api/app-security/rasp/learning/run", body({})));
const settings = (b: unknown) => SETTINGS(new Request("http://localhost/api/app-security/rasp/learning/settings", { ...body(b), method: "PUT" }));
const accept = (b: unknown = {}, id = SID) => ACCEPT(new Request(`http://localhost/api/app-security/rasp/learning/suggestions/${id}/accept`, body(b)), { params: Promise.resolve({ id }) });
const dismiss = (id = SID) => DISMISS(new Request(`http://localhost/api/app-security/rasp/learning/suggestions/${id}/dismiss`, { method: "POST" }), { params: Promise.resolve({ id }) });
const undo = (id: string) => UNDO(new Request(`http://localhost/api/app-security/rasp/queue/decisions/${id}/undo`, { method: "POST" }), { params: Promise.resolve({ id }) });

const EVIDENCE = { observations: 40, distinctDays: 6, firstSeen: "2026-10-18T09:00:00.000Z", lastSeen: "2026-10-30T09:00:00.000Z", exampleRoute: "/api/orders/:id", windowDays: 14 };
const suggestionRow = (over: Record<string, unknown> = {}) => ({
	id: SID,
	databaseConfigId: "cfg_a",
	fingerprint: "f1",
	kind: "allow",
	app: "orders-api",
	attack: "outbound",
	rule: "outbound.not_allowed",
	route: "/api/orders/:id",
	proposal: { kind: "allow", list: "outboundHosts", value: "partner.example.com" },
	evidence: EVIDENCE,
	status: "open",
	decisionId: null,
	decisionEvidence: null,
	createdAt: new Date("2026-10-30T04:23:00Z"),
	updatedAt: new Date("2026-10-30T04:23:00Z"),
	...over,
});
const RULE_EXPR = 'app.name == "orders-api" && request.route == "/api/orders/:id" && !(request.method in ["GET", "HEAD", "OPTIONS"])';
const ruleRow = () =>
	suggestionRow({
		kind: "rule",
		attack: "custom_rule",
		rule: "custom.learn-m-0123456789ab",
		proposal: { kind: "rule", template: "method_guard", ruleId: "learn-m-0123456789ab", name: "Learned: /api/orders/:id only serves GET", expression: RULE_EXPR, action: "block" },
	});
const settingRow = (over: Record<string, unknown> = {}) => ({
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
	updatedAt: new Date(),
	...over,
});

beforeEach(() => {
	jest.clearAllMocks();
	(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "cfg_a"]);
	(prisma.databaseConfig.findUnique as jest.Mock).mockImplementation(async ({ where }: { where: { id: string } }) =>
		where.id === "cfg_a" ? { projectId: "proj_a", project: { organisationId: "org_a" } } : { projectId: "proj_b", project: { organisationId: "org_b" } }
	);
	(prisma.raspSetting.findUnique as jest.Mock).mockResolvedValue(null);
	(prisma.raspSetting.upsert as jest.Mock).mockImplementation(async ({ create }: { create: Record<string, unknown> }) => ({ ...settingRow(), ...create }));
	(prisma.raspQueueDecision.findMany as jest.Mock).mockResolvedValue([]);
	(prisma.raspQueueDecision.create as jest.Mock).mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: DECISION_ID, undoneAt: null, createdAt: new Date(), note: null, snoozeUntil: null, ...data }));
	(prisma.raspLearningSuggestion.findFirst as jest.Mock).mockImplementation(async ({ where }: { where: { id: string; databaseConfigId: string } }) =>
		where.databaseConfigId === "cfg_a" && where.id === SID ? suggestionRow() : null
	);
	(prisma.raspLearningSettings.findUnique as jest.Mock).mockResolvedValue(null);
	(prisma.raspCustomRule.findMany as jest.Mock).mockResolvedValue([]);
	(prisma.raspCustomRule.findFirst as jest.Mock).mockResolvedValue(null);
	mockVersions.length = 0;
	(prisma.securityRuleSetVersion.findFirst as jest.Mock).mockImplementation(async () => mockVersions[mockVersions.length - 1] ?? null);
	(prisma.securityRuleSetVersion.create as jest.Mock).mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
		const row = { id: `v${mockVersions.length + 1}`, createdAt: new Date(), ...data };
		mockVersions.push(row);
		return row;
	});
	(prisma.raspLearningSettings.upsert as jest.Mock).mockImplementation(async ({ create }: { create: Record<string, unknown> }) => create);
	(intelligenceDataCollector as jest.Mock).mockResolvedValue({ data: [] });
});

describe("GET /api/app-security/rasp/learning", () => {
	it("needs Data protection", async () => {
		as(null);
		expect((await list()).status).toBe(401);
		as(["metrics.read"]);
		expect((await list()).status).toBe(403);
		expect(prisma.raspLearningSuggestion.findMany).not.toHaveBeenCalled();
	});

	it("reads the caller's own environment's open suggestions and thresholds", async () => {
		as(READ);
		(prisma.raspLearningSuggestion.findMany as jest.Mock).mockResolvedValue([suggestionRow()]);
		const res = await list();
		expect(res.status).toBe(200);
		const { data } = await res.json();
		expect((prisma.raspLearningSuggestion.findMany as jest.Mock).mock.calls[0][0].where).toEqual({ databaseConfigId: "cfg_a", status: "open" });
		expect(data.canManage).toBe(false);
		expect(data.thresholds).toEqual({ enabled: true, windowDays: 14, minObservations: 20, minDistinctDays: 5 });
		expect(data.suggestions[0]).toMatchObject({ id: SID, kind: "allow", proposal: { value: "partner.example.com" }, evidence: { observations: 40 } });
	});

	it("refuses a config of another organisation", async () => {
		as(READ);
		(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "cfg_b"]);
		expect((await list()).status).toBe(403);
	});
});

describe("POST /api/app-security/rasp/learning/suggestions/:id/accept", () => {
	it("needs policies.manage, checked on the server", async () => {
		as(READ);
		expect((await accept()).status).toBe(403);
		expect(prisma.raspQueueDecision.create).not.toHaveBeenCalled();
	});

	it("answers 400 to malformed JSON, a bad id or a bad field, and writes nothing", async () => {
		as(MANAGE);
		expect((await accept("{not json")).status).toBe(400);
		expect((await accept({}, "bad id!")).status).toBe(400);
		expect((await accept({ value: 7 })).status).toBe(400);
		expect((await accept({ note: "x".repeat(501) })).status).toBe(400);
		expect(prisma.raspQueueDecision.create).not.toHaveBeenCalled();
	});

	it("does not find another project's suggestion", async () => {
		as(MANAGE);
		const res = await accept({}, "cklearnsuggestion00000099");
		expect(res.status).toBe(404);
		expect((prisma.raspLearningSuggestion.findFirst as jest.Mock).mock.calls[0][0].where).toMatchObject({ databaseConfigId: "cfg_a", status: "open" });
	});

	it("accepts an allow entry as a queue decision: the settings row, the decision and an audit record", async () => {
		as(MANAGE);
		// The stored proposal's value is never used on its own: the reviewer names the entry.
		expect((await accept({ note: "partner API" })).status).toBe(400);
		expect(prisma.raspQueueDecision.create).not.toHaveBeenCalled();
		const res = await accept({ value: "partner.example.com", note: "partner API" });
		expect(res.status).toBe(201);
		const upsert = (prisma.raspSetting.upsert as jest.Mock).mock.calls[0][0];
		expect(upsert.where).toEqual({ databaseConfigId_app: { databaseConfigId: "cfg_a", app: "orders-api" } });
		expect(upsert.create.allowHosts).toEqual(["partner.example.com"]);
		const decision = (prisma.raspQueueDecision.create as jest.Mock).mock.calls[0][0].data;
		expect(decision).toMatchObject({ databaseConfigId: "cfg_a", app: "orders-api", attack: "outbound", rule: "outbound.not_allowed", route: "/api/orders/:id", action: "allow" });
		expect(decision.change).toEqual({ kind: "allow", list: "outboundHosts", value: "partner.example.com", added: true });
		expect((prisma.raspLearningSuggestion.updateMany as jest.Mock).mock.calls[0][0]).toMatchObject({
			where: { id: SID, databaseConfigId: "cfg_a", status: "open" },
			data: { status: "accepted", decisionId: DECISION_ID, decisionEvidence: EVIDENCE },
		});
		const audit = (recordAuditEvent as jest.Mock).mock.calls[0][0];
		expect(audit).toMatchObject({ action: "rasp.queue.decide", category: "change", targetId: "orders-api" });
		expect(audit.metadata).toMatchObject({ tenantId: "cfg_a", projectId: "proj_a", source: "learning", suggestionId: SID, decisionId: DECISION_ID, action: "allow" });
		expect(audit.metadata.after.allow.outboundHosts).toEqual(["partner.example.com"]);
	});

	it("asks for the entry when the reports did not name it", async () => {
		as(MANAGE);
		(prisma.raspLearningSuggestion.findFirst as jest.Mock).mockResolvedValue(
			suggestionRow({ attack: "shell_spawn", rule: "shell_spawn.shell", proposal: { kind: "allow", list: "commands", value: null } })
		);
		expect((await accept({})).status).toBe(400);
		expect(prisma.raspQueueDecision.create).not.toHaveBeenCalled();
		const ok = await accept({ value: "git" });
		expect(ok.status).toBe(201);
		expect((prisma.raspSetting.upsert as jest.Mock).mock.calls[0][0].create.allowCommands).toEqual(["git"]);
	});

	it("is a conflict when the group already has a decision in force, and the suggestion stays open", async () => {
		as(MANAGE);
		(prisma.raspQueueDecision.findMany as jest.Mock).mockResolvedValue([{ id: "x", action: "snooze", undoneAt: null, snoozeUntil: new Date(Date.now() + 86_400_000), createdAt: new Date() }]);
		expect((await accept({ value: "partner.example.com" })).status).toBe(409);
		expect(prisma.raspLearningSuggestion.updateMany).not.toHaveBeenCalled();
	});

	it("accepts a mode as a block decision", async () => {
		as(MANAGE);
		(prisma.raspLearningSuggestion.findFirst as jest.Mock).mockResolvedValue(
			suggestionRow({ kind: "mode", attack: "sql_injection", rule: "sqli.userinput", proposal: { kind: "mode", attack: "sql_injection", from: "monitor", to: "block" } })
		);
		expect((await accept()).status).toBe(201);
		expect((prisma.raspSetting.upsert as jest.Mock).mock.calls[0][0].create.attacks).toEqual({ sql_injection: "block" });
		expect((prisma.raspQueueDecision.create as jest.Mock).mock.calls[0][0].data).toMatchObject({ action: "block", change: { kind: "attack_mode", attack: "sql_injection", after: "block" } });
	});

	it("accepts a rule as a custom-rule decision, and undo removes the rule", async () => {
		as(MANAGE);
		(prisma.raspLearningSuggestion.findFirst as jest.Mock).mockResolvedValue(ruleRow());
		engineHas([{ id: "own", name: "Own", expression: "true", action: "alert" }]);
		const res = await accept();
		expect(res.status).toBe(201);
		// The learned rule joins the end of the rule set as a new version; the old table is never written.
		expect(prisma.raspCustomRule.create).not.toHaveBeenCalled();
		const added = mockVersions[1];
		expect(added).toMatchObject({ databaseConfigId: "cfg_a", version: 2, comment: getMessage().SR_LEARNED_COMMENT });
		expect(added.rules.rules.map((r: { id: string }) => r.id)).toEqual(["own", "learn-m-0123456789ab"]);
		expect(added.rules.rules[1]).toMatchObject({ threat: { kind: "rasp_expression", expression: RULE_EXPR, raspId: "learn-m-0123456789ab" }, target: { apps: ["orders-api"] }, action: { type: "block" }, enforcedAt: "rasp" });
		const decision = (prisma.raspQueueDecision.create as jest.Mock).mock.calls[0][0].data;
		expect(decision).toMatchObject({ attack: "custom_rule", rule: "custom.learn-m-0123456789ab", action: "rule", change: { kind: "custom_rule", ruleId: "learn-m-0123456789ab", added: true } });
		expect(prisma.raspSetting.upsert).not.toHaveBeenCalled();
		expect((recordAuditEvent as jest.Mock).mock.calls[0][0].metadata.customRule).toMatchObject({ id: "learn-m-0123456789ab", expression: RULE_EXPR });

		(recordAuditEvent as jest.Mock).mockClear();
		(prisma.raspQueueDecision.findFirst as jest.Mock).mockResolvedValue({ id: DECISION_ID, ...decision, undoneAt: null, snoozeUntil: null, createdAt: new Date() });
		(prisma.raspQueueDecision.update as jest.Mock).mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: DECISION_ID, ...decision, createdAt: new Date(), snoozeUntil: null, ...data }));
		expect((await undo(DECISION_ID)).status).toBe(200);
		expect(ruleIdsInForce()).toEqual(["own"]);
		expect(mockVersions[2]).toMatchObject({ version: 3, comment: getMessage().SR_LEARNED_UNDO_COMMENT });
		expect((recordAuditEvent as jest.Mock).mock.calls[0][0].action).toBe("rasp.queue.undo");
	});

	it("will not undo a learned rule someone edited since", async () => {
		as(MANAGE);
		(prisma.raspQueueDecision.findFirst as jest.Mock).mockResolvedValue({
			id: DECISION_ID,
			app: "orders-api",
			attack: "custom_rule",
			rule: "custom.learn-m-0123456789ab",
			route: "/api/orders/:id",
			action: "rule",
			change: { kind: "custom_rule", ruleId: "learn-m-0123456789ab", expression: RULE_EXPR, added: true },
			undoneAt: null,
			snoozeUntil: null,
			createdAt: new Date(),
		});
		engineHas([{ id: "learn-m-0123456789ab", expression: "true", action: "block" }]);
		expect((await undo(DECISION_ID)).status).toBe(409);
		expect(mockVersions).toHaveLength(1);
	});

	it("refuses a rule when the environment's rules are full", async () => {
		as(MANAGE);
		(prisma.raspLearningSuggestion.findFirst as jest.Mock).mockResolvedValue(ruleRow());
		engineHas(Array.from({ length: 64 }, (_, i) => ({ id: `r${i}`, expression: "true", action: "alert" })));
		expect((await accept()).status).toBe(400);
		expect(mockVersions).toHaveLength(1);
	});
});

describe("POST /api/app-security/rasp/learning/suggestions/:id/dismiss", () => {
	it("needs policies.manage", async () => {
		as(READ);
		expect((await dismiss()).status).toBe(403);
		expect(prisma.raspLearningSuggestion.updateMany).not.toHaveBeenCalled();
	});

	it("keeps the evidence it was dismissed with, changes no settings, and is audited", async () => {
		as(MANAGE);
		expect((await dismiss()).status).toBe(200);
		expect((prisma.raspLearningSuggestion.updateMany as jest.Mock).mock.calls[0][0]).toMatchObject({
			where: { id: SID, databaseConfigId: "cfg_a", status: "open" },
			data: { status: "dismissed", decisionEvidence: EVIDENCE },
		});
		expect(prisma.raspSetting.upsert).not.toHaveBeenCalled();
		expect((recordAuditEvent as jest.Mock).mock.calls[0][0]).toMatchObject({ action: "rasp.learning.dismiss", metadata: { suggestionId: SID, tenantId: "cfg_a" } });
	});

	it("does not find another project's suggestion", async () => {
		as(MANAGE);
		expect((await dismiss("cklearnsuggestion00000099")).status).toBe(404);
	});
});

describe("thresholds, runs and the scheduled job", () => {
	it("saves thresholds with policies.manage only, and refuses bad values", async () => {
		as(READ);
		expect((await settings({ windowDays: 7 })).status).toBe(403);
		as(MANAGE);
		expect((await settings("{bad")).status).toBe(400);
		expect((await settings({ windowDays: 0 })).status).toBe(400);
		expect((await settings({ windowDays: 3, minDistinctDays: 5 })).status).toBe(400);
		expect(prisma.raspLearningSettings.upsert).not.toHaveBeenCalled();
		const res = await settings({ windowDays: 7, minObservations: 5, minDistinctDays: 3 });
		expect(res.status).toBe(200);
		expect((prisma.raspLearningSettings.upsert as jest.Mock).mock.calls[0][0].where).toEqual({ databaseConfigId: "cfg_a" });
		expect((recordAuditEvent as jest.Mock).mock.calls[0][0]).toMatchObject({ action: "rasp.learning.settings", metadata: { after: { windowDays: 7, minObservations: 5, minDistinctDays: 3 } } });
	});

	it("runs learning for the caller's environment only, with policies.manage", async () => {
		as(READ);
		expect((await run()).status).toBe(403);
		as(MANAGE);
		(intelligenceDataCollector as jest.Mock).mockImplementation(async (q: { query: string }) =>
			q.query.includes("shield360_rasp_events")
				? { data: [{ app: "orders-api", attack: "shell_spawn", rule: "shell_spawn.shell", route: "/jobs/run", events: "40", blocked: "0", days: "6", first_seen: "2026-10-18 09:00:00", last_seen: new Date().toISOString().replace("T", " ").slice(0, 19), methods: ["POST"], sinks: ["child_process.spawn"] }] }
				: { data: [] }
		);
		const res = await run();
		expect(res.status).toBe(200);
		const { data } = await res.json();
		expect(data).toMatchObject({ databaseConfigId: "cfg_a", created: 1 });
		for (const [q, , tenant] of (intelligenceDataCollector as jest.Mock).mock.calls) {
			expect(tenant).toBe("cfg_a");
			expect(q.query).toContain("'cfg_a'");
		}
		const created = (prisma.raspLearningSuggestion.create as jest.Mock).mock.calls[0][0].data;
		expect(created).toMatchObject({ databaseConfigId: "cfg_a", kind: "allow", app: "orders-api", rule: "shell_spawn.shell", status: "open", proposal: { kind: "allow", list: "commands", value: null } });
		expect(prisma.raspSetting.upsert).not.toHaveBeenCalled();
		expect(prisma.raspQueueDecision.create).not.toHaveBeenCalled();
	});

	it("does not learn where learning is off", async () => {
		as(MANAGE);
		(prisma.raspLearningSettings.findUnique as jest.Mock).mockResolvedValue({ enabled: false, windowDays: 14, minObservations: 20, minDistinctDays: 5, lastRunAt: null });
		const { data } = await (await run()).json();
		expect(data.skipped).toBe("disabled");
		expect(intelligenceDataCollector).not.toHaveBeenCalled();
	});

	it("runs the scheduled job only with the cron secret", async () => {
		expect((await CRON(new Request("http://localhost/api/app-security/rasp/learning/cron", { method: "POST" }))).status).toBe(401);
		(prisma.databaseConfig.findMany as jest.Mock).mockResolvedValue([{ id: "cfg_a" }, { id: "bad id'" }]);
		const res = await CRON(new Request("http://localhost/api/app-security/rasp/learning/cron", { method: "POST", headers: { "X-CRON-JOB": "ok" } }));
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ scanned: 1, failed: 0 });
	});
});

describe("review fixes", () => {
	const recent = () => new Date().toISOString().replace("T", " ").slice(0, 19);
	const shellRow = { app: "orders-api", attack: "shell_spawn", rule: "shell_spawn.shell", route: "/jobs/run", events: "40", blocked: "0", days: "6", monitored_days: "6", first_seen: "2026-10-18 09:00:00", last_seen: recent(), monitored_last_seen: recent(), methods: ["POST"], sinks: ["child_process.spawn"] };

	it("writes no allow suggestion when the IAST read fails (fails closed)", async () => {
		as(MANAGE);
		(intelligenceDataCollector as jest.Mock).mockImplementation(async (q: { query: string }) =>
			q.query.includes("shield360_rasp_vulnerabilities") ? { err: "connection reset" } : q.query.includes("GROUP BY app, attack, rule, route") ? { data: [shellRow] } : { data: [] }
		);
		const { data } = await (await run()).json();
		expect(data.created).toBe(0);
		expect(prisma.raspLearningSuggestion.create).not.toHaveBeenCalled();
	});

	it("reads the false-positive veto as distinct app and attack pairs, without a row limit", async () => {
		as(MANAGE);
		await run();
		const fpCall = (prisma.raspQueueDecision.findMany as jest.Mock).mock.calls.map((c) => c[0]).find((a) => a.where?.action);
		expect(fpCall.distinct).toEqual(["app", "attack"]);
		expect(fpCall.take).toBeUndefined();
	});

	it("will not undo a learned rule whose action or apps changed since", async () => {
		as(MANAGE);
		(prisma.raspQueueDecision.findFirst as jest.Mock).mockResolvedValue({
			id: DECISION_ID,
			app: "orders-api",
			attack: "custom_rule",
			rule: "custom.learn-m-0123456789ab",
			route: "/api/orders/:id",
			action: "rule",
			change: { kind: "custom_rule", ruleId: "learn-m-0123456789ab", expression: RULE_EXPR, name: "n", action: "block", enabled: true, apps: ["orders-api"], added: true },
			undoneAt: null,
			snoozeUntil: null,
			createdAt: new Date(),
		});
		engineHas([{ id: "learn-m-0123456789ab", name: "n", expression: RULE_EXPR, action: "block", apps: [] }]);
		expect((await undo(DECISION_ID)).status).toBe(409);
		engineHas([{ id: "learn-m-0123456789ab", name: "n", expression: RULE_EXPR, action: "alert", apps: ["orders-api"] }]);
		expect((await undo(DECISION_ID)).status).toBe(409);
		expect(mockVersions).toHaveLength(2);
	});

	it("records the whole rule on the decision, so undo can compare it", async () => {
		as(MANAGE);
		(prisma.raspLearningSuggestion.findFirst as jest.Mock).mockResolvedValue(ruleRow());
		expect((await accept()).status).toBe(201);
		expect((prisma.raspQueueDecision.create as jest.Mock).mock.calls[0][0].data.change).toEqual({
			kind: "custom_rule",
			ruleId: "learn-m-0123456789ab",
			expression: RULE_EXPR,
			name: "Learned: /api/orders/:id only serves GET",
			action: "block",
			enabled: true,
			apps: ["orders-api"],
			added: true,
		});
	});
});
