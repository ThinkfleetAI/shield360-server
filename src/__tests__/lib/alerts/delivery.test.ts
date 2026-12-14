/**
 * @jest-environment node
 *
 * The delivery job: retry with backoff, give up when retrying cannot help,
 * never send one notification twice, honour quiet hours, and keep history
 * only as long as it should.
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

import { backoffDelay, buildMessage, MAX_ATTEMPTS, processDeliveries } from "@/lib/alerts/delivery";
import { queueNotification } from "@/lib/alerts/store";
import { isQuiet, parseQuietHours, quietUntil } from "@/lib/alerts/quiet-hours";
import { runAlertRetention, retentionDays } from "@/lib/alerts/retention";
import type { SendResult } from "@/lib/alerts/channels/send";

const ORG = "org_a";
const NOW = new Date("2026-09-27T12:00:00Z");
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const noJitter = () => 0;

let db: any;

function seed({ severity = "warning", channelOrg = ORG, enabled = true } = {}): any {
	db.project.rows.push({ id: "proj_a", organisationId: ORG, name: "Production" });
	db.alertChannel.rows.push({ id: "chn_a", organisationId: channelOrg, type: "slack", enabled, config: {}, secret: null });
	const alert = {
		id: "evt_1",
		organisationId: ORG,
		projectId: "proj_a",
		kind: "spend.threshold",
		severity,
		title: "Spend is high",
		body: null,
		link: "/costs",
		status: "firing",
		occurrences: 1,
		notifications: 0,
		value: 150,
		attributes: {},
		firedAt: NOW,
		lastSeenAt: NOW,
		resolvedAt: null,
		openKey: "rule:r1",
	};
	db.alertEvent.rows.push(alert);
	return alert;
}

beforeEach(() => {
	db = mockHolder.db = createAlertsDb();
});

describe("backoff", () => {
	it("doubles from 30 seconds up to an hour, with at most 10% jitter", () => {
		expect([1, 2, 3, 4, 5].map((n) => backoffDelay(n, noJitter))).toEqual([30_000, 60_000, 120_000, 240_000, 480_000]);
		expect(backoffDelay(20, noJitter)).toBe(3_600_000);
		expect(backoffDelay(1, () => 0.999)).toBeLessThanOrEqual(33_000);
	});
});

describe("processDeliveries", () => {
	// SHIELD: demo — its channels are seeded for show; nothing is ever sent for it.
	it("sends nothing for the demo organization", async () => {
		const env = { ...process.env };
		Object.assign(process.env, { SHIELD360_EDITION: "cloud", SHIELD360_DEMO_ORGANISATION_ID: "demo_org_test", SHIELD360_DEMO_USER_ID: "demo_user_test" });
		try {
			const alert = seed();
			alert.organisationId = "demo_org_test";
			db.alertChannel.rows[0].organisationId = "demo_org_test";
			await queueNotification(alert, [{ channelIds: ["chn_a"] }], "fire", NOW);
			const send = jest.fn(async (): Promise<SendResult> => ({ ok: true }));
			const summary = await processDeliveries({ now: NOW, send });
			expect(summary).toMatchObject({ claimed: 1, sent: 0, skipped: 1 });
			expect(send).not.toHaveBeenCalled();
			expect(db.alertDelivery.rows[0]).toMatchObject({ status: "skipped" });
		} finally {
			process.env = env;
		}
	});

	it("sends a due delivery once and marks it sent", async () => {
		const alert = seed();
		await queueNotification(alert, [{ channelIds: ["chn_a"] }], "fire", NOW);
		const send = jest.fn(async (): Promise<SendResult> => ({ ok: true }));
		const summary = await processDeliveries({ now: NOW, send });
		expect(summary).toMatchObject({ claimed: 1, sent: 1 });
		expect(db.alertDelivery.rows[0]).toMatchObject({ status: "sent", attempts: 1, lockedUntil: null });
		expect((send.mock.calls[0] as unknown[])[1]).toMatchObject({ alertId: "evt_1", action: "fire", projectName: "Production", deliveryId: db.alertDelivery.rows[0].id });
		// Nothing left to do.
		expect((await processDeliveries({ now: at(1), send })).claimed).toBe(0);
		expect(send).toHaveBeenCalledTimes(1);
	});

	it("retries a transient failure with backoff, then succeeds", async () => {
		const alert = seed();
		await queueNotification(alert, [{ channelIds: ["chn_a"] }], "fire", NOW);
		const results: SendResult[] = [{ ok: false, status: 503, error: "HTTP 503" }, { ok: false, error: "timeout" }, { ok: true }];
		const send = jest.fn(async () => results.shift()!);

		await processDeliveries({ now: NOW, send, random: noJitter });
		expect(db.alertDelivery.rows[0]).toMatchObject({ status: "pending", attempts: 1, lastError: "HTTP 503", nextAttemptAt: at(0.5) });
		// Not due yet.
		expect((await processDeliveries({ now: at(0.25), send, random: noJitter })).claimed).toBe(0);
		await processDeliveries({ now: at(0.5), send, random: noJitter });
		expect(db.alertDelivery.rows[0]).toMatchObject({ status: "pending", attempts: 2, nextAttemptAt: at(1.5) });
		await processDeliveries({ now: at(1.5), send, random: noJitter });
		expect(db.alertDelivery.rows[0]).toMatchObject({ status: "sent", attempts: 3, lastError: null });
	});

	it("gives up after the last attempt", async () => {
		const alert = seed();
		await queueNotification(alert, [{ channelIds: ["chn_a"] }], "fire", NOW);
		const send = jest.fn(async (): Promise<SendResult> => ({ ok: false, error: "down" }));
		let now = NOW;
		for (let i = 0; i < MAX_ATTEMPTS; i++) {
			await processDeliveries({ now, send, random: noJitter });
			now = new Date(now.getTime() + 2 * 3_600_000);
		}
		expect(send).toHaveBeenCalledTimes(MAX_ATTEMPTS);
		expect(db.alertDelivery.rows[0]).toMatchObject({ status: "failed", attempts: MAX_ATTEMPTS });
		await processDeliveries({ now, send });
		expect(send).toHaveBeenCalledTimes(MAX_ATTEMPTS);
	});

	it("does not retry what retrying cannot fix, and skips email that is not set up", async () => {
		const alert = seed();
		await queueNotification(alert, [{ channelIds: ["chn_a"] }], "fire", NOW);
		await processDeliveries({ now: NOW, send: async () => ({ ok: false, permanent: true, status: 404, error: "HTTP 404" }) });
		expect(db.alertDelivery.rows[0]).toMatchObject({ status: "failed", attempts: 1, responseStatus: 404 });

		db = mockHolder.db = (require("../../fixtures/alerts-db").createAlertsDb)();
		const again = seed();
		await queueNotification(again, [{ channelIds: ["chn_a"] }], "fire", NOW);
		await processDeliveries({ now: NOW, send: async () => ({ ok: false, permanent: true, skipped: true, error: "no email" }) });
		expect(db.alertDelivery.rows[0]).toMatchObject({ status: "skipped" });
	});

	it("never sends one delivery twice when two workers run at once", async () => {
		const alert = seed();
		await queueNotification(alert, [{ channelIds: ["chn_a"] }], "fire", NOW);
		const send = jest.fn(async (): Promise<SendResult> => ({ ok: true }));
		await Promise.all([processDeliveries({ now: NOW, send }), processDeliveries({ now: NOW, send })]);
		expect(send).toHaveBeenCalledTimes(1);
	});

	it("leaves a delivery another worker holds alone until its lease runs out", async () => {
		const alert = seed();
		await queueNotification(alert, [{ channelIds: ["chn_a"] }], "fire", NOW);
		db.alertDelivery.rows[0].lockedUntil = at(2);
		const send = jest.fn(async (): Promise<SendResult> => ({ ok: true }));
		expect((await processDeliveries({ now: at(1), send })).claimed).toBe(0);
		expect((await processDeliveries({ now: at(3), send })).claimed).toBe(1);
	});

	it("skips a channel that was turned off, or one of another organization", async () => {
		const alert = seed({ enabled: false });
		db.alertDelivery.rows.push({ id: "d1", organisationId: ORG, alertEventId: alert.id, channelId: "chn_a", action: "fire", sequence: 1, status: "pending", attempts: 0, nextAttemptAt: NOW, lockedUntil: null });
		const send = jest.fn(async (): Promise<SendResult> => ({ ok: true }));
		await processDeliveries({ now: NOW, send });
		expect(send).not.toHaveBeenCalled();
		expect(db.alertDelivery.rows[0].status).toBe("skipped");

		db = mockHolder.db = (require("../../fixtures/alerts-db").createAlertsDb)();
		const other = seed({ channelOrg: "org_other" });
		db.alertDelivery.rows.push({ id: "d2", organisationId: ORG, alertEventId: other.id, channelId: "chn_a", action: "fire", sequence: 1, status: "pending", attempts: 0, nextAttemptAt: NOW, lockedUntil: null });
		await processDeliveries({ now: NOW, send });
		expect(send).not.toHaveBeenCalled();
		expect(db.alertDelivery.rows[0].status).toBe("skipped");
	});

	it("turns a thrown send into a retry, not a crash", async () => {
		const alert = seed();
		await queueNotification(alert, [{ channelIds: ["chn_a"] }], "fire", NOW);
		await expect(processDeliveries({ now: NOW, send: async () => Promise.reject(new Error("bug")) })).resolves.toMatchObject({ retried: 1 });
	});
});

describe("queueing", () => {
	it("queues the same notification once, however often it is asked", async () => {
		const alert = seed();
		await queueNotification(alert, [{ channelIds: ["chn_a"] }], "resolve", NOW);
		await queueNotification(alert, [{ channelIds: ["chn_a"] }], "resolve", NOW);
		expect(db.alertDelivery.rows).toHaveLength(1);
	});

	it("holds non-critical alerts until quiet hours end, and sends critical ones at once", async () => {
		const quiet = { start: "11:00", end: "13:30", timeZone: "UTC" };
		const warning = seed();
		await queueNotification(warning, [{ channelIds: ["chn_a"], quietHours: quiet }], "fire", NOW);
		expect(db.alertDelivery.rows[0].nextAttemptAt).toEqual(new Date("2026-09-27T13:30:00Z"));

		db = mockHolder.db = (require("../../fixtures/alerts-db").createAlertsDb)();
		const critical = seed({ severity: "critical" });
		await queueNotification(critical, [{ channelIds: ["chn_a"], quietHours: quiet }], "fire", NOW);
		expect(db.alertDelivery.rows[0].nextAttemptAt).toEqual(NOW);
	});
});

describe("quiet hours", () => {
	it("span midnight, follow the time zone, and ignore malformed values", () => {
		const overnight = parseQuietHours({ start: "22:00", end: "07:00", timeZone: "America/New_York" })!;
		// 03:00 UTC is 23:00 in New York (EDT).
		expect(isQuiet(overnight, new Date("2026-09-27T03:00:00Z"))).toBe(true);
		expect(quietUntil(overnight, new Date("2026-09-27T03:00:00Z"))).toEqual(new Date("2026-09-27T11:00:00Z"));
		expect(isQuiet(overnight, new Date("2026-09-27T16:00:00Z"))).toBe(false);
		expect(quietUntil(overnight, new Date("2026-09-27T16:00:00Z"))).toBeNull();
		expect(parseQuietHours({ start: "25:00", end: "07:00" })).toBeNull();
		expect(parseQuietHours(null)).toBeNull();
		expect(parseQuietHours({ start: "22:00", end: "07:00", timeZone: "Nowhere/Else" })).toEqual({ start: "22:00", end: "07:00", timeZone: "UTC" });
	});
});

describe("messages", () => {
	it("link to Shield360 by the deployment's address", () => {
		const message = buildMessage(
			{ id: "e", kind: "k", severity: "warning", status: "firing", title: "t", body: null, link: "/costs", firedAt: NOW, resolvedAt: null, occurrences: 1, value: null, projectId: null, attributes: {} },
			"fire",
			"d",
			null,
			"https://app.shield360.ai"
		);
		expect(message.url).toBe("https://app.shield360.ai/costs");
	});
});

describe("retention", () => {
	it("deletes closed alerts past the retention period and keeps what is still open or recent", async () => {
		const old = new Date(NOW.getTime() - 100 * 86_400_000);
		db.alertEvent.rows.push(
			{ id: "resolved_old", organisationId: ORG, status: "resolved", openKey: null, ruleId: "r", lastSeenAt: old },
			{ id: "event_old", organisationId: ORG, status: "firing", openKey: null, ruleId: null, lastSeenAt: old },
			{ id: "still_firing_old", organisationId: ORG, status: "firing", openKey: "rule:r2", ruleId: "r2", lastSeenAt: old },
			{ id: "resolved_recent", organisationId: ORG, status: "resolved", openKey: null, ruleId: "r", lastSeenAt: NOW }
		);
		db.alertDelivery.rows.push(
			{ id: "d_old", status: "sent", createdAt: old },
			{ id: "d_pending_old", status: "pending", createdAt: old },
			{ id: "d_new", status: "sent", createdAt: NOW }
		);
		const result = await runAlertRetention({ now: NOW, days: 90 });
		expect(result).toMatchObject({ alertsDeleted: 2, deliveriesDeleted: 1 });
		expect(db.alertEvent.rows.map((r: any) => r.id).sort()).toEqual(["resolved_recent", "still_firing_old"]);
		expect(db.alertDelivery.rows.map((r: any) => r.id).sort()).toEqual(["d_new", "d_pending_old"]);
		// Running it again removes nothing more.
		expect(await runAlertRetention({ now: NOW, days: 90 })).toMatchObject({ alertsDeleted: 0, deliveriesDeleted: 0 });
	});

	it("reads its period from the environment within sane bounds", () => {
		expect(retentionDays({})).toBe(90);
		expect(retentionDays({ ALERTS_RETENTION_DAYS: "30" })).toBe(30);
		expect(retentionDays({ ALERTS_RETENTION_DAYS: "1" })).toBe(90);
		expect(retentionDays({ ALERTS_RETENTION_DAYS: "abc" })).toBe(90);
	});
});
