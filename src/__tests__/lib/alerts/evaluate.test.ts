/**
 * @jest-environment node
 *
 * The rule evaluator: every rule type reads its number and decides, a firing
 * rule raises one alert and resolves it when the condition clears, the
 * cooldown holds repeats back, and overlapping runs never evaluate a rule
 * twice.
 */
const { createAlertsDb } = require("../../fixtures/alerts-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { claimRule, cooledDown, evaluateRule, isDue, readRule, runRuleEvaluation } from "@/lib/alerts/rules/evaluate";
import type { MetricSources } from "@/lib/alerts/rules/metrics";
import { parseRuleInput, parseRuleParams } from "@/lib/alerts/rules/types";

const ORG = "org_a";
const NOW = new Date("2026-09-27T12:00:00Z");
const HOUR = 3_600_000;

let db: any;

function sources(over: Partial<MetricSources> = {}): MetricSources {
	return {
		spend: jest.fn(async () => 0),
		guardEvents: jest.fn(async () => ({ blocked: 0, redacted: 0 })),
		silentCollectors: jest.fn(async () => 0),
		inventory: jest.fn(async () => ({ tools: [], models: [] })),
		failedSignIns: jest.fn(async () => 0),
		gatewayDenied: jest.fn(async () => 0),
		evaluationFailures: jest.fn(async () => 0),
		...over,
	};
}

function addRule(over: Record<string, unknown> = {}) {
	const rule = {
		id: `rule_${db.alertRule.rows.length + 1}`,
		organisationId: ORG,
		projectId: "proj_a",
		databaseConfigId: "cfg_a",
		name: "Spend",
		type: "spend_over",
		params: { amount: 100, windowHours: 24 },
		severity: "warning",
		enabled: true,
		channelIds: ["chn_a"],
		cooldownMinutes: 60,
		quietHours: null,
		lastEvaluatedAt: null,
		lastValue: null,
		lastError: null,
		lastNotifiedAt: null,
		state: {},
		createdAt: NOW,
		updatedAt: NOW,
		...over,
	};
	db.alertRule.rows.push(rule);
	return rule;
}

const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);
const ruleRow = (id: string) => db.alertRule.rows.find((r: any) => r.id === id);

beforeEach(() => {
	db = mockHolder.db = createAlertsDb();
	db.project.rows.push({ id: "proj_a", organisationId: ORG, name: "A" }, { id: "proj_b", organisationId: ORG, name: "B" });
	db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a" }, { id: "cfg_b", projectId: "proj_b" });
	db.alertChannel.rows.push({ id: "chn_a", organisationId: ORG, type: "slack", enabled: true, config: {} });
});

