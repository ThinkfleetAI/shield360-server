/**
 * @jest-environment node
 *
 * SHIELD: agent containment — the `contain` action is accepted only where a
 * match names one gateway agent; a match resolves to exactly one agent of the
 * rule's own tenant or nothing is killed (and the alert says why); the rule
 * acts with the authority of whoever last saved it, only while they still hold
 * the kill switch's permission; a group in its cooldown and an agent already
 * killed are left alone; and a run that would kill more than the cap kills
 * none and raises a critical alert instead.
 */

type Row = Record<string, any>;

function fakeDb() {
	const states: Row[] = [];
	return {
		states,
		detectionGroupState: {
			findMany: jest.fn(async ({ where }: Row) => states.filter((s) => s.ruleId === where.ruleId && where.groupKey.in.includes(s.groupKey))),
			upsert: jest.fn(async ({ where, create, update }: Row) => {
				const { ruleId, groupKey } = where.ruleId_groupKey;
				const row = states.find((s) => s.ruleId === ruleId && s.groupKey === groupKey);
				if (row) return Object.assign(row, update);
				states.push({ ...create });
				return create;
			}),
		},
		agentIdentity: { findMany: jest.fn() },
	};
}

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/lib/platform/common", () => ({
	dataCollector: jest.fn(async () => ({ data: [], err: null })),
	connectorDataCollector: jest.fn(async () => ({ data: [], err: null })),
	intelligenceDataCollector: jest.fn(async () => ({ data: [], err: null })),
}));
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn(async () => undefined) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { parseActions, parseRuleInput } from "@/lib/platform/detections/parse";
import { runRule, groupHash, type DetectionRunDeps, type RunRule } from "@/lib/platform/detections/run";
import { CONTAIN_HELD_ALERT_KIND, MAX_CONTAINED_PER_RULE_RUN, liveContainDeps, planContainment, type ContainDeps } from "@/lib/platform/detections/contain";
import { tenantWhere } from "@/lib/platform/detections/query";
import { signalByKey, AGENT_IDENTITY_SIGNALS } from "@/lib/platform/detections/signals";
import { isContainable, type DetectionDefinition } from "@/lib/platform/detections/types";
import type { DetectionReader } from "@/lib/platform/detections/evaluate";

const NOW = new Date("2026-10-28T12:00:00.000Z");

const GATEWAY_DEF = {
	kind: "threshold",
	signal: "gateway_tool_calls",
	filters: [{ field: "outcome", operator: "equals", value: "denied" }],
	aggregate: { fn: "count" },
	groupBy: "agent",
	comparator: "gte",
	value: 10,
	windowMinutes: 15,
};
const CONTAIN = { alert: true, risk: { enabled: false, category: "other" }, investigate: false, contain: true };

function rule(over: Partial<RunRule> = {}): RunRule {
	return {
		id: "rule1",
		organisationId: "org_a",
		projectId: "proj_a",
		databaseConfigId: "cfg_a",
		name: "Denied again and again",
		kind: "threshold",
		severity: "critical",
		definition: GATEWAY_DEF,
		actions: CONTAIN,
		cooldownMinutes: 60,
		scheduleMinutes: 5,
		version: 3,
		nextRunAt: null,
		createdByUserId: "user_creator",
		updatedByUserId: "user_admin",
		...over,
	};
}

/** Agents of each tenant; `killed` ones already have their switch pulled. */
const AGENTS: Record<string, { id: string; killed: boolean }[]> = {
	cfg_a: [
		{ id: "agent_a1", killed: false },
		{ id: "agent_a2", killed: false },
		{ id: "agent_dead", killed: true },
	],
	cfg_b: [{ id: "agent_b1", killed: false }],
};

type MockContain = { [K in keyof ContainDeps]: jest.Mock };

