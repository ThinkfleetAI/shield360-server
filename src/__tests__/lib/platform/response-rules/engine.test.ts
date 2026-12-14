/**
 * @jest-environment node
 *
 * SHIELD: response rules — one evaluation run and the actions on what it did,
 * against an in-memory database: monitor and enforce, the allow list and
 * console addresses first, cooldown, the AI threshold with the model up and
 * down, TTL, undo, approve and reject (never the approver's own address),
 * environment scoping, and redacted audit records.
 *
 * SHIELD: one rules engine — every case runs twice: with the rules read from
 * the rule set (the default; the old rows are moved there first, as in
 * production) and from the old table (the rollback flag). The same
 * expectations hold for both: the evaluator behaves identically.
 */

const { model } = require("../../../fixtures/alerts-db.js");

const mockDb: Record<string, any> = {};
function resetDb() {
	for (const name of ["responseRule", "responseAction", "responseAllowEntry", "responseSettings", "responseRuleRun", "edgeSettings", "auditEvent", "analystRun", "securityRuleSetVersion"]) {
		mockDb[name] = model(name, {
			defaults: () => ({ createdAt: new Date(), updatedAt: new Date() }),
			unique: name === "responseRuleRun" ? [["databaseConfigId"]] : name === "responseAllowEntry" ? [["databaseConfigId", "value"]] : name === "securityRuleSetVersion" ? [["databaseConfigId", "version"]] : [],
		});
	}
	// SHIELD: one rules engine — the rule set's store, as the threshold evaluator reads it.
	mockDb.$transaction = async (fn: (tx: unknown) => unknown) => fn(mockDb);
	mockDb.$queryRaw = async () => {
		const latest = new Map<string, any>();
		for (const v of mockDb.securityRuleSetVersion.rows as any[]) if (!latest.has(v.databaseConfigId) || latest.get(v.databaseConfigId).version < v.version) latest.set(v.databaseConfigId, v);
		return Array.from(latest.values())
			.filter((v) => v.hasThreshold)
			.map((v) => ({ database_config_id: v.databaseConfigId }));
	};
	// findMany with Prisma's distinct, as the audit lookup uses it.
	const audit = mockDb.auditEvent;
	const plain = audit.findMany.bind(audit);
	audit.findMany = async (args: any) => {
		const rows = await plain({ ...args, distinct: undefined });
		if (!args?.distinct) return rows;
		const seen = new Set<string>();
		return rows.filter((r: any) => {
			const key = args.distinct.map((k: string) => r[k]).join("|");
			if (seen.has(key)) return false;
			seen.add(key);
			return true;
		});
	};
	const rules = mockDb.responseRule;
	const plainRules = rules.findMany.bind(rules);
	rules.findMany = async (args: any) => {
		const rows = await plainRules({ ...args, distinct: undefined });
		if (!args?.distinct) return rows;
		return rows.filter((r: any, i: number) => rows.findIndex((x: any) => x.databaseConfigId === r.databaseConfigId) === i);
	};
	mockDb.databaseConfig = {
		findUnique: async ({ where }: any) =>
			({ db_a: { id: "db_a", projectId: "proj_a", project: { organisationId: "org_a" } }, db_b: { id: "db_b", projectId: "proj_b", project: { organisationId: "org_b" } } })[where.id as string] ?? null,
	};
}
resetDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined) }));
const mockUndoResting = jest.fn(async (..._a: unknown[]) => 0);
const mockFanOutApproved = jest.fn(async (..._a: unknown[]) => null);
jest.mock("@/lib/platform/blocking/service", () => ({ undoBlocksResting: (...a: unknown[]) => mockUndoResting(...a) }));
jest.mock("@/lib/platform/rogue/chains/respond", () => ({ fanOutApprovedAction: (...a: unknown[]) => mockFanOutApproved(...a) }));

import { liveEngineDeps, resetResponseRun, runResponseRules, type EngineDeps } from "@/lib/platform/response-rules/engine";
import type { WindowRow } from "@/lib/platform/response-rules/query";
import { actOn, activeDecisions, addAllow, guardFor, getResponseSettings, sweepExpired, listActions } from "@/lib/platform/response-rules/store";
import type { StoredVerdict } from "@/lib/platform/response-rules/shared";