describe("each rule type", () => {
	const read = (type: string, params: Record<string, unknown>, src: Partial<MetricSources>, state = {}) =>
		readRule({ type, params, organisationId: ORG, databaseConfigId: "cfg_a", state } as any, sources(src), NOW);

	it("spend_over: fires above the amount, read over the window", async () => {
		const spend = jest.fn(async () => 150);
		const r = await read("spend_over", { amount: 100, windowHours: 24 }, { spend });
		expect(r).toMatchObject({ breached: true, value: 150, link: "/costs" });
		expect(r.title).toContain("$150.00");
		expect(spend).toHaveBeenCalledWith("cfg_a", { start: new Date(NOW.getTime() - 24 * HOUR), end: NOW });
		expect((await read("spend_over", { amount: 100, windowHours: 24 }, { spend: async () => 100 })).breached).toBe(false);
	});

	it("spend_spike: compares with the period before, and ignores small spend", async () => {
		const spend = jest.fn(async (_t: string, w: { start: Date }) => (w.start.getTime() === NOW.getTime() - 24 * HOUR ? 300 : 100));
		const r = await read("spend_spike", { percent: 50, windowHours: 24, minAmount: 10 }, { spend });
		expect(r).toMatchObject({ breached: true, value: 200 });
		expect(spend).toHaveBeenCalledTimes(2);
		expect((await read("spend_spike", { percent: 50, windowHours: 24, minAmount: 1000 }, { spend })).breached).toBe(false);
		const fromNothing = await read("spend_spike", { percent: 50, windowHours: 24, minAmount: 1 }, {
			spend: async (_t: string, w: { start: Date }) => (w.start.getTime() === NOW.getTime() - 24 * HOUR ? 5 : 0),
		});
		expect(fromNothing.breached).toBe(true);
		expect(fromNothing.title).toMatch(/up from nothing/);
	});

	// SHIELD: cost per app — a spend rule scoped to an app reads that app's estimated cost, not the project's spend.
	it("spend_over and spend_spike scoped to an app read the app cost", async () => {
		const spend = jest.fn(async () => 9999);
		const appSpend = jest.fn(async (_t: string, w: { start: Date }, _app: string) => (w.start.getTime() === NOW.getTime() - 24 * HOUR ? 30 : 10));
		const over = await read("spend_over", { amount: 25, windowHours: 24, app: "checkout-api" }, { spend, appSpend });
		expect(over).toMatchObject({ breached: true, value: 30, link: "/costs?tab=apps" });
		expect(over.title).toContain("checkout-api");
		expect(over.attributes).toMatchObject({ app: "checkout-api", basis: "estimate" });
		expect(appSpend).toHaveBeenCalledWith("cfg_a", { start: new Date(NOW.getTime() - 24 * HOUR), end: NOW }, "checkout-api");
		const spike = await read("spend_spike", { percent: 100, windowHours: 24, minAmount: 1, app: "checkout-api" }, { spend, appSpend });
		expect(spike).toMatchObject({ breached: true, value: 200 });
		expect(spend).not.toHaveBeenCalled();
		await expect(read("spend_over", { amount: 25, windowHours: 24, app: "checkout-api" }, { spend })).rejects.toThrow();
	});

	// SHIELD: cost per end customer.
	it("customer_margin: fires when a customer's AI cost passes its share of revenue, the organisation's threshold by default", async () => {
		const customersOverShare = jest.fn(async (_t: string, _now: Date, share?: number) => ({
			threshold: share ?? 0.3,
			over: (share ?? 0.3) < 0.5 ? [{ customer: "acme", name: "Acme Corp", cost: 40, revenue: 100, costShare: 0.4 }] : [],
		}));
		const r = await read("customer_margin", {}, { customersOverShare });
		expect(r).toMatchObject({ breached: true, value: 1, link: "/costs?tab=customers" });
		expect(r.title).toContain("Acme Corp");
		expect(r.title).toContain("40%");
		expect(r.attributes).toMatchObject({ customers: 1, threshold: 30, basis: "estimate", over: "acme:40%" });
		expect(customersOverShare).toHaveBeenCalledWith("cfg_a", NOW, undefined);
		expect((await read("customer_margin", { percent: 60 }, { customersOverShare })).breached).toBe(false);
		expect(customersOverShare).toHaveBeenLastCalledWith("cfg_a", NOW, 0.6);
		await expect(read("customer_margin", {}, {})).rejects.toThrow();
	});

	it("customer_margin: the share is optional, 1 to 1000 percent", () => {
		expect(parseRuleParams("customer_margin", {})).toEqual([null, {}]);
		expect(parseRuleParams("customer_margin", { percent: "" })).toEqual([null, {}]);
		expect(parseRuleParams("customer_margin", { percent: 25 })).toEqual([null, { percent: 25 }]);
		expect(parseRuleParams("customer_margin", { percent: 0 })[0]).toBeTruthy();
		expect(parseRuleParams("customer_margin", { percent: "lots" })[0]).toBeTruthy();
	});

	it("guard_blocked: counts blocked, redacted or either", async () => {
		const guardEvents = async () => ({ blocked: 3, redacted: 4 });
		expect((await read("guard_blocked", { count: 5, windowHours: 1, action: "blocked" }, { guardEvents })).breached).toBe(false);
		expect((await read("guard_blocked", { count: 4, windowHours: 1, action: "redacted" }, { guardEvents })).breached).toBe(true);
		const either = await read("guard_blocked", { count: 7, windowHours: 1, action: "either" }, { guardEvents });
		expect(either).toMatchObject({ breached: true, value: 7, link: "/compliance/data-protection" });
	});

	it("collector_silent: fires when any computer is silent longer than the hours", async () => {
		const silentCollectors = jest.fn(async () => 2);
		const r = await read("collector_silent", { hours: 6 }, { silentCollectors });
		expect(r).toMatchObject({ breached: true, value: 2, link: "/visibility/computers" });
		expect(silentCollectors).toHaveBeenCalledWith("cfg_a", new Date(NOW.getTime() - 6 * HOUR));
		expect((await read("collector_silent", { hours: 6 }, { silentCollectors: async () => 0 })).breached).toBe(false);
	});

	it("first_seen: learns what is in use first, then reports only what is new", async () => {
		const inventory = async () => ({ tools: ["Cursor", "Copilot"], models: ["gpt-4o"] });
		const first = await read("first_seen", { what: "either", windowHours: 24 }, { inventory });
		expect(first).toMatchObject({ breached: false, firstSeen: [] });
		expect(first.state).toEqual({ baselined: true, seen: ["tool:Cursor", "tool:Copilot", "model:gpt-4o"] });
		const next = await read("first_seen", { what: "either", windowHours: 24 }, { inventory: async () => ({ tools: ["Cursor", "Claude Code"], models: ["gpt-4o", "o3"] }) }, first.state);
		expect(next).toMatchObject({ breached: true, value: 2, firstSeen: ["tool:Claude Code", "model:o3"] });
		const toolsOnly = await read("first_seen", { what: "tool", windowHours: 24 }, { inventory: async () => ({ tools: [], models: ["new-model"] }) }, first.state);
		expect(toolsOnly.breached).toBe(false);
	});

	it("failed_sign_ins: reads the organization's audit log, not a config", async () => {
		const failedSignIns = jest.fn(async () => 12);
		const r = await read("failed_sign_ins", { count: 10, windowHours: 1 }, { failedSignIns });
		expect(r).toMatchObject({ breached: true, value: 12, link: "/compliance/audit-log" });
		expect(failedSignIns).toHaveBeenCalledWith(ORG, expect.any(Object));
	});

	it("gateway_denied and evaluation_failures: fire at the count", async () => {
		expect((await read("gateway_denied", { count: 5, windowHours: 1 }, { gatewayDenied: async () => 5 })).breached).toBe(true);
		expect((await read("gateway_denied", { count: 5, windowHours: 1 }, { gatewayDenied: async () => 4 })).breached).toBe(false);
		expect((await read("evaluation_failures", { count: 2, windowHours: 24 }, { evaluationFailures: async () => 3 })).breached).toBe(true);
		expect((await read("evaluation_failures", { count: 2, windowHours: 24 }, { evaluationFailures: async () => 1 })).link).toBe("/evaluations");
	});
});