function containDeps(over: Partial<ContainDeps> = {}): MockContain {
	return {
		findAgents: jest.fn(async (tenantId: string, ids: string[]) => (AGENTS[tenantId] || []).filter((a) => ids.includes(a.id))),
		mayContain: jest.fn(async () => true),
		kill: jest.fn(async () => ({ revoked: { grants: 2, dataAuthorizations: 1, mandates: 0 } })),
		audit: jest.fn(async () => undefined),
		...over,
	} as unknown as MockContain;
}

function deps(groups: string[], contain: MockContain = containDeps()) {
	const reader: DetectionReader = {
		query: jest.fn(async () => groups.map((g) => ({ g, b: 0, v: 12, n: 12, first_ms: NOW.getTime() - 600_000, last_ms: NOW.getTime() - 60_000 }))),
		events: jest.fn(async () => []),
		prices: jest.fn(async () => []),
	};
	return { reader, emit: jest.fn(async () => undefined), risk: jest.fn(async () => undefined), clock: () => 0, contain } as unknown as DetectionRunDeps & { emit: jest.Mock; contain: MockContain };
}

const alerts = (d: { emit: jest.Mock }) => d.emit.mock.calls.map((c) => c[0]).filter((a) => a.kind === "detection.match");

beforeEach(() => {
	jest.clearAllMocks();
	mockHolder.db = fakeDb();
});

describe("parsing the contain action", () => {
	it("is off unless asked for, so stored rules read as before", () => {
		expect(parseActions(undefined)[1]).not.toHaveProperty("contain");
		expect(parseActions({ alert: true })[1]).not.toHaveProperty("contain");
		expect(parseActions({ contain: false })[1]).not.toHaveProperty("contain");
		expect(parseActions({ contain: true })[1]).toMatchObject({ contain: true });
	});

	it("refuses anything but a boolean", () => {
		for (const contain of ["yes", 1, null, {}]) {
			expect(parseActions({ contain })[0]).toEqual({ code: "bad_actions", path: "actions.contain" });
		}
	});

	it("is accepted only where a match names one gateway agent", () => {
		const ok = (definition: unknown) => parseRuleInput({ name: "R", definition, actions: { contain: true } });
		expect(ok(GATEWAY_DEF)[0]).toBeNull();
		expect(ok({ ...GATEWAY_DEF, groupBy: "tool" })[0]).toEqual({ code: "contain_unsupported", path: "actions.contain" });
		expect(ok({ ...GATEWAY_DEF, groupBy: null })[0]?.code).toBe("contain_unsupported");
		// Coding-agent traces and guard decisions name a client many people run, not one enrolled agent.
		expect(ok({ ...GATEWAY_DEF, signal: "agent_tool_calls", filters: [] })[0]?.code).toBe("contain_unsupported");
		expect(ok({ ...GATEWAY_DEF, signal: "injection_detections", filters: [] })[0]?.code).toBe("contain_unsupported");
		const sequence = { kind: "sequence", subject: "agent", first: { signal: "gateway_tool_calls" }, then: { signal: "gateway_tool_calls" }, withinMinutes: 10, windowMinutes: 30 };
		expect(ok(sequence)[0]).toBeNull();
		expect(ok({ ...sequence, then: { signal: "injection_detections" } })[0]?.code).toBe("contain_unsupported");
		expect(ok({ kind: "first_seen", signal: "gateway_tool_calls", field: "tool", groupBy: "agent", lookbackDays: 30, windowMinutes: 60 })[0]).toBeNull();
		expect(ok({ kind: "absence", signal: "gateway_tool_calls", groupBy: "agent", silentMinutes: 60, expectedDays: 2 })[0]?.code).toBe("contain_unsupported");
	});

	it("is refused when a PATCH moves a containing rule onto a signal that names no agent", () => {
		const [, base] = parseRuleInput({ name: "R", definition: GATEWAY_DEF, actions: { contain: true } });
		expect(parseRuleInput({ definition: { ...GATEWAY_DEF, groupBy: "tool" } }, base!)[0]?.code).toBe("contain_unsupported");
		expect(parseRuleInput({ name: "Renamed" }, base!)[0]).toBeNull();
	});

	it("reads the gateway signal by its tenant, grouped by agent identity id", () => {
		const signal = signalByKey("gateway_tool_calls")!;
		expect(signal).toMatchObject({ tenancy: "column", table: "shield360_agent_tool_calls", agentIdentity: true });
		expect(signal.dimensions.agent).toBe("agent_id");
		// Search text and errors can carry what an agent looked for: never fields.
		expect(Object.keys(signal.fields)).not.toEqual(expect.arrayContaining(["query"]));
		expect(Object.keys(signal.fields)).not.toContain("error");
		expect(AGENT_IDENTITY_SIGNALS).toEqual(new Set(["gateway_tool_calls"]));
		expect(isContainable(GATEWAY_DEF as DetectionDefinition, AGENT_IDENTITY_SIGNALS)).toBe(true);
		expect(tenantWhere(signal, "cfg_a").join(" ")).toContain("cfg_a");
	});
});

