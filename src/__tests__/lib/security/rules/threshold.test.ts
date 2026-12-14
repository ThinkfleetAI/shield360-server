/**
 * @jest-environment node
 *
 * SHIELD: one rules engine — threshold rules.
 *
 *   - A response rule and the threshold rule it becomes decide identically:
 *     every field the evaluator reads survives the move, for every trigger,
 *     target kind and action.
 *   - The move keeps ids, appends after the rules already there, is
 *     idempotent, and a row changed under the rollback flag replaces its rule
 *     in place once moved again.
 *   - After the move the evaluator reads the rule set, never the old table.
 *   - A threshold rule never reaches a layer: guardrails and evaluate skip it.
 */

const { model } = require("../../../fixtures/alerts-db.js");

const mockDb: Record<string, any> = {};
function resetDb() {
	for (const name of ["responseRule", "responseAction", "securityRuleSetVersion"]) {
		mockDb[name] = model(name, {
			defaults: () => ({ createdAt: new Date(), updatedAt: new Date() }),
			unique: name === "securityRuleSetVersion" ? [["databaseConfigId", "version"]] : [],
		});
	}
	mockDb.$transaction = async (fn: (tx: unknown) => unknown) => fn(mockDb);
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

import { wantsJudge, type RuleForDecision } from "@/lib/platform/response-rules/decide";
import { RESPONSE_TRIGGERS, TRIGGER_GROUPS, type ResponseRuleInput } from "@/lib/platform/response-rules/shared";
import { evaluate } from "@/lib/security/rules/evaluate";
import { checkGuardrails } from "@/lib/security/rules/guardrails";
import { isThresholdRule, parseRule, parseRuleSet, ruleContent, type SecurityRule } from "@/lib/security/rules/model";
import { ruleStatus } from "@/lib/security/rules/status";
import { ruleSetHash } from "@/lib/security/rules/store";
import { importResponseRules, readThresholdRules } from "@/lib/security/rules/threshold";
import { responseRuleAsRule, ruleAsResponseView, ruleForDecision } from "@/lib/security/rules/threshold-map";

const ENV = { databaseConfigId: "db_a", projectId: "proj_a", organisationId: "org_a" };
const BASE: ResponseRuleInput = { name: "Scanners", enabled: true, mode: "enforce", trigger: "path_scan", groupBy: "client_ip", threshold: 30, windowSeconds: 60, action: "block", blockTtlMinutes: 60, cooldownMinutes: 15, requireApproval: false, filter: [] };

/** What the engine built from a row before (engine.ts, until this change). */
const legacyDecision = (id: string, { enabled: _enabled, ...r }: ResponseRuleInput): RuleForDecision => ({ id, ...r, mode: r.mode === "enforce" ? "enforce" : "monitor", filter: r.filter ?? [] });

beforeEach(() => {
	resetDb();
	delete process.env.SHIELD360_THRESHOLD_RULES_SOURCE;
});

describe("the move keeps every field the evaluator reads", () => {
	const cases: ResponseRuleInput[] = [];
	for (const trigger of RESPONSE_TRIGGERS) {
		for (const groupBy of TRIGGER_GROUPS[trigger]) {
			for (const action of groupBy === "client_ip" ? (["alert", "challenge", "block"] as const) : (["alert"] as const)) {
				cases.push({ ...BASE, trigger, groupBy, action, mode: action === "challenge" ? "monitor" : "enforce", requireApproval: action === "block", threshold: 7.5, windowSeconds: 600, blockTtlMinutes: 10080, cooldownMinutes: 1, filter: trigger === "rasp_attacks" ? ["sql_injection"] : trigger === "waf_matches" ? ["xss", "sqli"] : [] });
			}
		}
	}

	it.each(cases.map((c) => [`${c.trigger}/${c.groupBy}/${c.action}`, c]))("%s", (_label, input) => {
		const c = input as ResponseRuleInput;
		const rule = responseRuleAsRule({ ...c, id: "cabc123", updatedAt: new Date("2026-11-01T00:00:00Z") });
		expect(rule).not.toBeNull();
		// The stored rule is valid as the rules engine reads it, and reads back the same.
		const parsed = parseRule(JSON.parse(JSON.stringify(rule)));
		expect(parsed.ok).toBe(true);
		const back = parsed.ok ? parsed.rule : (rule as SecurityRule);
		expect(isThresholdRule(back)).toBe(true);
		const { aiJudge, ...decision } = ruleForDecision(back as SecurityRule & { trigger: NonNullable<SecurityRule["trigger"]> });
		expect(aiJudge).toBe(true);
		expect(decision).toEqual({ ...legacyDecision("cabc123", c), filter: [...c.filter].sort() });
		// And the compatibility read gives the old shape back.
		expect(ruleAsResponseView(back as never, null, null)).toMatchObject({ ...c, filter: [...c.filter].sort(), id: "cabc123" });
	});

	it("the AI judge is asked exactly when it was before, unless a rule opts out", () => {
		const settings = { aiAutoBlock: true, aiActions: ["block" as const] };
		const row = { target: "203.0.113.7", metrics: {}, summary: {}, labels: {} };
		const rule = ruleForDecision(responseRuleAsRule({ ...BASE, id: "c1", updatedAt: new Date() }) as never);
		expect(wantsJudge({ rule: legacyDecision("c1", BASE), row, observed: 40 }, settings)).toBe(true);
		expect(wantsJudge({ rule, row, observed: 40 }, settings)).toBe(true);
		expect(wantsJudge({ rule: { ...rule, aiJudge: false }, row, observed: 40 }, settings)).toBe(false);
	});
});

describe("the rule model", () => {
	it("a rule set saved before keeps its hash: every-time rules store no trigger", () => {
		const raw = { id: "r1", name: "Block SQLi", threat: { kind: "attack", category: "sql_injection" }, action: { type: "block" } };
		const plain = parseRuleSet({ rules: [raw] });
		const explicit = parseRuleSet({ rules: [{ ...raw, trigger: { kind: "every_time" } }] });
		expect(plain.ok && explicit.ok).toBe(true);
		if (!plain.ok || !explicit.ok) return;
		expect("trigger" in ruleContent(explicit.set.rules[0])).toBe(false);
		expect(ruleSetHash(explicit.set)).toBe(ruleSetHash(plain.set));
	});

	it("refuses a threshold out of the response rules' limits", () => {
		const t = { kind: "threshold", measure: "request_rate", per: "client_ip", count: 600 };
		const rule = (trigger: Record<string, unknown>, action = "challenge") => parseRule({ id: "r1", name: "Rate", trigger, action: { type: action } });
		expect(rule(t).ok).toBe(true);
		for (const bad of [{ count: 0 }, { windowSeconds: 10 }, { windowSeconds: 601 }, { durationMinutes: 0 }, { cooldownMinutes: 1441 }, { per: "agent_key" }, { measure: "nope" }, { filter: ["xss"] }, { mode: "on" }, { aiJudge: "yes" }]) {
			expect(rule({ ...t, ...bad })).toMatchObject({ ok: false, problem: "trigger" });
		}
		expect(rule(t, "allow")).toMatchObject({ ok: false, problem: "action_threat" });
		expect(rule({ ...t, per: "asn" }, "block")).toMatchObject({ ok: false, problem: "action_threat" });
		expect(rule({ ...t, per: "asn" }, "alert").ok).toBe(true);
		expect(parseRule({ id: "r1", name: "Rate", trigger: t, threat: { kind: "any_attack" }, action: { type: "block" } })).toMatchObject({ ok: false, problem: "trigger_scope" });
		expect(parseRule({ id: "r1", name: "Rate", trigger: t, source: { kind: "cidr", cidrs: ["203.0.113.0/24"] }, action: { type: "block" } })).toMatchObject({ ok: false, problem: "trigger_scope" });
		const many = Array.from({ length: 51 }, (_, i) => ({ id: `t${i}`, name: "Rate", trigger: t, action: { type: "alert" } }));
		expect(parseRuleSet({ rules: many })).toMatchObject({ ok: false, problem: "too_many" });
	});

	it("never reaches a layer: evaluate and the guardrails skip it", () => {
		const parsed = parseRule({ id: "r1", name: "Rate", trigger: { kind: "threshold", measure: "request_rate", per: "client_ip", count: 600 }, action: { type: "block" } });
		if (!parsed.ok) throw new Error("rule");
		const sample = { ip: "203.0.113.7", path: "/", method: "GET", app: "a" } as never;
		expect(evaluate([parsed.rule], sample)).toEqual({ rule: null, action: "none" });
		// An every-time "block every request" would be refused as too broad; the threshold rule is not.
		expect(checkGuardrails({ rules: [parsed.rule], groups: { packs: {}, crawlerVerify: null } }, new Set(), null)).toBeNull();
	});
});

describe("row status", () => {
	it("enforced with Edge, not installed without it, report only in monitor mode; an alert needs no Edge", () => {
		const of = (mode: "monitor" | "enforce", action: "block" | "alert") => {
			const r = parseRule({ id: "r1", name: "Rate", trigger: { kind: "threshold", measure: "request_rate", per: "client_ip", count: 600, mode }, action: { type: action } });
			if (!r.ok) throw new Error("rule");
			return r.rule;
		};
		const edge = { edgeInstances: 1, raspKnown: true };
		const none = { edgeInstances: 0, raspKnown: true };
		expect(ruleStatus(of("enforce", "block"), undefined, null, edge)).toEqual({ status: "enforced", needs: [] });
		expect(ruleStatus(of("enforce", "block"), undefined, null, none)).toEqual({ status: "not_installed", needs: ["edge"] });
		expect(ruleStatus(of("monitor", "block"), undefined, null, edge)).toEqual({ status: "report_only", needs: [] });
		expect(ruleStatus(of("enforce", "alert"), undefined, null, none)).toEqual({ status: "enforced", needs: [] });
	});
});

describe("the move", () => {
	const addRow = (over: Partial<ResponseRuleInput> = {}) => mockDb.responseRule.create({ data: { ...ENV, ...BASE, ...over } });
	const versions = () => mockDb.securityRuleSetVersion.rows as any[];

	it("keeps ids, appends after the rules already there, stamps the rows, and runs once", async () => {
		await mockDb.securityRuleSetVersion.create({ data: { databaseConfigId: "db_a", version: 1, rules: { rules: [{ id: "sqli", name: "Block SQLi", threat: { kind: "attack", category: "sql_injection" }, action: { type: "block" } }] }, appRoutes: {}, hash: "h1" } });
		const a = await addRow();
		const b = await addRow({ name: "Agent tokens", trigger: "ai_tokens", groupBy: "agent_key", action: "alert", threshold: 500000 });
		expect(await importResponseRules("db_a", null)).toEqual({ imported: 2, skipped: 0 });
		expect(versions()).toHaveLength(2);
		const v = versions()[1];
		expect(v).toMatchObject({ version: 2, change: "imported", source: "import", hasThreshold: true });
		expect(v.rules.rules.map((r: any) => r.id)).toEqual(["sqli", a.id, b.id]);
		expect(mockDb.responseRule.rows.every((r: any) => r.importedAt instanceof Date)).toBe(true);
		expect(await importResponseRules("db_a", null)).toEqual({ imported: 0, skipped: 0 });
		expect(versions()).toHaveLength(2);
	});

	it("after the move the evaluator reads the rule set, not the old table", async () => {
		const a = await addRow();
		await importResponseRules("db_a", null);
		// The old table is read-only now: a stray change there changes nothing.
		await mockDb.responseRule.updateMany({ where: { id: a.id }, data: { threshold: 9999 } });
		expect((await readThresholdRules("db_a")).map((r) => [r.id, r.threshold])).toEqual([[a.id, 30]]);
		// The rollback flag reads the old table again.
		process.env.SHIELD360_THRESHOLD_RULES_SOURCE = "legacy";
		expect((await readThresholdRules("db_a")).map((r) => [r.id, r.threshold])).toEqual([[a.id, 9999]]);
		expect(await importResponseRules("db_a", null)).toEqual({ imported: 0, skipped: 0 });
	});

	it("a row changed under the rollback flag replaces its rule in place once moved again", async () => {
		const a = await addRow();
		await importResponseRules("db_a", null);
		await mockDb.responseRule.updateMany({ where: { id: a.id }, data: { threshold: 45, importedAt: null } });
		expect(await importResponseRules("db_a", null)).toEqual({ imported: 1, skipped: 0 });
		const rules = versions().at(-1).rules.rules;
		expect(rules).toHaveLength(1);
		expect(rules[0]).toMatchObject({ id: a.id, trigger: { count: 45 } });
	});

	it("disabled rules move too but are not evaluated", async () => {
		await addRow({ enabled: false });
		await importResponseRules("db_a", null);
		expect(versions()[0].hasThreshold).toBe(false);
		expect(await readThresholdRules("db_a")).toEqual([]);
	});
});
