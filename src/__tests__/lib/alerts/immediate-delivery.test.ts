/**
 * @jest-environment node
 *
 * SHIELD: immediate delivery — a queued notification is sent at once, out of
 * band, through the delivery job's own claim: never twice when the job runs at
 * the same time, never early for quiet hours, and never through a maintenance
 * window or a snooze that the job would honour.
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

import { processDeliveries } from "@/lib/alerts/delivery";
import { queueNotification } from "@/lib/alerts/store";
import { emitAlertEvent, resetAlertEmitMemo } from "@/lib/alerts/emit";
import { evaluateRule } from "@/lib/alerts/rules/evaluate";
import {
	deliverSoon,
	flushImmediateDeliveries,
	immediateDeliveryEnabled,
	resetImmediateDeliveries,
	setImmediateSender,
} from "@/lib/alerts/deliver-now";
import type { MetricSources } from "@/lib/alerts/rules/metrics";
import type { SendResult } from "@/lib/alerts/channels/send";

const ORG = "org_a";

let db: any;
let send: jest.Mock;
let clock: Date;

function seedChannel(id = "chn_a") {
	db.alertChannel.rows.push({ id, organisationId: ORG, type: "webhook", enabled: true, config: {}, secret: null });
}

function seedProject() {
	db.project.rows.push({ id: "proj_a", organisationId: ORG, name: "Production" });
	db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a" });
}

/** A send that takes a moment, as a real HTTP call does, so two senders overlap. */
function slowSend() {
	return jest.fn(async (): Promise<SendResult> => {
		await new Promise((resolve) => setTimeout(resolve, 5));
		return { ok: true, status: 200 };
	});
}

beforeEach(() => {
	db = mockHolder.db = createAlertsDb();
	resetAlertEmitMemo();
	resetImmediateDeliveries();
	process.env.ALERTS_IMMEDIATE_DELIVERY = "true";
	clock = new Date();
	send = slowSend();
	// The real immediate path, with the test's send in place of the network.
	setImmediateSender((alertEventIds) => processDeliveries({ alertEventIds, send }));
	seedProject();
	seedChannel();
});

afterEach(() => {
	delete process.env.ALERTS_IMMEDIATE_DELIVERY;
	resetImmediateDeliveries();
});

describe("immediateDeliveryEnabled", () => {
	it("is on in production, off when turned off, and off under Jest unless asked for", () => {
		expect(immediateDeliveryEnabled({ NODE_ENV: "production" })).toBe(true);
		expect(immediateDeliveryEnabled({ NODE_ENV: "production", ALERTS_IMMEDIATE_DELIVERY: "false" })).toBe(false);
		expect(immediateDeliveryEnabled({ NODE_ENV: "test" })).toBe(false);
		expect(immediateDeliveryEnabled({ NODE_ENV: "test", ALERTS_IMMEDIATE_DELIVERY: "true" })).toBe(true);
	});
});

describe("emitted alerts", () => {
	it("are sent without waiting for the delivery job", async () => {
		db.alertRule.rows.push({
			id: "rule_evt",
			organisationId: ORG,
			projectId: "proj_a",
			type: "event",
			enabled: true,
			params: { kinds: ["*"], minSeverity: "info" },
			channelIds: ["chn_a"],
			quietHours: null,
		});
		await emitAlertEvent({ organisationId: ORG, projectId: "proj_a", kind: "custom", severity: "warning", title: "Something", dedupeKey: "k1" });
		await flushImmediateDeliveries();
		expect(send).toHaveBeenCalledTimes(1);
		expect(db.alertDelivery.rows).toHaveLength(1);
		expect(db.alertDelivery.rows[0].status).toBe("sent");
		expect(db.alertDelivery.rows[0].attempts).toBe(1);
	});

	it("does nothing when turned off; the job sends instead", async () => {
		process.env.ALERTS_IMMEDIATE_DELIVERY = "false";
		db.alertRule.rows.push({ id: "rule_evt", organisationId: ORG, projectId: "proj_a", type: "event", enabled: true, params: { kinds: ["*"], minSeverity: "info" }, channelIds: ["chn_a"], quietHours: null });
		await emitAlertEvent({ organisationId: ORG, projectId: "proj_a", kind: "custom", severity: "warning", title: "Something", dedupeKey: "k1" });
		await flushImmediateDeliveries();
		expect(send).not.toHaveBeenCalled();
		expect(db.alertDelivery.rows[0].status).toBe("pending");
		// emitAlertEvent stamps the delivery with the real time, which can be a
		// few ms after `clock` on a slow runner.
		await processDeliveries({ send, now: new Date() });
		expect(send).toHaveBeenCalledTimes(1);
	});
});

describe("metric rules", () => {
	it("send a firing rule's notification at once", async () => {
		const rule = {
			id: "rule_spend",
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
			escalationChannelIds: [],
		};
		db.alertRule.rows.push(rule);
		const sources = { spend: jest.fn(async () => 500) } as unknown as MetricSources;
		expect(await evaluateRule(rule as any, sources, clock)).toBe("fired");
		await flushImmediateDeliveries();
		expect(send).toHaveBeenCalledTimes(1);
		expect(db.alertDelivery.rows[0].status).toBe("sent");
	});
});