describe("resolving a match to an agent", () => {
	const match = (parts: { dimension: string; value: string }[], groupKey = "g") => ({ groupKey, parts, value: 12, count: 12, firstAt: null, lastAt: null, windowStart: "", windowEnd: "" }) as never;

	it("resolves one agent of the rule's tenant", async () => {
		const c = containDeps();
		const plan = await planContainment(rule(), GATEWAY_DEF as never, [match([{ dimension: "agent", value: "agent_a1" }])], c);
		expect(plan.outcomes.get("g")).toMatchObject({ status: "contained", agentId: "agent_a1", pending: true });
		expect(c.findAgents).toHaveBeenCalledWith("cfg_a", ["agent_a1"]);
	});

	it("skips a match naming no agent, more than one, or one that is not there", async () => {
		const plan = await planContainment(
			rule(),
			GATEWAY_DEF as never,
			[
				match([], "none"),
				match(
					[
						{ dimension: "agent", value: "agent_a1" },
						{ dimension: "agent", value: "agent_a2" },
					],
					"many"
				),
				match([{ dimension: "agent", value: "agent_gone" }], "gone"),
				match([{ dimension: "agent", value: "not an id; drop" }], "bad"),
			],
			containDeps()
		);
		expect(plan.outcomes.get("none")).toEqual({ status: "skipped", reason: "no_agent" });
		expect(plan.outcomes.get("many")).toEqual({ status: "skipped", reason: "ambiguous" });
		expect(plan.outcomes.get("gone")).toEqual({ status: "skipped", reason: "not_found" });
		expect(plan.outcomes.get("bad")).toEqual({ status: "skipped", reason: "not_found" });
		expect(plan.toKill).toBe(0);
	});

	it("never finds another tenant's agent", async () => {
		const c = containDeps();
		const plan = await planContainment(rule(), GATEWAY_DEF as never, [match([{ dimension: "agent", value: "agent_b1" }])], c);
		expect(plan.outcomes.get("g")).toEqual({ status: "skipped", reason: "not_found" });
		expect(c.findAgents).toHaveBeenCalledWith("cfg_a", ["agent_b1"]);
	});

	it("looks agents up by tenant as well as id", async () => {
		const db = fakeDb();
		mockHolder.db = db;
		db.agentIdentity.findMany.mockResolvedValue([{ id: "agent_a1", authorizationProfile: { killedAt: NOW } }]);
		expect(await liveContainDeps.findAgents("cfg_a", ["agent_a1"])).toEqual([{ id: "agent_a1", killed: true }]);
		expect(db.agentIdentity.findMany.mock.calls[0][0].where).toEqual({ databaseConfigId: "cfg_a", id: { in: ["agent_a1"] } });
	});
});

