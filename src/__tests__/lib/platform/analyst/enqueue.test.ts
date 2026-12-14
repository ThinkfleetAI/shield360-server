/**
 * @jest-environment node
 *
 * Which raised alerts the AI analyst queues on its own: the severity floor,
 * the investigate flag, dedupe within the kind's window, the storm cap — and
 * "Investigate now" for the rest. Plus failure isolation: an analyst that
 * throws, or never answers, does not touch the alert's own recording and
 * routing.
 */
const { createAnalystDb } = require("../../../fixtures/analyst-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { enqueueAlertInvestigation, requestInvestigation } from "@/lib/platform/analyst/investigation/enqueue";

const NOW = new Date("2026-10-01T12:00:00Z");
let n = 0;

function alert(patch: Record<string, unknown> = {}) {
	n += 1;
	return { id: `alert_${n}`, organisationId: "org_a", kind: "spend.spike", severity: "warning", dedupeKey: `key_${n}`, attributes: {}, ...patch };
}

function settings(patch: Record<string, unknown>) {
	// One row per organisation: a test's settings replace the default ones.
	const table = mockHolder.db.analystSettings.rows as { organisationId: string }[];
	for (let i = table.length - 1; i >= 0; i -= 1) if (table[i].organisationId === "org_a") table.splice(i, 1);
	mockHolder.db.analystSettings.rows.push({ organisationId: "org_a", enabled: true, severityFloor: "warning", dailyTokenBudget: 1e6, dailyCostBudgetUsd: 10, hourlyRunCap: 20, pseudonymise: true, autoRun: true, updatedAt: NOW, ...patch });
}

const rows = () => mockHolder.db.analystInvestigation.rows as Record<string, any>[];

beforeEach(() => {
	mockHolder.db = createAnalystDb();
	// SHIELD: AI analyst on demand — these tests are about automatic runs, so they are on.
	settings({});
});

// SHIELD: AI analyst on demand.
describe("on demand (the default)", () => {
	it("queues nothing on its own, except an alert whose rule asks for an investigation", async () => {
		settings({ autoRun: false });
		expect(await enqueueAlertInvestigation(alert({ severity: "critical" }), NOW)).toBe("on_demand");
		expect(rows()).toHaveLength(0);
		expect(await enqueueAlertInvestigation(alert({ severity: "info", attributes: { investigate: true } }), NOW)).toBe("queued");
	});

	it("is off for an organisation that never saved settings", async () => {
		mockHolder.db.analystSettings.rows.length = 0;
		expect(await enqueueAlertInvestigation(alert({ severity: "critical" }), NOW)).toBe("on_demand");
	});
});

describe("the severity floor and the investigate flag", () => {
	it("queues warning and critical alerts by default, and leaves info alerts without a row", async () => {
		expect(await enqueueAlertInvestigation(alert({ severity: "critical" }), NOW)).toBe("queued");
		expect(await enqueueAlertInvestigation(alert({ severity: "warning" }), NOW)).toBe("queued");
		expect(await enqueueAlertInvestigation(alert({ severity: "info" }), NOW)).toBe("below_floor");
		expect(rows().map((r) => [r.status, r.trigger])).toEqual([
			["pending", "auto"],
			["pending", "auto"],
		]);
	});

	it("follows the organization's floor", async () => {
		settings({ severityFloor: "critical" });
		expect(await enqueueAlertInvestigation(alert({ severity: "warning" }), NOW)).toBe("below_floor");
		expect(await enqueueAlertInvestigation(alert({ severity: "critical" }), NOW)).toBe("queued");
	});

	it("queues an alert below the floor when whoever raised it asks for an investigation", async () => {
		expect(await enqueueAlertInvestigation(alert({ severity: "info", attributes: { investigate: true } }), NOW)).toBe("queued");
		// Only the boolean counts; a string that says so does not.
		expect(await enqueueAlertInvestigation(alert({ severity: "info", attributes: { investigate: "true" } }), NOW)).toBe("below_floor");
	});

	it("queues nothing while the analyst is off", async () => {
		settings({ enabled: false });
		expect(await enqueueAlertInvestigation(alert({ severity: "critical", attributes: { investigate: true } }), NOW)).toBe("disabled");
		expect(rows()).toHaveLength(0);
	});
});

describe("dedupe", () => {
	it("skips an alert whose dedupe key was investigated within the kind's window, and queues it again after", async () => {
		// spend.spike's window is an hour.
		const first = alert({ dedupeKey: "rule:r1" });
		expect(await enqueueAlertInvestigation(first, new Date(NOW.getTime() - 30 * 60_000))).toBe("queued");
		expect(await enqueueAlertInvestigation(alert({ dedupeKey: "rule:r1" }), NOW)).toBe("duplicate");
		expect(rows()[1]).toMatchObject({ status: "skipped", reason: "duplicate", finishedAt: NOW });
		expect(await enqueueAlertInvestigation(alert({ dedupeKey: "rule:r1" }), new Date(NOW.getTime() + 61 * 60_000))).toBe("queued");
	});

	it("does not count another organization's investigation of the same key", async () => {
		await enqueueAlertInvestigation(alert({ organisationId: "org_b", dedupeKey: "same" }), NOW);
		expect(await enqueueAlertInvestigation(alert({ dedupeKey: "same" }), NOW)).toBe("queued");
	});

	it("queues one investigation per alert, however often it is handed over", async () => {
		const once = alert();
		expect(await enqueueAlertInvestigation(once, NOW)).toBe("queued");
		expect(await enqueueAlertInvestigation({ ...once, dedupeKey: "other" }, NOW)).toBe("exists");
		expect(rows()).toHaveLength(1);
	});
});

describe("alert storms", () => {
	it("queues at most the hourly cap of automatic investigations, and skips the rest as a storm", async () => {
		settings({ hourlyRunCap: 3 });
		const outcomes = [];
		for (let i = 0; i < 50; i++) outcomes.push(await enqueueAlertInvestigation(alert({ severity: "critical" }), new Date(NOW.getTime() + i * 1000)));
		expect(outcomes.filter((o) => o === "queued")).toHaveLength(3);
		expect(outcomes.filter((o) => o === "storm_cap")).toHaveLength(47);
		expect(rows().filter((r) => r.status === "pending")).toHaveLength(3);
		// An hour on, there is room again.
		expect(await enqueueAlertInvestigation(alert({ severity: "critical" }), new Date(NOW.getTime() + 2 * 3_600_000))).toBe("queued");
	});

	it("with no hourly cap set (the default), queues every distinct alert; duplicates are still skipped", async () => {
		settings({ hourlyRunCap: null });
		const outcomes = [];
		for (let i = 0; i < 30; i++) outcomes.push(await enqueueAlertInvestigation(alert({ severity: "critical", dedupeKey: `k${i}` }), new Date(NOW.getTime() + i * 1000)));
		expect(outcomes.every((o) => o === "queued")).toBe(true);
		expect(await enqueueAlertInvestigation(alert({ severity: "critical", dedupeKey: "k0" }), new Date(NOW.getTime() + 31_000))).toBe("duplicate");
	});

	it("does not count another organization's storm", async () => {
		settings({ hourlyRunCap: 1 });
		mockHolder.db.analystSettings.rows.push({ organisationId: "org_b", enabled: true, severityFloor: "warning", dailyTokenBudget: 1e6, dailyCostBudgetUsd: 10, hourlyRunCap: 1, pseudonymise: true, autoRun: true });
		await enqueueAlertInvestigation(alert({ organisationId: "org_b" }), NOW);
		expect(await enqueueAlertInvestigation(alert(), NOW)).toBe("queued");
	});
});

describe("Investigate now", () => {
	const scope = { organisationId: "org_a", projectId: "proj_a" };

	beforeEach(() => {
		mockHolder.db.alertEvent.rows.push(
			{ id: "mine", organisationId: "org_a", projectId: "proj_a", dedupeKey: "k1" },
			{ id: "org_wide", organisationId: "org_a", projectId: null, dedupeKey: "k2" },
			{ id: "other_project", organisationId: "org_a", projectId: "proj_b", dedupeKey: "k3" },
			{ id: "other_org", organisationId: "org_b", projectId: "proj_a", dedupeKey: "k4" }
		);
	});

	it("queues an alert of the caller's project, or of the whole organization, as a manual investigation", async () => {
		expect(await requestInvestigation(scope, "mine", "user_a", NOW)).toEqual({ ok: true });
		expect(await requestInvestigation(scope, "org_wide", "user_a", NOW)).toEqual({ ok: true });
		expect(rows()[0]).toMatchObject({ status: "pending", trigger: "manual", requestedByUserId: "user_a" });
	});

	it("does not find another project's or organization's alert", async () => {
		expect(await requestInvestigation(scope, "other_project", "user_a", NOW)).toEqual({ ok: false, why: "not_found" });
		expect(await requestInvestigation(scope, "other_org", "user_a", NOW)).toEqual({ ok: false, why: "not_found" });
		expect(rows()).toHaveLength(0);
	});

	it("re-queues a skipped or failed investigation, and refuses one already queued or done", async () => {
		rows().push({ id: "i1", organisationId: "org_a", alertEventId: "mine", status: "skipped", reason: "storm_cap", trigger: "auto", attempts: 0 });
		expect(await requestInvestigation(scope, "mine", "user_a", NOW)).toEqual({ ok: true });
		expect(rows()[0]).toMatchObject({ status: "pending", reason: null, trigger: "manual" });
		expect(await requestInvestigation(scope, "mine", "user_a", NOW)).toEqual({ ok: false, why: "already_queued" });
		rows()[0].status = "done";
		expect(await requestInvestigation(scope, "mine", "user_a", NOW)).toEqual({ ok: false, why: "already_done" });
	});
});

describe("failure isolation", () => {
	afterEach(() => {
		jest.resetModules();
		jest.dontMock("@/lib/platform/analyst/investigation/enqueue");
	});

	async function emitWith(enqueue: () => Promise<unknown>) {
		jest.resetModules();
		const routeEventAlert = jest.fn(async () => 1);
		jest.doMock("@/lib/platform/analyst/investigation/enqueue", () => ({ enqueueAlertInvestigation: jest.fn(enqueue) }));
		jest.doMock("@/lib/alerts/routing", () => ({ routeEventAlert }));
		const { emitAlertEvent, resetAlertEmitMemo } = await import("@/lib/alerts/emit");
		resetAlertEmitMemo();
		const emitted = emitAlertEvent({ organisationId: "org_a", kind: "budget.exceeded", severity: "critical", title: "Over budget", dedupeKey: `b:${Math.random()}` });
		return { emitted, routeEventAlert };
	}

	it("records and routes the alert when the analyst throws", async () => {
		const { emitted, routeEventAlert } = await emitWith(async () => {
			throw new Error("analyst database is down");
		});
		await emitted;
		expect(mockHolder.db.alertEvent.rows).toHaveLength(1);
		expect(routeEventAlert).toHaveBeenCalledTimes(1);
	});

	it("does not wait for an analyst that never answers", async () => {
		const { emitted, routeEventAlert } = await emitWith(() => new Promise(() => undefined));
		await expect(Promise.race([emitted.then(() => "done"), new Promise((r) => setTimeout(() => r("hung"), 500))])).resolves.toBe("done");
		expect(routeEventAlert).toHaveBeenCalledTimes(1);
	});

	it("hands the new alert, and only a new one, to the analyst", async () => {
		jest.resetModules();
		const enqueue = jest.fn(async () => "queued");
		jest.doMock("@/lib/platform/analyst/investigation/enqueue", () => ({ enqueueAlertInvestigation: enqueue }));
		const { raiseAlert } = await import("@/lib/alerts/store");
		const input = { organisationId: "org_a", kind: "spend.spike", severity: "warning" as const, title: "Spike", dedupeKey: "rule:x", occurredAt: NOW, windowMinutes: 60 };
		const first = await raiseAlert(input);
		await raiseAlert({ ...input, occurredAt: new Date(NOW.getTime() + 60_000) });
		await new Promise((r) => setTimeout(r, 10));
		expect(first.created).toBe(true);
		expect(enqueue).toHaveBeenCalledTimes(1);
		expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({ id: first.alert.id, organisationId: "org_a" }));
	});
});
