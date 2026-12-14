/**
 * @jest-environment node
 *
 * SHIELD: alert silences — maintenance windows, snoozes and flapping hold
 * notifications back (when queued, and again when sent) but never resolves;
 * hysteresis counts readings in a row; flap detection holds a flapping rule
 * quiet until it settles; escalation steps fire on time and repeat on their
 * interval; a rise in severity clears a non-sticky acknowledgement and is
 * routed again; acknowledgements lapse; and the routing explain gives each
 * rule's reason.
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
// The alert scope's sign-in stack is not needed here: every call is given its scope.
jest.mock("@/lib/rbac/permissions", () => ({ currentPrincipal: jest.fn(), allows: jest.fn(() => true) }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));

import { queueNotification, raiseAlert } from "@/lib/alerts/store";
import { processDeliveries } from "@/lib/alerts/delivery";
import { routeEventAlert } from "@/lib/alerts/routing";
import { emitAlertEvent, resetAlertEmitMemo } from "@/lib/alerts/emit";
import { evaluateRule } from "@/lib/alerts/rules/evaluate";
import { hysteresisConfig, hysteresisState, stepHysteresis } from "@/lib/alerts/rules/hysteresis";
import { parseRuleInput } from "@/lib/alerts/rules/types";
import { escalationDue, expireAcknowledgements, runEscalations } from "@/lib/alerts/escalation";
import { explainRouting } from "@/lib/alerts/explain";
import { bulkAlerts, parseAckOptions, parseSnooze } from "@/lib/alerts/actions";
import type { MetricSources } from "@/lib/alerts/rules/metrics";
import type { SendResult } from "@/lib/alerts/channels/send";
import type { AlertScope } from "@/lib/alerts/scope";

const ORG = "org_a";
const NOW = new Date("2026-10-16T12:00:00Z");
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

let db: any;

const scope: AlertScope = { organisationId: ORG, projectId: "proj_a", databaseConfigId: "cfg_a", userId: "user_1", email: "ops@a.example", canManage: true };

function alertRow(over: Record<string, unknown> = {}): any {
	const row = {
		id: `evt_${db.alertEvent.rows.length + 1}`,
		organisationId: ORG,
		projectId: "proj_a",
		ruleId: null,
		kind: "budget.exceeded",
		severity: "warning",
		title: "Over budget",
		body: null,
		link: null,
		status: "firing",
		occurrences: 1,
		notifications: 0,
		value: null,
		attributes: {},
		firedAt: NOW,
		lastSeenAt: NOW,
		resolvedAt: null,
		openKey: null,
		dedupeKey: "k",
		acknowledgedAt: null,
		acknowledgedSticky: false,
		acknowledgedUntil: null,
		snoozedUntil: null,
		maintenanceWindowId: null,
		flapping: false,
		escalatedAt: null,
		lastEscalatedAt: null,
		...over,
	};
	db.alertEvent.rows.push(row);
	return row;
}

function windowRow(over: Record<string, unknown> = {}) {
	const row = {
		id: `mw_${db.alertMaintenanceWindow.rows.length + 1}`,
		organisationId: ORG,
		projectId: "proj_a",
		name: "Upgrade",
		reason: "DB upgrade",
		enabled: true,
		schedule: "once",
		startsAt: at(-60),
		endsAt: at(60),
		weekdays: [],
		startTime: null,
		endTime: null,
		timeZone: "UTC",
		scope: "project",
		ruleIds: [],
		kinds: [],
		notifyCritical: false,
		...over,
	};
	db.alertMaintenanceWindow.rows.push(row);
	return row;
}

function ruleRow(over: Record<string, unknown> = {}) {
	const row = {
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
		cooldownMinutes: 5,
		quietHours: null,
		lastEvaluatedAt: null,
		lastValue: null,
		lastError: null,
		lastNotifiedAt: null,
		state: {},
		fireAfter: 1,
		resolveAfter: 1,
		breachStreak: 0,
		clearStreak: 0,
		flapThreshold: null,
		flapWindowMinutes: 60,
		transitions: [],
		flapping: false,
		flappingSince: null,
		escalateAfterMinutes: null,
		escalationChannelIds: [],
		escalationRepeatMinutes: null,
		createdAt: NOW,
		updatedAt: NOW,
		...over,
	};
	db.alertRule.rows.push(row);
	return row;
}

const rule = (id: string) => db.alertRule.rows.find((r: any) => r.id === id);
const deliveries = (where: Record<string, unknown> = {}) =>
	db.alertDelivery.rows.filter((d: any) => Object.entries(where).every(([k, v]) => d[k] === v));

function spendSources(values: number[]): MetricSources {
	return {
		spend: jest.fn(async () => values.shift() ?? 0),
		guardEvents: jest.fn(async () => ({ blocked: 0, redacted: 0 })),
		silentCollectors: jest.fn(async () => 0),
		inventory: jest.fn(async () => ({ tools: [], models: [] })),
		failedSignIns: jest.fn(async () => 0),
		gatewayDenied: jest.fn(async () => 0),
		evaluationFailures: jest.fn(async () => 0),
	};
}

/** Evaluates the rule once with this reading, as the job would. */
async function readAt(id: string, spent: number, minutes: number) {
	return evaluateRule(rule(id), spendSources([spent]), at(minutes));
}