describe("a threshold rule's alert", () => {
	it("fires once, repeats within the cooldown quietly, re-notifies after it, and resolves when clear", async () => {
		const rule = addRule();
		const breach = sources({ spend: async () => 150 });

		expect(await evaluateRule(ruleRow(rule.id), breach, NOW)).toBe("fired");
		expect(db.alertEvent.rows).toHaveLength(1);
		expect(db.alertDelivery.rows).toHaveLength(1);

		expect(await evaluateRule(ruleRow(rule.id), breach, minutes(15))).toBe("firing");
		expect(db.alertEvent.rows).toHaveLength(1);
		expect(db.alertEvent.rows[0].occurrences).toBe(2);
		expect(db.alertDelivery.rows).toHaveLength(1);

		expect(await evaluateRule(ruleRow(rule.id), breach, minutes(61))).toBe("renotified");
		expect(db.alertDelivery.rows.map((d: any) => [d.action, d.sequence])).toEqual([["fire", 1], ["fire", 2]]);

		expect(await evaluateRule(ruleRow(rule.id), sources({ spend: async () => 50 }), minutes(75))).toBe("resolved");
		expect(db.alertEvent.rows[0]).toMatchObject({ status: "resolved", openKey: null });
		expect(db.alertDelivery.rows.at(-1)).toMatchObject({ action: "resolve" });

		// Clear again: nothing more to do.
		expect(await evaluateRule(ruleRow(rule.id), sources({ spend: async () => 50 }), minutes(90))).toBe("clear");
	});

	it("does not page again for a metric that flaps within the cooldown", async () => {
		const rule = addRule();
		await evaluateRule(ruleRow(rule.id), sources({ spend: async () => 150 }), NOW);
		await evaluateRule(ruleRow(rule.id), sources({ spend: async () => 50 }), minutes(5));
		expect(await evaluateRule(ruleRow(rule.id), sources({ spend: async () => 150 }), minutes(10))).toBe("fired");
		expect(db.alertEvent.rows).toHaveLength(2);
		// The first fire and its resolve; the second fire is held back by the cooldown.
		expect(db.alertDelivery.rows.map((d: any) => d.action)).toEqual(["fire", "resolve"]);
	});

	it("tells nobody it resolved if nobody was told it fired", async () => {
		const rule = addRule({ channelIds: [] });
		await evaluateRule(ruleRow(rule.id), sources({ spend: async () => 150 }), NOW);
		await evaluateRule(ruleRow(rule.id), sources({ spend: async () => 1 }), minutes(20));
		expect(db.alertEvent.rows[0].status).toBe("resolved");
		expect(db.alertDelivery.rows).toHaveLength(0);
	});

	it("records a read failure on the rule and leaves the alert as it was", async () => {
		const rule = addRule();
		await evaluateRule(ruleRow(rule.id), sources({ spend: async () => 150 }), NOW);
		expect(await evaluateRule(ruleRow(rule.id), sources({ spend: async () => Promise.reject(new Error("ClickHouse down")) }), minutes(20))).toBe("error");
		expect(ruleRow(rule.id).lastError).toMatch(/could not be read/);
		expect(ruleRow(rule.id).lastError).not.toMatch(/ClickHouse/);
		expect(db.alertEvent.rows[0].status).toBe("firing");
	});

	it("refuses to read a config that is not in the rule's project", async () => {
		const rule = addRule({ databaseConfigId: "cfg_b" });
		const spend = jest.fn(async () => 1_000_000);
		expect(await evaluateRule(ruleRow(rule.id), sources({ spend }), NOW)).toBe("error");
		expect(spend).not.toHaveBeenCalled();
		expect(db.alertEvent.rows).toHaveLength(0);
	});

	it("keeps rules in different organizations apart", async () => {
		db.project.rows.push({ id: "proj_x", organisationId: "org_x", name: "X" });
		db.databaseConfig.rows.push({ id: "cfg_x", projectId: "proj_x" });
		const mine = addRule();
		const theirs = addRule({ organisationId: "org_x", projectId: "proj_x", databaseConfigId: "cfg_x", channelIds: ["chn_a"] });
		await evaluateRule(ruleRow(mine.id), sources({ spend: async () => 150 }), NOW);
		await evaluateRule(ruleRow(theirs.id), sources({ spend: async () => 150 }), NOW);
		expect(db.alertEvent.rows.map((e: any) => e.organisationId).sort()).toEqual([ORG, "org_x"]);
		// org_x's rule names org_a's channel: nothing is queued for it.
		expect(db.alertDelivery.rows).toHaveLength(1);
		expect(db.alertDelivery.rows[0].organisationId).toBe(ORG);
	});
});