const T0 = new Date("2026-11-17T12:00:00Z");
const ENV_A = { databaseConfigId: "db_a", projectId: "proj_a", organisationId: "org_a" };
const ENV_B = { databaseConfigId: "db_b", projectId: "proj_b", organisationId: "org_b" };

let windowRows: WindowRow[] = [];
let verdict: StoredVerdict = { unavailable: "no_model" };
const judge = jest.fn(async () => verdict);
const emitAlert = jest.fn(async () => undefined);
const audit = jest.fn(async () => undefined);
const readRows = jest.fn(async (_db: string, _g: string, columns: { alias: string }[]) =>
	windowRows.map((r) => ({ ...r, metrics: Object.fromEntries(columns.map((c) => [c.alias, r.metrics.m0 ?? 0])) }))
);
const deps: EngineDeps = { readRows, judge, emitAlert, audit, guard: guardFor, settings: getResponseSettings };

async function addRule(over: Record<string, unknown> = {}, env = ENV_A) {
	return mockDb.responseRule.create({
		data: {
			...env,
			name: "Scanners",
			enabled: true,
			mode: "enforce",
			trigger: "path_scan",
			groupBy: "client_ip",
			threshold: 30,
			windowSeconds: 60,
			action: "block",
			blockTtlMinutes: 60,
			cooldownMinutes: 15,
			requireApproval: false,
			...over,
		},
	});
}
const run = (at: Date) => runResponseRules(deps, { now: () => at });
const scanner = (target = "203.0.113.7", m0 = 40): WindowRow => ({ target, metrics: { m0 }, summary: { requests: 120, not_found: 80 }, labels: { kind: "scanner" } });
const actions = () => mockDb.responseAction.rows as any[];

beforeEach(() => {
	resetDb();
	resetResponseRun();
	jest.clearAllMocks();
	windowRows = [scanner()];
	verdict = { unavailable: "no_model" };
});

