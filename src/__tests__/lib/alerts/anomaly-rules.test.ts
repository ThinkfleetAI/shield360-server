/**
 * @jest-environment node
 *
 * SHIELD: anomaly rules and composite triggers — parameters (auto-actions off
 * by default, https runbooks only, the containing user never taken from a
 * request), readings bound to the rule's organization, environment and
 * project, AND/OR semantics, and auto-actions: an incident opened once, and
 * containment only as someone who still may contain agents.
 */
const mockPrisma = {
	behaviorFinding: { count: jest.fn(), findFirst: jest.fn() },
	alertRule: { findMany: jest.fn(), count: jest.fn(), create: jest.fn() },
	alertChannel: { count: jest.fn(async () => 0) },
	alertEvent: { findMany: jest.fn() },
	incidentAlert: { findFirst: jest.fn(), createMany: jest.fn() },
	incident: { findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
	incidentEvent: { create: jest.fn() },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/platform/detections/contain", () => ({
	liveContainDeps: { mayContain: jest.fn(), findAgents: jest.fn(), kill: jest.fn(async () => ({ revoked: { grants: 0, dataAuthorizations: 0, mandates: 0 } })) },
}));

import { autoActionsOf, parseAutoActions, readBehaviorAnomaly, readComposite } from "@/lib/alerts/rules/anomaly";
import { runAutoActions } from "@/lib/alerts/rules/auto-actions";
import { parseRuleParams } from "@/lib/alerts/rules/types";
import { liveContainDeps } from "@/lib/platform/detections/contain";
import { writeAuditEvent } from "@/lib/audit/record";
import { createRule } from "@/lib/alerts/service";

const NOW = new Date("2026-11-03T12:00:00Z");
const mocked = (fn: unknown) => fn as jest.Mock;
beforeEach(() => jest.clearAllMocks());

describe("parameters", () => {
	it("defaults auto-actions to off and refuses unknown or unsafe ones", () => {
		const [err, p] = parseRuleParams("behavior_anomaly", {});
		expect(err).toBeNull();
		expect(p).toMatchObject({ findingKinds: ["*"], signals: ["*"], app: "", minSeverity: "warning", count: 1, autoActions: { openIncident: false, runbookUrl: null, containAgent: false } });
		expect(parseAutoActions({ runbookUrl: "http://wiki.example/runbook" })[0]).toBeTruthy();
		expect(parseAutoActions({ runbookUrl: "javascript:alert(1)" })[0]).toBeTruthy();
		expect(parseAutoActions({ webhook: "x" })[0]).toBeTruthy();
		expect(parseAutoActions({ containAgent: true, containByUserId: "attacker" })[1]).toEqual({ openIncident: false, runbookUrl: null, containAgent: true });
		expect(parseRuleParams("behavior_anomaly", { findingKinds: ["spike", "nope"] })[0]).toBeTruthy();
		expect(parseRuleParams("behavior_anomaly", { count: 0 })[0]).toBeTruthy();
	});

	it("needs 2 to 5 rules and AND or OR for a composite", () => {
		expect(parseRuleParams("composite", { op: "and", ruleIds: ["a"] })[0]).toBeTruthy();
		expect(parseRuleParams("composite", { op: "xor", ruleIds: ["a", "b"] })[0]).toBeTruthy();
		expect(parseRuleParams("composite", { op: "or", ruleIds: ["a", "b", "a"] })[1]).toMatchObject({ op: "or", ruleIds: ["a", "b"] });
		expect(parseRuleParams("composite", { op: "and", ruleIds: ["a", "b", "c", "d", "e", "f"] })[0]).toBeTruthy();
	});
});