beforeEach(() => {
	db = mockHolder.db = createAlertsDb();
	db.project.rows.push({ id: "proj_a", organisationId: ORG, name: "A" }, { id: "proj_b", organisationId: ORG, name: "B" });
	db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a" });
	db.alertChannel.rows.push(
		{ id: "chn_a", organisationId: ORG, name: "Ops", type: "slack", enabled: true, config: {} },
		{ id: "chn_esc", organisationId: ORG, name: "On call", type: "pagerduty", enabled: true, config: {} },
		{ id: "chn_off", organisationId: ORG, name: "Old", type: "email", enabled: false, config: {} }
	);
	resetAlertEmitMemo();
});

describe("maintenance windows hold notifications back", () => {
	it("records the alert but queues nothing, and marks it in maintenance", async () => {
		const w = windowRow();
		const alert = alertRow();
		expect(await queueNotification(alert, [{ ruleId: null, channelIds: ["chn_a"], projectId: "proj_a" }], "fire", NOW)).toBe(0);
		expect(db.alertDelivery.rows).toHaveLength(0);
		expect(db.alertEvent.rows[0]).toMatchObject({ maintenanceWindowId: w.id, notifications: 0 });
	});

	it("lets a critical alert through only when the window allows it", async () => {
		windowRow({ notifyCritical: true });
		const critical = alertRow({ severity: "critical" });
		expect(await queueNotification(critical, [{ channelIds: ["chn_a"], projectId: "proj_a" }], "fire", NOW)).toBe(1);
		const warning = alertRow();
		expect(await queueNotification(warning, [{ channelIds: ["chn_a"], projectId: "proj_a" }], "fire", NOW)).toBe(0);
	});

	it("applies only to its own project and organization, and only while it is on", async () => {
		windowRow({ projectId: "proj_b" });
		windowRow({ organisationId: "org_b" });
		windowRow({ startsAt: at(30), endsAt: at(90) });
		windowRow({ enabled: false });
		const alert = alertRow();
		expect(await queueNotification(alert, [{ channelIds: ["chn_a"], projectId: "proj_a" }], "fire", NOW)).toBe(1);
	});

	it("covers only the rules or kinds it names", async () => {
		windowRow({ scope: "rules", ruleIds: ["rule_x"] });
		windowRow({ scope: "kinds", kinds: ["collector.silent"] });
		const alert = alertRow();
		// Another rule, another kind: sent.
		expect(await queueNotification(alert, [{ ruleId: "rule_y", channelIds: ["chn_a"], projectId: "proj_a" }], "fire", NOW)).toBe(1);
		const held = alertRow({ kind: "collector.silent" });
		expect(await queueNotification(held, [{ ruleId: "rule_y", channelIds: ["chn_a"], projectId: "proj_a" }], "fire", NOW)).toBe(0);
		const byRule = alertRow();
		expect(await queueNotification(byRule, [{ ruleId: "rule_x", channelIds: ["chn_a"], projectId: "proj_a" }], "fire", NOW)).toBe(0);
	});

	it("never holds a resolve", async () => {
		windowRow();
		const alert = alertRow({ status: "resolved" });
		expect(await queueNotification(alert, [{ channelIds: ["chn_a"], projectId: "proj_a" }], "resolve", NOW)).toBe(1);
	});

	it("routes an emitted alert nowhere while a window covering its kind is on", async () => {
		const now = new Date();
		ruleRow({ id: "rule_ev", type: "event", params: { kinds: ["*"], minSeverity: "info" } });
		windowRow({ scope: "kinds", kinds: ["budget.exceeded"], startsAt: new Date(now.getTime() - 3_600_000), endsAt: new Date(now.getTime() + 3_600_000) });
		await emitAlertEvent({ organisationId: ORG, projectId: "proj_a", kind: "budget.exceeded", severity: "warning", title: "Over", dedupeKey: "b1" });
		expect(db.alertEvent.rows).toHaveLength(1);
		expect(db.alertEvent.rows[0].maintenanceWindowId).toBe("mw_1");
		expect(db.alertDelivery.rows).toHaveLength(0);
		await emitAlertEvent({ organisationId: ORG, projectId: "proj_a", kind: "guard.sensitive_data", severity: "warning", title: "PII", dedupeKey: "g1" });
		expect(db.alertDelivery.rows).toHaveLength(1);
	});

	it("holds an organization-wide alert by the routing rule's project", async () => {
		ruleRow({ id: "rule_ev", type: "event", projectId: "proj_a", params: { kinds: ["*"], minSeverity: "info" } });
		windowRow();
		const alert = alertRow({ projectId: null });
		expect(await routeEventAlert(alert, NOW)).toBe(0);
	});

	it("skips at send time a notification that came due inside a window, but still sends a resolve", async () => {
		const alert = alertRow({ ruleId: "rule_1" });
		ruleRow({ id: "rule_1" });
		await queueNotification(alert, [{ ruleId: "rule_1", channelIds: ["chn_a"], projectId: "proj_a" }], "fire", NOW);
		await queueNotification(alert, [{ ruleId: "rule_1", channelIds: ["chn_a"], projectId: "proj_a" }], "resolve", NOW);
		windowRow({ startsAt: NOW, endsAt: at(60) });
		const send = jest.fn(async (): Promise<SendResult> => ({ ok: true }));
		const summary = await processDeliveries({ now: at(1), send });
		expect(summary).toMatchObject({ sent: 1, skipped: 1 });
		expect(deliveries({ action: "fire" })[0]).toMatchObject({ status: "skipped", lastError: expect.stringMatching(/maintenance/) });
		expect(deliveries({ action: "resolve" })[0].status).toBe("sent");
	});
});