describe("never twice", () => {
	function seedAlert(id = "evt_1"): any {
		const alert = {
			id,
			organisationId: ORG,
			projectId: "proj_a",
			kind: "custom",
			severity: "warning",
			title: "Something",
			body: null,
			link: null,
			status: "firing",
			occurrences: 1,
			notifications: 0,
			value: null,
			attributes: {},
			firedAt: clock,
			lastSeenAt: clock,
			resolvedAt: null,
			openKey: id,
			snoozedUntil: null,
		};
		db.alertEvent.rows.push(alert);
		return alert;
	}

	it("sends each delivery once when the job runs at the same moment", async () => {
		seedChannel("chn_b");
		seedChannel("chn_c");
		const alerts = [seedAlert("evt_1"), seedAlert("evt_2"), seedAlert("evt_3")];
		for (const alert of alerts) await queueNotification(alert, [{ channelIds: ["chn_a", "chn_b", "chn_c"] }], "fire", clock);
		// The immediate pass and two job workers, all at once.
		const [, jobA, jobB] = await Promise.all([
			flushImmediateDeliveries(),
			processDeliveries({ send, now: clock }),
			processDeliveries({ send, now: clock }),
		]);
		await flushImmediateDeliveries();
		expect(db.alertDelivery.rows).toHaveLength(9);
		expect(send).toHaveBeenCalledTimes(9);
		const sentIds = send.mock.calls.map(([, message]) => message.deliveryId);
		expect(new Set(sentIds).size).toBe(9);
		expect(db.alertDelivery.rows.every((d: any) => d.status === "sent" && d.attempts === 1)).toBe(true);
		// Whoever won each claim, the three senders' claims add up to one per delivery.
		expect(jobA.claimed + jobB.claimed).toBeLessThanOrEqual(9);
	});

	it("leaves a failed send to the job, which retries it", async () => {
		const alert = seedAlert();
		send.mockImplementationOnce(async () => ({ ok: false, status: 503, error: "busy" }));
		await queueNotification(alert, [{ channelIds: ["chn_a"] }], "fire", clock);
		await flushImmediateDeliveries();
		const delivery = db.alertDelivery.rows[0];
		expect(delivery.status).toBe("pending");
		expect(delivery.nextAttemptAt.getTime()).toBeGreaterThan(clock.getTime());
		await processDeliveries({ send, now: new Date(clock.getTime() + 60 * 60_000) });
		expect(delivery.status).toBe("sent");
		expect(send).toHaveBeenCalledTimes(2);
	});
});

describe("silences, as the job honors them", () => {
	function eventRule(over: Record<string, unknown> = {}) {
		db.alertRule.rows.push({
			id: "rule_evt",
			organisationId: ORG,
			projectId: "proj_a",
			type: "event",
			enabled: true,
			params: { kinds: ["*"], minSeverity: "info" },
			channelIds: ["chn_a"],
			quietHours: null,
			...over,
		});
	}

	it("sends nothing inside a maintenance window", async () => {
		eventRule();
		db.alertMaintenanceWindow.rows.push({
			id: "mw_1",
			organisationId: ORG,
			projectId: "proj_a",
			name: "Upgrade",
			enabled: true,
			schedule: "once",
			startsAt: new Date(clock.getTime() - 3_600_000),
			endsAt: new Date(clock.getTime() + 3_600_000),
			weekdays: [],
			startTime: null,
			endTime: null,
			timeZone: "UTC",
			scope: "project",
			ruleIds: [],
			kinds: [],
			notifyCritical: false,
		});
		await emitAlertEvent({ organisationId: ORG, projectId: "proj_a", kind: "custom", severity: "warning", title: "Held", dedupeKey: "k1" });
		await flushImmediateDeliveries();
		expect(send).not.toHaveBeenCalled();
		expect(db.alertEvent.rows[0].maintenanceWindowId).toBe("mw_1");
	});

	it("skips a delivery whose alert was snoozed after it was queued", async () => {
		eventRule();
		// Queue with immediate delivery off, snooze, then run the immediate path.
		process.env.ALERTS_IMMEDIATE_DELIVERY = "false";
		await emitAlertEvent({ organisationId: ORG, projectId: "proj_a", kind: "custom", severity: "warning", title: "Snoozed", dedupeKey: "k1" });
		db.alertEvent.rows[0].snoozedUntil = new Date(clock.getTime() + 3_600_000);
		process.env.ALERTS_IMMEDIATE_DELIVERY = "true";
		deliverSoon(db.alertEvent.rows[0].id);
		await flushImmediateDeliveries();
		expect(send).not.toHaveBeenCalled();
		expect(db.alertDelivery.rows[0].status).toBe("skipped");
	});

	it("waits out quiet hours for anything below critical", async () => {
		const hour = clock.getUTCHours();
		const hh = (h: number) => `${String((h + 24) % 24).padStart(2, "0")}:00`;
		eventRule({ quietHours: { start: hh(hour - 1), end: hh(hour + 2), timeZone: "UTC" } });
		await emitAlertEvent({ organisationId: ORG, projectId: "proj_a", kind: "custom", severity: "warning", title: "Quiet", dedupeKey: "k1" });
		await flushImmediateDeliveries();
		expect(send).not.toHaveBeenCalled();
		expect(db.alertDelivery.rows[0].status).toBe("pending");
		expect(db.alertDelivery.rows[0].nextAttemptAt.getTime()).toBeGreaterThan(clock.getTime());

		await emitAlertEvent({ organisationId: ORG, projectId: "proj_a", kind: "custom", severity: "critical", title: "Loud", dedupeKey: "k2" });
		await flushImmediateDeliveries();
		expect(send).toHaveBeenCalledTimes(1);
		expect(send.mock.calls[0][1].title).toBe("Loud");
	});
});