describe("running a containing rule", () => {
	it("kills the matched agent as the person who last saved the rule, and says so on the alert and in the audit log", async () => {
		const d = deps(["agent_a1"]);
		const outcome = await runRule(rule(), NOW, d, { alerts: 0 });
		expect(outcome.contained).toBe(1);
		expect(d.contain.mayContain).toHaveBeenCalledWith("user_admin", "cfg_a");
		expect(d.contain.kill).toHaveBeenCalledWith("cfg_a", "agent_a1", "user_admin", 'Contained automatically by detection rule "Denied again and again" (version 3).');
		expect(alerts(d)[0].attributes).toMatchObject({ subjectType: "agent", subject: "agent_a1", containment: "contained" });
		const [record, actor] = d.contain.audit.mock.calls[0] as unknown as [Row, Row];
		expect(record).toMatchObject({ action: "detection-rule.contain", outcome: "success", targetType: "agent_identity", targetId: "agent_a1" });
		expect(record.metadata).toMatchObject({ tenantId: "cfg_a", ruleId: "rule1", ruleVersion: 3, authorisedBy: "user_admin", grants: 2 });
		expect(actor).toMatchObject({ actorType: "system", actorId: "rule1", organisationId: "org_a", databaseConfigId: "cfg_a" });
	});

	it("falls back to the rule's creator when nobody has saved it since", async () => {
		const d = deps(["agent_a1"]);
		await runRule(rule({ updatedByUserId: null }), NOW, d, { alerts: 0 });
		expect(d.contain.kill.mock.calls[0][2]).toBe("user_creator");
	});

	it("kills nothing, and still alerts, when that person can no longer pull kill switches", async () => {
		const d = deps(["agent_a1"], containDeps({ mayContain: jest.fn(async () => false) }));
		await runRule(rule(), NOW, d, { alerts: 0 });
		expect(d.contain.kill).not.toHaveBeenCalled();
		expect(alerts(d)[0].attributes).toMatchObject({ containment: "skipped", containmentReason: "authority_lapsed" });
	});

	it("kills nothing, and still alerts, for an agent of another tenant", async () => {
		const d = deps(["agent_b1"]);
		await runRule(rule(), NOW, d, { alerts: 0 });
		expect(d.contain.kill).not.toHaveBeenCalled();
		expect(alerts(d)[0].attributes).toMatchObject({ containment: "skipped", containmentReason: "not_found" });
	});

	it("alerts even when the rule's own alert is off", async () => {
		const d = deps(["agent_a1"]);
		await runRule(rule({ actions: { ...CONTAIN, alert: false } }), NOW, d, { alerts: 0 });
		expect(alerts(d)).toHaveLength(1);
	});

	it("leaves an agent already killed as it is", async () => {
		const d = deps(["agent_dead"]);
		const outcome = await runRule(rule(), NOW, d, { alerts: 0 });
		expect(d.contain.kill).not.toHaveBeenCalled();
		expect(outcome.contained).toBe(0);
		expect(alerts(d)[0].attributes).toMatchObject({ containment: "already_contained" });
	});

	it("does not act on a group in its cooldown, and acts again once it is over", async () => {
		const db = fakeDb();
		mockHolder.db = db;
		db.states.push({ ruleId: "rule1", groupKey: groupHash("rule1", "agent_a1"), lastMatchAt: new Date(NOW.getTime() - 30 * 60_000) });
		const d = deps(["agent_a1"]);
		const outcome = await runRule(rule(), NOW, d, { alerts: 0 });
		expect(outcome.suppressed).toBe(1);
		expect(d.contain.kill).not.toHaveBeenCalled();
		expect(d.emit).not.toHaveBeenCalled();
		const later = new Date(NOW.getTime() + 31 * 60_000);
		await runRule(rule(), later, d, { alerts: 0 });
		expect(d.contain.kill).toHaveBeenCalledTimes(1);
	});

	it("records a kill that failed and goes on", async () => {
		const d = deps(["agent_a1", "agent_a2"], containDeps({ kill: jest.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValue({ revoked: { grants: 0, dataAuthorizations: 0, mandates: 0 } }) }));
		const outcome = await runRule(rule(), NOW, d, { alerts: 0 });
		expect(outcome.contained).toBe(1);
		expect(alerts(d).map((a) => a.attributes.containment).sort()).toEqual(["contained", "failed"]);
		expect(d.contain.audit.mock.calls.map((c) => (c[0] as Row).outcome).sort()).toEqual(["failed", "success"]);
	});

	it("does nothing to agents for a rule without the action", async () => {
		const d = deps(["agent_a1"]);
		await runRule(rule({ actions: { ...CONTAIN, contain: undefined } }), NOW, d, { alerts: 0 });
		expect(d.contain.findAgents).not.toHaveBeenCalled();
		expect(d.contain.kill).not.toHaveBeenCalled();
		expect(alerts(d)[0].attributes).not.toHaveProperty("containment");
	});

	it("skips a stored containing rule whose signal can no longer name an agent", async () => {
		const d = deps(["claude-code"]);
		await runRule(rule({ definition: { ...GATEWAY_DEF, signal: "injection_detections", filters: [] } }), NOW, d, { alerts: 0 });
		expect(d.contain.kill).not.toHaveBeenCalled();
		expect(alerts(d)[0].attributes).toMatchObject({ containment: "skipped", containmentReason: "unsupported" });
	});
});