describe("snoozes", () => {
	it("hold fires and escalations until they end, at queue time and at send time", async () => {
		const alert = alertRow({ snoozedUntil: at(30) });
		expect(await queueNotification(alert, [{ channelIds: ["chn_a"] }], "fire", NOW)).toBe(0);
		expect(await queueNotification(alert, [{ channelIds: ["chn_a"] }], "fire", at(31))).toBe(1);
		db.alertEvent.rows[0].snoozedUntil = at(120);
		const send = jest.fn(async (): Promise<SendResult> => ({ ok: true }));
		await processDeliveries({ now: at(32), send });
		expect(send).not.toHaveBeenCalled();
		expect(db.alertDelivery.rows[0]).toMatchObject({ status: "skipped", lastError: expect.stringMatching(/snoozed/) });
	});

	it("are bounded and validated", () => {
		expect(parseSnooze({ minutes: 60 }, NOW)).toEqual([null, at(60)]);
		expect(parseSnooze({ until: at(90).toISOString() }, NOW)).toEqual([null, at(90)]);
		expect(parseSnooze({ minutes: 1 }, NOW)[0]).toBeTruthy();
		expect(parseSnooze({ minutes: 31 * 24 * 60 }, NOW)[0]).toBeTruthy();
		expect(parseSnooze({ until: at(-1).toISOString() }, NOW)[0]).toBeTruthy();
		expect(parseSnooze({ until: "2027-12-31T00:00:00Z" }, NOW)[0]).toBeTruthy();
		expect(parseSnooze({}, NOW)[0]).toBeTruthy();
	});
});