describe("readings", () => {
	it("counts open recent findings of the rule's own environment that match", async () => {
		mocked(mockPrisma.behaviorFinding.count).mockResolvedValueOnce(2);
		mocked(mockPrisma.behaviorFinding.findFirst).mockResolvedValueOnce({ id: "f1", kind: "spike", signal: "error_rate", entity: "checkout", severity: "critical" });
		const params = { findingKinds: ["spike"], signals: ["*"], app: "checkout", minSeverity: "critical", count: 2, autoActions: { openIncident: false, runbookUrl: "https://wiki.example/rb", containAgent: false } };
		const r = await readBehaviorAnomaly({ organisationId: "org", databaseConfigId: "cfg", params }, NOW);
		const where = mocked(mockPrisma.behaviorFinding.count).mock.calls[0][0].where;
		expect(where).toMatchObject({ organisationId: "org", databaseConfigId: "cfg", status: "open", kind: { in: ["spike"] }, entity: "checkout", severity: { in: ["critical"] } });
		expect(where.lastSeenAt.gte).toEqual(new Date(NOW.getTime() - 30 * 60_000));
		expect(r).toMatchObject({ value: 2, breached: true, attributes: { app: "checkout", signal: "error_rate", findingKind: "spike", runbook: "https://wiki.example/rb" } });
	});

	const rule = { id: "comp", organisationId: "org", projectId: "proj" };
	const children = [
		{ id: "r1", name: "Errors" },
		{ id: "r2", name: "Latency" },
	];

	it("fires an AND only while every rule fires, and an OR while any does", async () => {
		mocked(mockPrisma.alertRule.findMany).mockResolvedValue(children);
		mocked(mockPrisma.alertEvent.findMany).mockResolvedValue([{ id: "a1", ruleId: "r1", attributes: { app: "checkout", agentId: "agent_1" } }]);
		const and = await readComposite({ ...rule, params: { op: "and", ruleIds: ["r1", "r2"], autoActions: {} } });
		expect(and).toMatchObject({ value: 1, breached: false });
		const or = await readComposite({ ...rule, params: { op: "or", ruleIds: ["r1", "r2"], autoActions: {} } });
		expect(or).toMatchObject({ value: 1, breached: true, attributes: { app: "checkout", agentId: "agent_1" } });
		expect(mocked(mockPrisma.alertRule.findMany).mock.calls[0][0].where).toMatchObject({ organisationId: "org", projectId: "proj", type: { not: "composite" } });
	});

	it("never fires an AND whose rule was deleted", async () => {
		mocked(mockPrisma.alertRule.findMany).mockResolvedValueOnce([children[0]]);
		mocked(mockPrisma.alertEvent.findMany).mockResolvedValueOnce([{ id: "a1", ruleId: "r1", attributes: {} }]);
		expect((await readComposite({ ...rule, params: { op: "and", ruleIds: ["r1", "r2"], autoActions: {} } })).breached).toBe(false);
	});
});

