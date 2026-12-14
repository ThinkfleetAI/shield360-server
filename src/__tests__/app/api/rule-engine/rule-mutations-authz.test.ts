import { routeContext } from "@/lib/next/route-params";
/**
 * @jest-environment node
 *
 * Rule-engine mutations need `rule_engine.configure`. Before this, only the
 * conditions route asked for it: any signed-in member of the project could
 * create, change or delete rules and their entity bindings.
 */
import { readFileSync } from "fs";
import { join } from "path";

const mockCurrentPrincipal = jest.fn();

jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: (...args: unknown[]) => mockCurrentPrincipal(...args),
}));
jest.mock("@/lib/audit/route", () => ({ withAudit: (handler: unknown) => handler }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/posthog", () => ({ __esModule: true, default: { fireEvent: jest.fn() } }));
jest.mock("@/lib/platform/rule-engine/source", () => ({
	resolveRuleEngineDatabaseConfigId: jest.fn().mockResolvedValue("db-1"),
}));
jest.mock("@/lib/platform/evaluation/sync-rule-entities", () => ({
	addRuleToEvaluationType: jest.fn(),
	removeRuleFromEvaluationType: jest.fn(),
}));
jest.mock("@/lib/platform/rule-engine", () => ({
	getRules: jest.fn().mockResolvedValue({ data: [] }),
	getRuleById: jest.fn().mockResolvedValue({ data: {} }),
	createRule: jest.fn().mockResolvedValue({ id: "rule-1" }),
	updateRule: jest.fn().mockResolvedValue({ id: "rule-1" }),
	deleteRule: jest.fn().mockResolvedValue([null, { id: "rule-1" }]),
	addConditionGroupsToRule: jest.fn().mockResolvedValue({ id: "rule-1" }),
	getRuleEntities: jest.fn().mockResolvedValue({ data: [] }),
	addRuleEntity: jest.fn().mockResolvedValue({ id: "entity-1" }),
	deleteRuleEntity: jest.fn().mockResolvedValue([null, { id: "entity-1" }]),
}));

import * as ruleEngine from "@/lib/platform/rule-engine";
import { POST as createRule } from "@/app/api/rule-engine/rules/route";
import {
	PUT as updateRule,
	DELETE as deleteRule,
} from "@/app/api/rule-engine/rules/[id]/route";
import { POST as addConditions } from "@/app/api/rule-engine/rules/[id]/conditions/route";
import {
	POST as addEntity,
	DELETE as deleteEntity,
} from "@/app/api/rule-engine/entities/route";

const principal = (permissions: string[]) => ({
	userId: "user-1",
	organisationId: "org-1",
	permissions,
});

const jsonRequest = (method: string, body: string) =>
	new Request("http://localhost/api/rule-engine/rules", {
		method,
		headers: { "Content-Type": "application/json" },
		body,
	});

const ctx = { params: { id: "rule-1" } };

const mutations: Array<[string, () => Promise<Response>]> = [
	["create rule", () => createRule(jsonRequest("POST", '{"name":"r"}'))],
	["update rule", () => updateRule(jsonRequest("PUT", '{"name":"r"}'), routeContext(ctx))],
	["delete rule", () => deleteRule(new Request("http://localhost/x", { method: "DELETE" }), routeContext(ctx))],
	["add conditions", () => addConditions(jsonRequest("POST", '{"condition_groups":[]}'), routeContext(ctx))],
	["add entity", () => addEntity(jsonRequest("POST", '{"rule_id":"rule-1"}'))],
	["delete entity", () => deleteEntity(new Request("http://localhost/x?id=entity-1", { method: "DELETE" }))],
];

beforeEach(() => {
	jest.clearAllMocks();
});

describe("rule-engine mutations", () => {
	it.each(mutations)("%s refuses a caller without rule_engine.configure", async (_name, call) => {
		mockCurrentPrincipal.mockResolvedValue(principal(["evaluation.read", "evaluation.run"]));
		const response = await call();
		expect(response.status).toBe(403);
		for (const fn of [
			ruleEngine.createRule,
			ruleEngine.updateRule,
			ruleEngine.deleteRule,
			ruleEngine.addConditionGroupsToRule,
			ruleEngine.addRuleEntity,
			ruleEngine.deleteRuleEntity,
		]) {
			expect(fn).not.toHaveBeenCalled();
		}
	});

	it.each(mutations)("%s refuses an anonymous caller", async (_name, call) => {
		mockCurrentPrincipal.mockResolvedValue(null);
		expect((await call()).status).toBe(401);
	});

	it.each(mutations)("%s runs for a caller with rule_engine.configure", async (_name, call) => {
		mockCurrentPrincipal.mockResolvedValue(principal(["rule_engine.configure"]));
		expect((await call()).status).toBe(200);
	});

	it.each([
		["create rule", () => createRule(jsonRequest("POST", "{not json"))],
		["update rule", () => updateRule(jsonRequest("PUT", "{not json"), routeContext(ctx))],
		["add conditions", () => addConditions(jsonRequest("POST", "{not json"), routeContext(ctx))],
		["add entity", () => addEntity(jsonRequest("POST", "{not json"))],
	])("%s answers malformed JSON with 400", async (_name, call) => {
		mockCurrentPrincipal.mockResolvedValue(principal(["rule_engine.configure"]));
		expect((await call()).status).toBe(400);
	});

	it("wraps every mutation export in the rule-engine routes with audit and access", () => {
		const root = join(__dirname, "../../../../app/api/rule-engine");
		for (const rel of ["rules/route.ts", "rules/[id]/route.ts", "rules/[id]/conditions/route.ts", "entities/route.ts"]) {
			const source = readFileSync(join(root, rel), "utf8");
			expect(source).not.toMatch(/export async function (POST|PUT|PATCH|DELETE)\b/);
			expect(source).not.toMatch(/"[a-z_]+:[a-z_]+"/);
			for (const match of Array.from(source.matchAll(/export const (POST|PUT|PATCH|DELETE) = (.*)/g))) {
				// SHIELD: Next.js 15/16 — withResolvedParams only awaits params, outside the wrappers.
				expect(match[2]).toMatch(/^(withResolvedParams\()?withAudit\(withRouteAccess\("rule_engine\.configure"/);
			}
		}
	});
});