describe("hysteresis", () => {
	it("is a pure step: streaks count readings in a row and reset on the other kind", () => {
		const config = hysteresisConfig({ fireAfter: 2, resolveAfter: 2 });
		let state = hysteresisState({});
		let step = stepHysteresis(config, state, true, false, NOW);
		expect(step).toMatchObject({ firing: false, transition: null, state: { breachStreak: 1, clearStreak: 0 } });
		state = step.state;
		step = stepHysteresis(config, state, false, false, at(5));
		expect(step.state).toMatchObject({ breachStreak: 0, clearStreak: 1 });
		step = stepHysteresis(config, step.state, true, false, at(10));
		step = stepHysteresis(config, step.state, true, false, at(15));
		expect(step).toMatchObject({ firing: true, transition: "fire" });
		expect(hysteresisConfig({})).toEqual({ fireAfter: 1, resolveAfter: 1, flapThreshold: null, flapWindowMinutes: 60 });
	});

	it("fires after N breaching readings and resolves after M clear ones, persisting the counters", async () => {
		const r = ruleRow({ fireAfter: 3, resolveAfter: 2 });
		expect(await readAt(r.id, 150, 0)).toBe("pending");
		expect(rule(r.id).breachStreak).toBe(1);
		expect(await readAt(r.id, 150, 15)).toBe("pending");
		expect(db.alertEvent.rows).toHaveLength(0);
		expect(await readAt(r.id, 150, 30)).toBe("fired");
		expect(db.alertEvent.rows).toHaveLength(1);
		expect(deliveries({ action: "fire" })).toHaveLength(1);
		expect(await readAt(r.id, 50, 45)).toBe("firing");
		expect(rule(r.id)).toMatchObject({ clearStreak: 1, breachStreak: 0 });
		expect(db.alertEvent.rows[0].status).toBe("firing");
		expect(await readAt(r.id, 50, 60)).toBe("resolved");
		expect(db.alertEvent.rows[0].status).toBe("resolved");
		expect(deliveries({ action: "resolve" })).toHaveLength(1);
	});

	it("acts on the first reading with the defaults, as before", async () => {
		const r = ruleRow();
		expect(await readAt(r.id, 150, 0)).toBe("fired");
		expect(await readAt(r.id, 50, 15)).toBe("resolved");
	});

	it("validates its settings on the rule, and leaves event rules at the defaults", () => {
		expect(parseRuleInput({ name: "R", type: "spend_over", fireAfter: 0 })[0]).toBeTruthy();
		expect(parseRuleInput({ name: "R", type: "spend_over", resolveAfter: 21 })[0]).toBeTruthy();
		expect(parseRuleInput({ name: "R", type: "spend_over", flapThreshold: 1 })[0]).toBeTruthy();
		expect(parseRuleInput({ name: "R", type: "spend_over", flapWindowMinutes: 5 })[0]).toBeTruthy();
		expect(parseRuleInput({ name: "R", type: "spend_over", escalateAfterMinutes: 30 })[0]).toBeTruthy(); // no channels
		expect(parseRuleInput({ name: "R", type: "spend_over", escalateAfterMinutes: 1, escalationChannelIds: ["chn_esc"] })[0]).toBeTruthy();
		const [, ok] = parseRuleInput({ name: "R", type: "spend_over", fireAfter: 3, flapThreshold: 4, escalateAfterMinutes: 30, escalationChannelIds: ["chn_esc"] });
		expect(ok).toMatchObject({ fireAfter: 3, resolveAfter: 1, flapThreshold: 4, escalateAfterMinutes: 30, escalationChannelIds: ["chn_esc"], escalationRepeatMinutes: null });
		const [, event] = parseRuleInput({ name: "E", type: "event", fireAfter: 3, flapThreshold: 4 });
		expect(event).toMatchObject({ fireAfter: 1, flapThreshold: null });
	});
});