describe("the per-run cap", () => {
	const many = (n: number) => Array.from({ length: n }, (_, i) => `agent_x${i}`);
	const fleet = () => containDeps({ findAgents: jest.fn(async (_t: string, ids: string[]) => ids.map((id) => ({ id, killed: false }))) });

	it("contains up to the cap", async () => {
		const d = deps(many(MAX_CONTAINED_PER_RULE_RUN), fleet());
		const outcome = await runRule(rule(), NOW, d, { alerts: 0 });
		expect(outcome.contained).toBe(MAX_CONTAINED_PER_RULE_RUN);
	});

	it("kills none and raises a critical alert when a run would kill more", async () => {
		const d = deps(many(MAX_CONTAINED_PER_RULE_RUN + 5), fleet());
		const outcome = await runRule(rule(), NOW, d, { alerts: 0 });
		expect(d.contain.kill).not.toHaveBeenCalled();
		expect(outcome.contained).toBe(0);
		const held = d.emit.mock.calls.map((c) => c[0]).filter((a) => a.kind === CONTAIN_HELD_ALERT_KIND);
		expect(held).toHaveLength(1);
		expect(held[0]).toMatchObject({ severity: "critical", databaseConfigId: "cfg_a", attributes: { ruleId: "rule1", agents: MAX_CONTAINED_PER_RULE_RUN + 5, cap: MAX_CONTAINED_PER_RULE_RUN } });
		expect(alerts(d).every((a) => a.attributes.containment === "held")).toBe(true);
		expect(d.contain.audit.mock.calls.map((c) => (c[0] as Row).action)).toEqual(["detection-rule.contain_held"]);
	});

	it("counts only the agents it would kill, not those already killed", async () => {
		const ids = many(MAX_CONTAINED_PER_RULE_RUN);
		const c = containDeps({ findAgents: jest.fn(async (_t: string, wanted: string[]) => wanted.map((id) => ({ id, killed: !ids.includes(id) }))) });
		const matches = [...ids, "agent_dead1", "agent_dead2"].map((id) => ({ groupKey: id, parts: [{ dimension: "agent", value: id }], value: 1, count: 1, firstAt: null, lastAt: null, windowStart: "", windowEnd: "" })) as never[];
		const plan = await planContainment(rule(), GATEWAY_DEF as never, matches, c);
		expect(plan).toMatchObject({ held: false, toKill: MAX_CONTAINED_PER_RULE_RUN });
		expect(plan.outcomes.get("agent_dead1")).toMatchObject({ status: "already_contained" });
	});
});