describe("auto-actions", () => {
	const rule = { id: "rule1", name: "Checkout anomalies", organisationId: "org", projectId: "proj", databaseConfigId: "cfg" };
	const alert = { id: "a1", organisationId: "org", projectId: "proj", title: "Spike", severity: "critical", attributes: { app: "checkout", agentId: "agent_1" } };

	it("does nothing when every action is off", async () => {
		expect(await runAutoActions(rule, autoActionsOf({}), alert, NOW)).toEqual([]);
	});

	it("opens an incident once, and leaves an alert a policy already grouped", async () => {
		mocked(mockPrisma.incidentAlert.findFirst).mockResolvedValueOnce(null);
		mocked(mockPrisma.incident.findUnique).mockResolvedValueOnce(null);
		mocked(mockPrisma.incident.create).mockResolvedValueOnce({ id: "inc1" });
		const out = await runAutoActions(rule, { openIncident: true, runbookUrl: null, containAgent: false }, alert, NOW);
		expect(out).toEqual([{ action: "open_incident", status: "done" }]);
		expect(mocked(mockPrisma.incident.create).mock.calls[0][0].data).toMatchObject({ organisationId: "org", projectId: "proj", policyId: null, groupKey: "r:rule1", service: "checkout" });
		mocked(mockPrisma.incidentAlert.findFirst).mockResolvedValueOnce({ incidentId: "inc0" });
		expect(await runAutoActions(rule, { openIncident: true, runbookUrl: null, containAgent: false }, alert, NOW)).toEqual([{ action: "open_incident", status: "skipped", reason: "in_incident" }]);
	});

	it("contains the named agent of the rule's environment only as someone who still may", async () => {
		const actions = { openIncident: false, runbookUrl: null, containAgent: true, containByUserId: "user_1" };
		mocked(liveContainDeps.mayContain).mockResolvedValueOnce(false);
		expect(await runAutoActions(rule, actions, alert, NOW)).toEqual([{ action: "contain_agent", status: "skipped", reason: "authority_lapsed" }]);
		expect(liveContainDeps.kill).not.toHaveBeenCalled();

		mocked(liveContainDeps.mayContain).mockResolvedValueOnce(true);
		mocked(liveContainDeps.findAgents).mockResolvedValueOnce([{ id: "agent_1", killed: false }]);
		expect(await runAutoActions(rule, actions, alert, NOW)).toEqual([{ action: "contain_agent", status: "done" }]);
		expect(liveContainDeps.findAgents).toHaveBeenCalledWith("cfg", ["agent_1"]);
		expect(mocked(liveContainDeps.kill).mock.calls[0].slice(0, 3)).toEqual(["cfg", "agent_1", "user_1"]);
		expect(mocked(writeAuditEvent).mock.calls.at(-1)?.[0]).toMatchObject({ action: "alert_rule.auto_action.contain_agent", outcome: "success" });

		mocked(liveContainDeps.mayContain).mockResolvedValueOnce(true);
		mocked(liveContainDeps.findAgents).mockResolvedValueOnce([]);
		expect(await runAutoActions(rule, actions, alert, NOW)).toEqual([{ action: "contain_agent", status: "skipped", reason: "not_found" }]);
		expect(await runAutoActions(rule, { ...actions, containByUserId: null }, alert, NOW)).toEqual([{ action: "contain_agent", status: "skipped", reason: "authority_lapsed" }]);
	});
});

describe("saving", () => {
	const scope = { organisationId: "org", projectId: "proj", databaseConfigId: "cfg", userId: "user_1", canManage: true };

	it("turns containment on only for someone who may contain agents, and records them", async () => {
		mocked(liveContainDeps.mayContain).mockResolvedValueOnce(false);
		await expect(createRule(scope, { name: "A", type: "behavior_anomaly", params: { autoActions: { containAgent: true } } })).rejects.toMatchObject({ status: 403 });
		expect(mockPrisma.alertRule.create).not.toHaveBeenCalled();

		mocked(liveContainDeps.mayContain).mockResolvedValueOnce(true);
		mocked(mockPrisma.alertRule.create).mockImplementationOnce(async ({ data }: any) => ({ id: "r9", ...data, createdAt: NOW, updatedAt: NOW, lastEvaluatedAt: null, lastValue: null, lastError: null, lastNotifiedAt: null, state: {}, transitions: [] }));
		await createRule(scope, { name: "A", type: "behavior_anomaly", params: { autoActions: { containAgent: true } } });
		expect(mocked(mockPrisma.alertRule.create).mock.calls[0][0].data.params.autoActions).toMatchObject({ containAgent: true, containByUserId: "user_1" });
		expect(liveContainDeps.mayContain).toHaveBeenLastCalledWith("user_1", "cfg");
	});

	it("refuses a composite naming another project's rule or a composite", async () => {
		mocked(mockPrisma.alertRule.count).mockResolvedValueOnce(1);
		await expect(createRule(scope, { name: "C", type: "composite", params: { op: "and", ruleIds: ["r1", "r2"] } })).rejects.toMatchObject({ status: 400 });
		expect(mocked(mockPrisma.alertRule.count).mock.calls.at(-1)?.[0].where).toMatchObject({ organisationId: "org", projectId: "proj", type: { not: "composite" } });
	});
});