describe("flap detection", () => {
	it("holds notifications while the rule flaps, and sends again once it settles", async () => {
		const r = ruleRow({ flapThreshold: 2, flapWindowMinutes: 60 });
		expect(await readAt(r.id, 150, 0)).toBe("fired"); // 1 change
		expect(await readAt(r.id, 50, 5)).toBe("resolved"); // 2
		expect(deliveries()).toHaveLength(2); // fire and resolve
		expect(rule(r.id).flapping).toBe(false);
		expect(await readAt(r.id, 150, 10)).toBe("fired"); // 3 > 2: flapping
		expect(rule(r.id)).toMatchObject({ flapping: true, flappingSince: at(10) });
		const second = db.alertEvent.rows[1];
		expect(second).toMatchObject({ status: "firing", flapping: true });
		expect(deliveries({ alertEventId: second.id })).toHaveLength(0);
		// Still flapping 30 minutes on: nothing sent.
		expect(await readAt(r.id, 150, 40)).toBe("firing");
		expect(deliveries({ alertEventId: second.id })).toHaveLength(0);
		// A whole window with no change: settled, and the open alert is sent.
		expect(await readAt(r.id, 150, 71)).toBe("renotified");
		expect(rule(r.id)).toMatchObject({ flapping: false, flappingSince: null });
		expect(db.alertEvent.rows[1].flapping).toBe(false);
		expect(deliveries({ alertEventId: second.id, action: "fire" })).toHaveLength(1);
	});

	it("is off by default", async () => {
		const r = ruleRow();
		for (let i = 0; i < 6; i++) await readAt(r.id, i % 2 ? 50 : 150, i * 5);
		expect(rule(r.id).flapping).toBe(false);
		expect(deliveries({ action: "fire" })).toHaveLength(3);
	});
});

describe("escalation", () => {
	const policy = { escalateAfterMinutes: 30, escalationRepeatMinutes: 60 };

	it("is due once the delay has passed, then on the repeat interval, never when acknowledged or snoozed", () => {
		const alert = { status: "firing", firedAt: NOW, acknowledgedAt: null };
		expect(escalationDue(policy, alert, at(29))).toBe(false);
		expect(escalationDue(policy, alert, at(30))).toBe(true);
		expect(escalationDue(policy, { ...alert, escalatedAt: at(30), lastEscalatedAt: at(30) }, at(89))).toBe(false);
		expect(escalationDue(policy, { ...alert, escalatedAt: at(30), lastEscalatedAt: at(30) }, at(90))).toBe(true);
		expect(escalationDue({ ...policy, escalationRepeatMinutes: null }, { ...alert, escalatedAt: at(30) }, at(500))).toBe(false);
		expect(escalationDue(policy, { ...alert, acknowledgedAt: at(1) }, at(40))).toBe(false);
		expect(escalationDue(policy, { ...alert, snoozedUntil: at(60) }, at(40))).toBe(false);
		expect(escalationDue(policy, { ...alert, status: "resolved" }, at(40))).toBe(false);
		expect(escalationDue({ ...policy, escalateAfterMinutes: null }, alert, at(40))).toBe(false);
	});

	it("sends a rule's unacknowledged alert to the escalation channels on time, and again on the interval", async () => {
		const r = ruleRow({ ...policy, escalationChannelIds: ["chn_esc"] });
		const alert = alertRow({ ruleId: r.id, kind: "spend.threshold" });
		expect(await runEscalations({ now: at(20) })).toMatchObject({ escalated: 0 });
		expect(await runEscalations({ now: at(30) })).toMatchObject({ escalated: 1 });
		expect(deliveries({ action: "escalate", channelId: "chn_esc" })).toHaveLength(1);
		expect(db.alertEvent.rows[0]).toMatchObject({ escalatedAt: at(30), lastEscalatedAt: at(30) });
		expect(await runEscalations({ now: at(60) })).toMatchObject({ escalated: 0 });
		expect(await runEscalations({ now: at(90) })).toMatchObject({ escalated: 1 });
		expect(deliveries({ action: "escalate" })).toHaveLength(2);
		db.alertEvent.rows[0].acknowledgedAt = at(91);
		expect(await runEscalations({ now: at(200) })).toMatchObject({ escalated: 0 });
		expect(alert.id).toBeTruthy();
	});

	it("waits out a maintenance window and tries again afterwards", async () => {
		const r = ruleRow({ ...policy, escalationChannelIds: ["chn_esc"] });
		alertRow({ ruleId: r.id, kind: "spend.threshold" });
		windowRow({ startsAt: at(0), endsAt: at(45) });
		expect(await runEscalations({ now: at(30) })).toMatchObject({ escalated: 0 });
		expect(db.alertEvent.rows[0].escalatedAt).toBeNull();
		expect(await runEscalations({ now: at(46) })).toMatchObject({ escalated: 1 });
	});

	it("escalates the alerts an event rule routed", async () => {
		const r = ruleRow({ type: "event", params: { kinds: ["*"], minSeverity: "info" }, ...policy, escalationChannelIds: ["chn_esc"] });
		const alert = alertRow();
		await queueNotification(alert, [{ ruleId: r.id, channelIds: ["chn_a"], projectId: "proj_a" }], "fire", NOW);
		// Queued at the test's clock, not the machine's.
		for (const d of db.alertDelivery.rows) d.createdAt = NOW;
		alertRow({ id: "evt_unrouted" });
		expect(await runEscalations({ now: at(30) })).toMatchObject({ escalated: 1 });
		expect(deliveries({ action: "escalate" })).toEqual([expect.objectContaining({ alertEventId: alert.id, channelId: "chn_esc" })]);
	});

	it("tells the escalation channels when an escalated alert resolves", async () => {
		const r = ruleRow({ ...policy, escalationChannelIds: ["chn_esc"] });
		await readAt(r.id, 150, 0);
		await runEscalations({ now: at(30) });
		await readAt(r.id, 50, 35);
		expect(deliveries({ action: "resolve" }).map((d: any) => d.channelId).sort()).toEqual(["chn_a", "chn_esc"]);
	});
});