describe("first_seen alerts", () => {
	it("raises one alert per new tool or model, and not again for the same one", async () => {
		const rule = addRule({ type: "first_seen", params: { what: "either", windowHours: 24 } });
		let inventory = { tools: ["Cursor"], models: [] as string[] };
		const src = sources({ inventory: async () => inventory });
		expect(await evaluateRule(ruleRow(rule.id), src, NOW)).toBe("clear");
		expect(db.alertEvent.rows).toHaveLength(0);
		inventory = { tools: ["Cursor", "Windsurf"], models: ["o3"] };
		expect(await evaluateRule(ruleRow(rule.id), src, minutes(15))).toBe("first_seen");
		expect(db.alertEvent.rows.map((e: any) => e.title).sort()).toEqual(["New AI model in use: o3", "New AI tool in use: Windsurf"]);
		expect(db.alertDelivery.rows).toHaveLength(2);
		await evaluateRule(ruleRow(rule.id), src, minutes(30));
		expect(db.alertEvent.rows).toHaveLength(2);
	});
});

describe("the scheduled run", () => {
	it("is idempotent: a second overlapping run evaluates nothing twice", async () => {
		addRule();
		addRule({ id: "rule_b", type: "gateway_denied", params: { count: 1, windowHours: 1 } });
		const spend = jest.fn(async () => 150);
		const gatewayDenied = jest.fn(async () => 3);
		const src = sources({ spend, gatewayDenied });
		const [a, b] = await Promise.all([runRuleEvaluation(src, { now: NOW }), runRuleEvaluation(src, { now: NOW })]);
		expect(a.evaluated + b.evaluated).toBe(2);
		expect(spend).toHaveBeenCalledTimes(1);
		expect(gatewayDenied).toHaveBeenCalledTimes(1);
		expect(db.alertEvent.rows).toHaveLength(2);
		expect(db.alertDelivery.rows).toHaveLength(2);

		// Run again at once: nothing is due.
		const again = await runRuleEvaluation(src, { now: minutes(1) });
		expect(again.evaluated).toBe(0);
		// Once the interval has passed, it is read again (and counted as a repeat).
		const later = await runRuleEvaluation(src, { now: minutes(16) });
		expect(later.evaluated).toBe(2);
		expect(db.alertEvent.rows).toHaveLength(2);
	});

	it("skips disabled rules and event rules", async () => {
		addRule({ enabled: false });
		addRule({ id: "rule_e", type: "event", params: { kinds: ["*"], minSeverity: "info" } });
		const summary = await runRuleEvaluation(sources(), { now: NOW });
		expect(summary).toMatchObject({ considered: 0, evaluated: 0 });
	});

	it("claims a rule only from the value this run read", async () => {
		const rule = addRule();
		expect(await claimRule({ id: rule.id, lastEvaluatedAt: null }, NOW)).toBe(true);
		expect(await claimRule({ id: rule.id, lastEvaluatedAt: null }, NOW)).toBe(false);
		expect(isDue({ type: "spend_over", lastEvaluatedAt: NOW }, minutes(5))).toBe(false);
		expect(isDue({ type: "spend_over", lastEvaluatedAt: NOW }, minutes(15))).toBe(true);
		expect(isDue({ type: "event", lastEvaluatedAt: null }, NOW)).toBe(false);
		expect(cooledDown({ lastNotifiedAt: NOW, cooldownMinutes: 30 }, minutes(29))).toBe(false);
		expect(cooledDown({ lastNotifiedAt: NOW, cooldownMinutes: 30 }, minutes(30))).toBe(true);
	});
});