describe.each(["rules", "legacy"])("threshold rules read from %s", (source) => {
	beforeAll(() => {
		process.env.SHIELD360_THRESHOLD_RULES_SOURCE = source;
	});
	afterAll(() => {
		delete process.env.SHIELD360_THRESHOLD_RULES_SOURCE;
	});

	describe("evaluation", () => {
		it("monitor mode records what it would have done, sends nothing to Edge and raises no alert", async () => {
			await addRule({ mode: "monitor" });
			await run(T0);
			expect(actions()).toHaveLength(1);
			expect(actions()[0]).toMatchObject({ outcome: "monitored", intended: "block", target: "203.0.113.7", expiresAt: null });
			expect(await activeDecisions("db_a", T0)).toEqual({ deny: [], challenge: [] });
			expect(emitAlert).not.toHaveBeenCalled();
			expect(audit).toHaveBeenCalledWith("org_a", "response_rule.monitored", actions()[0].id, expect.objectContaining({ ruleId: expect.any(String), action: "block" }));
		});

		it("enforce mode blocks for the TTL, alerts without the address, and honors the cooldown", async () => {
			await addRule();
			await run(T0);
			const [a] = actions();
			expect(a).toMatchObject({ outcome: "blocked", decidedBy: "rule", ttlMinutes: 60 });
			expect(a.expiresAt.getTime()).toBe(T0.getTime() + 60 * 60_000);
			expect(await activeDecisions("db_a", T0)).toEqual({ deny: ["203.0.113.7"], challenge: [] });
			expect(await activeDecisions("db_b", T0)).toEqual({ deny: [], challenge: [] });
			const alert = (emitAlert.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
			expect(JSON.stringify(alert)).not.toContain("203.0.113.7");
			expect(alert).toMatchObject({ organisationId: "org_a", kind: "response_rule.fired", severity: "critical" });
			// Within the cooldown nothing more happens, even on the next run.
			await run(new Date(T0.getTime() + 60_000));
			expect(actions()).toHaveLength(1);
			// Once the TTL is over Edge is no longer sent it, and the sweep records it.
			const later = new Date(T0.getTime() + 61 * 60_000);
			expect(await activeDecisions("db_a", later)).toEqual({ deny: [], challenge: [] });
			expect(await sweepExpired(later)).toBe(1);
			expect(actions()[0].outcome).toBe("expired");
		});

		it("never evaluates one environment twice at once", async () => {
			await addRule({ cooldownMinutes: 1 });
			await run(T0);
			await run(new Date(T0.getTime() + 5_000));
			expect(readRows).toHaveBeenCalledTimes(1);
		});

		it("skips allow-listed clients and Edge's own allow list", async () => {
			await addRule();
			windowRows = [scanner("203.0.113.7"), scanner("198.51.100.9")];
			await addAllow("db_a", "user_1", "203.0.113.0/24", "office", T0);
			await mockDb.edgeSettings.create({ data: { databaseConfigId: "db_a", waf: { access: { allow: ["198.51.100.9"], deny: [] } } } });
			await run(T0);
			expect(actions().map((a) => [a.target, a.outcome, a.reason])).toEqual([
				["203.0.113.7", "skipped", "allow_listed"],
				["198.51.100.9", "skipped", "allow_listed"],
			]);
			expect(await activeDecisions("db_a", T0)).toEqual({ deny: [], challenge: [] });
		});

		it("never blocks an address the organization's people use the console from, or a private one", async () => {
			await addRule();
			windowRows = [scanner("203.0.113.7"), scanner("10.1.2.3")];
			await mockDb.auditEvent.create({ data: { organisationId: "org_a", actorType: "user", ip: "203.0.113.7", createdAt: new Date(T0.getTime() - 86_400_000) } });
			// Another organization's console address protects nothing here.
			await mockDb.auditEvent.create({ data: { organisationId: "org_b", actorType: "user", ip: "10.9.9.9", createdAt: T0 } });
			await run(T0);
			expect(actions().map((a) => [a.target, a.outcome, a.reason])).toEqual([
				["203.0.113.7", "alerted", "console_address"],
				["10.1.2.3", "alerted", "private"],
			]);
		});
	});

	describe("AI auto-block", () => {
		beforeEach(async () => {
			await addRule({ requireApproval: true, action: "challenge" });
			await mockDb.responseSettings.create({ data: { organisationId: "org_a", aiAutoBlock: true, aiThreshold: 0.9, aiActions: ["block"] } });
		});

		it("blocks at once when the judge is at least as confident as the organization requires", async () => {
			verdict = { isAttack: true, confidence: 0.95, category: "T1595.002", reasoning: "Many missing paths from a scanner.", model: "m" };
			await run(T0);
			expect(actions()[0]).toMatchObject({ outcome: "blocked", decidedBy: "ai", intended: "block" });
			expect(actions()[0].aiVerdict).toMatchObject({ confidence: 0.95 });
			const brief = (judge.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
			expect(brief.target).toBe("203.0.113.0/24");
			// The audit record keeps the confidence and category, never the reasoning.
			const meta = (audit.mock.calls[0] as unknown[])[3] as Record<string, unknown>;
			expect(meta).toMatchObject({ aiConfidence: 0.95, aiCategory: "T1595.002", decidedBy: "ai" });
			expect(JSON.stringify(meta)).not.toContain("Many missing paths");
		});

		it("below the threshold the rule's approval applies", async () => {
			verdict = { isAttack: true, confidence: 0.6, category: "T1595", reasoning: "Maybe." };
			await run(T0);
			expect(actions()[0]).toMatchObject({ outcome: "pending_approval", decidedBy: "rule", intended: "challenge" });
		});

		it("with the model down it never blocks on AI", async () => {
			verdict = { unavailable: "timeout" };
			await run(T0);
			expect(actions()[0]).toMatchObject({ outcome: "pending_approval", decidedBy: "rule", aiVerdict: { unavailable: "timeout" } });
			expect(await activeDecisions("db_a", T0)).toEqual({ deny: [], challenge: [] });
		});

		it("is asked at most MAX_JUDGES_PER_HOUR times an hour per organization", async () => {
			for (let i = 0; i < 60; i++) await mockDb.analystRun.create({ data: { organisationId: "org_a", feature: "analyst.response", startedAt: new Date(T0.getTime() - 60_000) } });
			verdict = { isAttack: true, confidence: 0.99, category: "T1595", reasoning: "x" };
			await run(T0);
			expect(judge).not.toHaveBeenCalled();
			expect(actions()[0]).toMatchObject({ outcome: "pending_approval", aiVerdict: { unavailable: "judge_cap" } });
		});

		it("is not asked when the organization left AI auto-block off", async () => {
			await mockDb.responseSettings.updateMany({ where: { organisationId: "org_a" }, data: { aiAutoBlock: false } });
			await run(T0);
			expect(judge).not.toHaveBeenCalled();
		});
	});

	describe("undo, approve and reject", () => {
		async function pending() {
			await addRule({ requireApproval: true, action: "challenge", blockTtlMinutes: 30 });
			await run(T0);
			return actions()[0];
		}

		it("approval puts it in force for its TTL, never for the approver's own address", async () => {
			const a = await pending();
			expect(await actOn(ENV_A, a.id, "approve", "user_1", "203.0.113.7", T0)).toEqual({ ok: false, reason: "caller_address" });
			const ok = await actOn(ENV_A, a.id, "approve", "user_1", "198.51.100.1", T0);
			expect(ok.ok && ok.action).toMatchObject({ outcome: "challenged", decidedBy: "person" });
			expect(await activeDecisions("db_a", T0)).toEqual({ deny: [], challenge: ["203.0.113.7"] });
			expect(ok.ok && new Date(ok.action.expiresAt as string).getTime()).toBe(T0.getTime() + 30 * 60_000);
			// Approving twice is a conflict, not a second action.
			expect(await actOn(ENV_A, a.id, "approve", "user_2", "198.51.100.1", T0)).toEqual({ ok: false, reason: "conflict" });
		});

		it("undo ends it at once; reject drops a pending one", async () => {
			const a = await pending();
			await actOn(ENV_A, a.id, "approve", "user_1", null, T0);
			const undone = await actOn(ENV_A, a.id, "undo", "user_1", null, T0);
			expect(undone.ok && undone.action.outcome).toBe("undone");
			expect(await activeDecisions("db_a", T0)).toEqual({ deny: [], challenge: [] });
			expect(await actOn(ENV_A, a.id, "undo", "user_1", null, T0)).toEqual({ ok: false, reason: "conflict" });
			await mockDb.responseAction.updateMany({ where: { id: a.id }, data: { outcome: "pending_approval" } });
			const rejected = await actOn(ENV_A, a.id, "reject", "user_1", null, T0);
			expect(rejected.ok && rejected.action.outcome).toBe("rejected");
		});

		it("undo ends a block everywhere resting on the action; approval offers it to AI Defense's fan-out", async () => {
			mockUndoResting.mockClear();
			mockFanOutApproved.mockClear();
			const a = await pending();
			await actOn(ENV_A, a.id, "approve", "user_1", null, T0);
			expect(mockFanOutApproved).toHaveBeenCalledWith(ENV_A, expect.objectContaining({ id: a.id, outcome: "challenged" }), T0);
			await actOn(ENV_A, a.id, "undo", "user_1", null, T0);
			expect(mockUndoResting).toHaveBeenCalledWith(ENV_A, a.id, "user_1", T0);
			// A refused undo touches nothing.
			mockUndoResting.mockClear();
			await actOn(ENV_A, a.id, "undo", "user_1", null, T0);
			expect(mockUndoResting).not.toHaveBeenCalled();
			// A failing fan-out never fails the person's decision.
			mockUndoResting.mockRejectedValueOnce(new Error("boom"));
			await mockDb.responseAction.updateMany({ where: { id: a.id }, data: { outcome: "blocked", expiresAt: new Date(T0.getTime() + 60_000) } });
			const undone = await actOn(ENV_A, a.id, "undo", "user_1", null, T0);
			expect(undone.ok).toBe(true);
		});

		it("an action of another environment is not found", async () => {
			const a = await pending();
			expect(await actOn(ENV_B, a.id, "undo", "user_1", null, T0)).toEqual({ ok: false, reason: "not_found" });
			expect(await actOn(ENV_B, a.id, "approve", "user_1", null, T0)).toEqual({ ok: false, reason: "not_found" });
			expect(await listActions("db_b", 100, T0)).toEqual([]);
		});

		it("allow-listing a client releases what is in force against it", async () => {
			await addRule();
			await run(T0);
			expect((await activeDecisions("db_a", T0)).deny).toEqual(["203.0.113.7"]);
			await addAllow("db_a", "user_1", "203.0.113.7", null, T0);
			expect(await activeDecisions("db_a", T0)).toEqual({ deny: [], challenge: [] });
			expect(actions()[0]).toMatchObject({ outcome: "undone", reason: "allow_listed" });
		});

		it("never sends a private address to Edge even if one was stored", async () => {
			await mockDb.responseAction.create({ data: { ...ENV_A, ruleId: "r", targetKind: "client_ip", target: "10.0.0.1", outcome: "blocked", expiresAt: new Date(T0.getTime() + 60_000) } });
			expect(await activeDecisions("db_a", T0)).toEqual({ deny: [], challenge: [] });
		});
	});

	describe("audit records", () => {
		it("are written as the rule with secret-shaped fields dropped", async () => {
			await liveEngineDeps.audit("org_a", "response_rule.blocked", "act_1", { ruleId: "r1", target: "203.0.113.7", ["tok" + "en"]: "x".repeat(10), authorization: "y" });
			const [row] = mockDb.auditEvent.rows as any[];
			expect(row).toMatchObject({ organisationId: "org_a", actorType: "system", action: "response_rule.blocked", targetType: "response_action" });
			expect(row.metadata).toEqual({ ruleId: "r1", target: "203.0.113.7" });
		});
	});

	// SHIELD: RASP triggers — a runtime-attack rule acts on the address Edge saw, and says it counted only those.
	describe("RASP triggers", () => {
		it("records that runtime attacks are counted only on requests that came through Edge", async () => {
			await addRule({ trigger: "rasp_attacks", threshold: 5, filter: ["sql_injection"] });
			windowRows = [{ target: "203.0.113.9", metrics: { m0: 7 }, summary: { rasp_findings: 7, requests: 3, unattributed: 4 }, labels: {} }];
			await run(T0);
			expect(actions()[0]).toMatchObject({ trigger: "rasp_attacks", target: "203.0.113.9", outcome: "blocked", reason: "rasp_edge_only" });
			// The rule's filter reached the read: one column, narrowed to SQL injection.
			expect(readRows.mock.calls[0][2]).toEqual([expect.objectContaining({ trigger: "rasp_attacks", filter: ["sql_injection"] })]);
		});

		it("never acts without an address: no row, no action", async () => {
			await addRule({ trigger: "rasp_attacks", threshold: 1 });
			windowRows = [];
			await run(T0);
			expect(actions()).toHaveLength(0);
		});
	});
});

// SHIELD: threshold scope — read budget: scoped rules still share one read per
// kind of target, and each scope reaches the read as its own column.
describe("threshold rules scoped to apps and paths", () => {
	it("one read per kind of target, with each scope in its column", async () => {
		const threshold = (id: string, target: Record<string, unknown>) => ({ id, name: id, trigger: { kind: "threshold", measure: "auth_failures", per: "client_ip", count: 10, windowSeconds: 60, mode: "enforce" }, target, action: { type: "block" } });
		await mockDb.securityRuleSetVersion.create({
			data: {
				databaseConfigId: "db_a",
				version: 1,
				hash: "h1",
				hasThreshold: true,
				appRoutes: {},
				rules: { rules: [threshold("login", { apps: ["shop-api"], paths: ["/login"] }), threshold("admin", { paths: ["/admin"] }), threshold("all", {})] },
			},
		});
		windowRows = [];
		await run(T0);
		expect(readRows).toHaveBeenCalledTimes(1);
		const columns = (readRows.mock.calls[0] as unknown[])[2] as { apps: string[]; paths: string[] }[];
		expect(columns.map((c) => [c.apps, c.paths])).toEqual(
			expect.arrayContaining([
				[["shop-api"], ["/login"]],
				[[], ["/admin"]],
				[[], []],
			])
		);
	});
});