describe("acknowledgements", () => {
	const raise = (severity: "warning" | "critical") =>
		raiseAlert({ organisationId: ORG, projectId: "proj_a", kind: "budget.exceeded", severity, title: "Over", dedupeKey: "b", occurredAt: NOW, windowMinutes: null });

	it("a non-sticky acknowledgement is cleared when the severity rises", async () => {
		const { alert } = await raise("warning");
		db.alertEvent.rows[0].acknowledgedAt = NOW;
		db.alertEvent.rows[0].acknowledgedByEmail = "ops@a.example";
		const again = await raise("warning");
		expect(again).toMatchObject({ escalated: false });
		expect(db.alertEvent.rows[0].acknowledgedAt).toEqual(NOW);
		const worse = await raise("critical");
		expect(worse).toMatchObject({ escalated: true, created: false });
		expect(db.alertEvent.rows[0]).toMatchObject({ id: alert.id, severity: "critical", acknowledgedAt: null, acknowledgedByEmail: null });
		// It never falls back.
		expect((await raise("warning")).escalated).toBe(false);
		expect(db.alertEvent.rows[0].severity).toBe("critical");
	});

	it("a sticky acknowledgement survives the severity rising", async () => {
		await raise("warning");
		Object.assign(db.alertEvent.rows[0], { acknowledgedAt: NOW, acknowledgedSticky: true });
		await raise("critical");
		expect(db.alertEvent.rows[0]).toMatchObject({ severity: "critical", acknowledgedAt: NOW });
	});

	it("an emitted alert whose severity rises is routed again", async () => {
		ruleRow({ id: "rule_ev", type: "event", params: { kinds: ["*"], minSeverity: "info" } });
		await emitAlertEvent({ organisationId: ORG, projectId: "proj_a", kind: "budget.threshold", severity: "warning", title: "80%", dedupeKey: "b2" });
		resetAlertEmitMemo();
		await emitAlertEvent({ organisationId: ORG, projectId: "proj_a", kind: "budget.threshold", severity: "warning", title: "85%", dedupeKey: "b2" });
		expect(db.alertDelivery.rows).toHaveLength(1);
		resetAlertEmitMemo();
		await emitAlertEvent({ organisationId: ORG, projectId: "proj_a", kind: "budget.threshold", severity: "critical", title: "100%", dedupeKey: "b2" });
		expect(db.alertDelivery.rows.map((d: any) => d.sequence)).toEqual([1, 2]);
	});

	it("lapse at their expiry", async () => {
		alertRow({ acknowledgedAt: NOW, acknowledgedUntil: at(60), acknowledgedByEmail: "ops@a.example" });
		alertRow({ acknowledgedAt: NOW, acknowledgedUntil: null });
		expect(await expireAcknowledgements({ now: at(59) })).toBe(0);
		expect(await expireAcknowledgements({ now: at(60) })).toBe(1);
		expect(db.alertEvent.rows[0]).toMatchObject({ acknowledgedAt: null, acknowledgedUntil: null, acknowledgedByEmail: null });
		expect(db.alertEvent.rows[1].acknowledgedAt).toEqual(NOW);
	});

	it("validate their options", () => {
		expect(parseAckOptions(null, NOW)).toEqual([null, { sticky: false, until: null }]);
		expect(parseAckOptions({ sticky: true, expiresAt: at(60).toISOString() }, NOW)).toEqual([null, { sticky: true, until: at(60) }]);
		expect(parseAckOptions({ sticky: "yes" }, NOW)[0]).toBeTruthy();
		expect(parseAckOptions({ expiresAt: at(-1).toISOString() }, NOW)[0]).toBeTruthy();
		expect(parseAckOptions({ expiresAt: "2027-06-01T00:00:00Z" }, NOW)[0]).toBeTruthy();
		expect(parseAckOptions([], NOW)[0]).toBeTruthy();
	});
});