describe("validating rules", () => {
	it("checks each type's parameters and fills defaults", () => {
		expect(parseRuleParams("spend_over", {})).toEqual([null, { amount: 1000, windowHours: 24 }]);
		expect(parseRuleParams("spend_over", { amount: -1 })[0]).toBeTruthy();
		// SHIELD: cost per app.
		expect(parseRuleParams("spend_over", { app: " checkout-api " })).toEqual([null, { amount: 1000, windowHours: 24, app: "checkout-api" }]);
		expect(parseRuleParams("spend_spike", { app: "" })).toEqual([null, { percent: 50, windowHours: 24, minAmount: 10 }]);
		expect(parseRuleParams("spend_over", { app: "a".repeat(257) })[0]).toBeTruthy();
		expect(parseRuleParams("spend_over", { app: "bad\nname" })[0]).toBeTruthy();
		expect(parseRuleParams("spend_over", { app: 42 })[0]).toBeTruthy();
		expect(parseRuleParams("guard_blocked", { action: "deleted" })[0]).toBeTruthy();
		expect(parseRuleParams("collector_silent", { hours: 0 })[0]).toBeTruthy();
		expect(parseRuleParams("failed_sign_ins", { count: 1.5 })[0]).toBeTruthy();
		expect(parseRuleParams("event", { kinds: ["Bad Kind"] })[0]).toBeTruthy();
		expect(parseRuleParams("event", { kinds: ["*"], minSeverity: "critical" })).toEqual([null, { kinds: ["*"], minSeverity: "critical" }]);
	});

	it("refuses a changed type, unknown fields' bad values, and bad quiet hours", () => {
		const [, rule] = parseRuleInput({ name: "R", type: "spend_over", channelIds: ["chn_a"] });
		expect(rule).toMatchObject({ name: "R", type: "spend_over", severity: "warning", cooldownMinutes: 60, quietHours: null });
		expect(parseRuleInput({ type: "gateway_denied" }, rule!)[0]).toMatch(/cannot be changed/);
		expect(parseRuleInput({ name: "R", type: "nope" })[0]).toBeTruthy();
		expect(parseRuleInput({ name: "R", type: "spend_over", channelIds: ["../x"] })[0]).toBeTruthy();
		expect(parseRuleInput({ name: "R", type: "spend_over", quietHours: { start: "22:00", end: "22:00" } })[0]).toBeTruthy();
		expect(parseRuleInput({ name: "R", type: "spend_over", quietHours: { start: "22:00", end: "07:00", timeZone: "Mars/Olympus" } })[0]).toBeTruthy();
		expect(parseRuleInput({ name: "R", type: "spend_over", cooldownMinutes: 1 })[0]).toBeTruthy();
		expect(parseRuleInput([])[0]).toBeTruthy();
	});
});