describe("bulk actions", () => {
	it("act only on the caller's project's alerts and count the rest as missing", async () => {
		alertRow({ id: "evt_mine" });
		alertRow({ id: "evt_orgwide", projectId: null });
		alertRow({ id: "evt_other_project", projectId: "proj_b" });
		alertRow({ id: "evt_other_org", organisationId: "org_b" });
		const result = await bulkAlerts(scope, { action: "snooze", minutes: 60, ids: ["evt_mine", "evt_orgwide", "evt_other_project", "evt_other_org", "evt_nope"] }, NOW);
		expect(result.items.map((a) => a.id).sort()).toEqual(["evt_mine", "evt_orgwide"]);
		expect(result.missing).toBe(3);
		expect(db.alertEvent.rows.find((a: any) => a.id === "evt_other_project").snoozedUntil).toBeNull();
		expect(db.alertEvent.rows.find((a: any) => a.id === "evt_other_org").snoozedUntil).toBeNull();
		expect(db.alertEvent.rows.find((a: any) => a.id === "evt_mine")).toMatchObject({ snoozedUntil: at(60), snoozedByEmail: "ops@a.example" });
	});

	it("are bounded in size and checked", async () => {
		const ids = Array.from({ length: 101 }, (_, i) => `evt_${i}`);
		await expect(bulkAlerts(scope, { action: "acknowledge", ids }, NOW)).rejects.toMatchObject({ status: 400 });
		await expect(bulkAlerts(scope, { action: "delete", ids: ["evt_1"] }, NOW)).rejects.toMatchObject({ status: 400 });
		await expect(bulkAlerts(scope, { action: "acknowledge", ids: ["../x"] }, NOW)).rejects.toMatchObject({ status: 400 });
		await expect(bulkAlerts(scope, { action: "snooze", ids: ["evt_1"] }, NOW)).rejects.toMatchObject({ status: 400 });
	});

	it("acknowledge keeps who acknowledged first, and unacknowledge clears it", async () => {
		alertRow({ id: "evt_a", acknowledgedAt: at(-10), acknowledgedByEmail: "first@a.example" });
		alertRow({ id: "evt_b" });
		await bulkAlerts(scope, { action: "acknowledge", ids: ["evt_a", "evt_b"], sticky: true }, NOW);
		expect(db.alertEvent.rows[0]).toMatchObject({ acknowledgedAt: at(-10), acknowledgedByEmail: "first@a.example", acknowledgedSticky: true });
		expect(db.alertEvent.rows[1]).toMatchObject({ acknowledgedAt: NOW, acknowledgedByEmail: "ops@a.example", acknowledgedSticky: true });
		await bulkAlerts(scope, { action: "unacknowledge", ids: ["evt_a"] }, NOW);
		expect(db.alertEvent.rows[0]).toMatchObject({ acknowledgedAt: null, acknowledgedSticky: false });
	});
});

describe("routing explain", () => {
	const codes = (result: Awaited<ReturnType<typeof explainRouting>>, ruleId: string) =>
		result.rules.find((r) => r.ruleId === ruleId)!.reasons.map((r) => r.code);

	it("says for each rule whether it would send, and why not", async () => {
		const event = { type: "event", params: { kinds: ["budget.exceeded"], minSeverity: "warning" } };
		ruleRow({ id: "r_send", ...event });
		ruleRow({ id: "r_off", ...event, enabled: false });
		ruleRow({ id: "r_kind", type: "event", params: { kinds: ["collector.tamper"], minSeverity: "info" } });
		ruleRow({ id: "r_floor", type: "event", params: { kinds: ["*"], minSeverity: "critical" } });
		ruleRow({ id: "r_quiet", ...event, quietHours: { start: "11:00", end: "13:00", timeZone: "UTC" } });
		ruleRow({ id: "r_none", ...event, channelIds: [] });
		ruleRow({ id: "r_dead", ...event, channelIds: ["chn_off"] });
		ruleRow({ id: "r_metric" });
		const result = await explainRouting(scope, { kind: "budget.exceeded", severity: "warning" }, NOW);
		expect(codes(result, "r_send")).toEqual(["matched"]);
		expect(result.rules.find((r) => r.ruleId === "r_send")).toMatchObject({ outcome: "now", matched: true });
		expect(codes(result, "r_off")).toEqual(["disabled"]);
		expect(codes(result, "r_kind")).toEqual(["kind_mismatch"]);
		expect(codes(result, "r_floor")).toEqual(["below_min_severity"]);
		expect(result.rules.find((r) => r.ruleId === "r_quiet")).toMatchObject({ outcome: "deferred", deferredUntil: "2026-10-16T13:00:00.000Z" });
		expect(codes(result, "r_none")).toEqual(["no_channels"]);
		expect(codes(result, "r_dead")).toEqual(["channels_disabled"]);
		expect(codes(result, "r_metric")).toEqual(["kind_mismatch"]);
		expect(result.channelIds).toEqual(["chn_a"]);
		// Nothing was sent or queued.
		expect(db.alertDelivery.rows).toHaveLength(0);
	});

	it("names the maintenance window, a flapping rule, the cooldown and a snooze", async () => {
		ruleRow({ id: "r_window", type: "event", params: { kinds: ["*"], minSeverity: "info" } });
		windowRow({ scope: "rules", ruleIds: ["r_window"], name: "Patch night" });
		ruleRow({ id: "r_flap", flapping: true });
		ruleRow({ id: "r_cool", lastNotifiedAt: at(-1), cooldownMinutes: 60 });
		const synthetic = await explainRouting(scope, { kind: "budget.exceeded", severity: "warning" }, NOW);
		expect(synthetic.rules.find((r) => r.ruleId === "r_window")).toMatchObject({ outcome: "held", reasons: [{ code: "maintenance", message: expect.stringContaining("Patch night") }] });
		const metric = await explainRouting(scope, { kind: "spend.threshold", severity: "info" }, NOW);
		expect(codes(metric, "r_flap")).toEqual(["flapping"]);
		expect(codes(metric, "r_cool")).toEqual(["cooldown"]);
		expect(codes(metric, "r_window")).toEqual(["maintenance"]);

		const snoozed = alertRow({ snoozedUntil: at(30), kind: "budget.exceeded" });
		const real = await explainRouting(scope, { alertId: snoozed.id }, NOW);
		expect(real.event).toMatchObject({ alertId: snoozed.id, kind: "budget.exceeded" });
		expect(codes(real, "r_window")).toEqual(["snoozed"]);
		// A threshold rule only sends its own alerts.
		const own = alertRow({ kind: "spend.threshold", ruleId: "r_cool" });
		expect(codes(await explainRouting(scope, { alertId: own.id }, NOW), "r_flap")).toEqual(["not_this_rule"]);
	});

	it("refuses another project, another organization's alert and bad input", async () => {
		await expect(explainRouting(scope, { kind: "x", severity: "warning", projectId: "proj_b" }, NOW)).rejects.toMatchObject({ status: 400 });
		alertRow({ id: "evt_foreign", organisationId: "org_b" });
		await expect(explainRouting(scope, { alertId: "evt_foreign" }, NOW)).rejects.toMatchObject({ status: 404 });
		alertRow({ id: "evt_b", projectId: "proj_b" });
		await expect(explainRouting(scope, { alertId: "evt_b" }, NOW)).rejects.toMatchObject({ status: 404 });
		await expect(explainRouting(scope, { kind: "Bad Kind", severity: "warning" }, NOW)).rejects.toMatchObject({ status: 400 });
		await expect(explainRouting(scope, { kind: "x", severity: "loud" }, NOW)).rejects.toMatchObject({ status: 400 });
		await expect(explainRouting(scope, [], NOW)).rejects.toMatchObject({ status: 400 });
	});
});
