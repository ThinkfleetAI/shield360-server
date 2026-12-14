/**
 * @jest-environment node
 *
 * The emitAlertEvent contract other features rely on: it never throws, it is
 * idempotent by dedupe key within the kind's window, repeats are cheap, and a
 * new alert is routed only to matching event rules' channels in its own
 * organisation.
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

import { cleanAlertEvent, cleanAttributes, emitAlertEvent, resetAlertEmitMemo, safeLink, type AlertEventInput } from "@/lib/alerts/emit";
import { eventRuleMatches } from "@/lib/alerts/routing";
import { consoleLog } from "@/utils/log";

const ORG = "org_a";
const OTHER_ORG = "org_b";

const base = (over: Partial<AlertEventInput> = {}): AlertEventInput => ({
	organisationId: ORG,
	projectId: "proj_a",
	kind: "budget.exceeded",
	severity: "critical",
	title: "Engineering is over budget",
	dedupeKey: "budget:eng:2026-09",
	...over,
});

let db: any;

beforeEach(() => {
	db = mockHolder.db = createAlertsDb();
	resetAlertEmitMemo();
	jest.clearAllMocks();
	jest.useRealTimers();
});

describe("emitAlertEvent never throws", () => {
	it("swallows and logs a database failure", async () => {
		db.alertEvent.findUnique = jest.fn().mockRejectedValue(new Error("connection refused"));
		await expect(emitAlertEvent(base())).resolves.toBeUndefined();
		expect(consoleLog).toHaveBeenCalledWith(expect.stringContaining("connection refused"));
	});

	it("swallows a missing table, a bad organization, and routing failures", async () => {
		db.alertEvent.create = jest.fn().mockRejectedValue(Object.assign(new Error('relation "alert_events" does not exist'), { code: "P2021" }));
		await expect(emitAlertEvent(base())).resolves.toBeUndefined();
		resetAlertEmitMemo();
		db = mockHolder.db = createAlertsDb();
		db.alertRule.findMany = jest.fn().mockRejectedValue(new Error("boom"));
		await expect(emitAlertEvent(base())).resolves.toBeUndefined();
	});

	it("refuses malformed input without touching the database", async () => {
		const spy = jest.spyOn(db.alertEvent, "findUnique");
		for (const bad of [
			null,
			{ ...base(), organisationId: "" },
			{ ...base(), organisationId: "org a; drop" },
			{ ...base(), kind: "Not A Kind" },
			{ ...base(), severity: "high" },
			{ ...base(), title: "  " },
			{ ...base(), dedupeKey: "" },
			{ ...base(), dedupeKey: "x".repeat(300) },
			{ ...base(), projectId: "../etc" },
			{ ...base(), occurredAt: "yesterday" },
		]) {
			await expect(emitAlertEvent(bad as AlertEventInput)).resolves.toBeUndefined();
		}
		expect(spy).not.toHaveBeenCalled();
		expect(db.alertEvent.rows).toHaveLength(0);
	});

	it("never throws even when called without awaiting", () => {
		db.alertEvent.findUnique = () => {
			throw new Error("sync failure");
		};
		expect(() => void emitAlertEvent(base())).not.toThrow();
	});
});

describe("emitAlertEvent is idempotent by dedupe key", () => {
	it("records one alert for repeats within the window, counting them", async () => {
		await emitAlertEvent(base());
		resetAlertEmitMemo(); // past the in-process memo, to reach the database
		await emitAlertEvent(base({ title: "Engineering is still over budget" }));
		expect(db.alertEvent.rows).toHaveLength(1);
		expect(db.alertEvent.rows[0]).toMatchObject({ occurrences: 2, title: "Engineering is still over budget", openKey: "budget:eng:2026-09" });
	});

	it("drops repeats from this process within a minute without a database call", async () => {
		await emitAlertEvent(base());
		const spy = jest.spyOn(db.alertEvent, "findUnique");
		await emitAlertEvent(base());
		await emitAlertEvent(base());
		expect(spy).not.toHaveBeenCalled();
		expect(db.alertEvent.rows).toHaveLength(1);
	});

	it("keeps organizations apart: the same key in two organizations is two alerts", async () => {
		await emitAlertEvent(base());
		await emitAlertEvent(base({ organisationId: OTHER_ORG }));
		expect(db.alertEvent.rows.map((r: any) => r.organisationId).sort()).toEqual([ORG, OTHER_ORG]);
	});

	it("raises a new alert after the kind's window, closing the old one to repeats", async () => {
		const first = new Date("2026-09-27T10:00:00Z");
		await emitAlertEvent(base({ kind: "prompt_injection.detected", dedupeKey: "inj:trace-1", occurredAt: first }));
		resetAlertEmitMemo();
		// prompt_injection.detected has a 15-minute window.
		await emitAlertEvent(base({ kind: "prompt_injection.detected", dedupeKey: "inj:trace-1", occurredAt: new Date(first.getTime() + 10 * 60_000) }));
		expect(db.alertEvent.rows).toHaveLength(1);
		resetAlertEmitMemo();
		await emitAlertEvent(base({ kind: "prompt_injection.detected", dedupeKey: "inj:trace-1", occurredAt: new Date(first.getTime() + 40 * 60_000) }));
		expect(db.alertEvent.rows).toHaveLength(2);
		expect(db.alertEvent.rows.filter((r: any) => r.openKey)).toHaveLength(1);
	});

	it("counts the loser of a race as a repeat of the winner", async () => {
		// Both writers look first and see nothing; the second create hits the unique key.
		const realFind = db.alertEvent.findUnique.bind(db.alertEvent);
		let looks = 0;
		db.alertEvent.findUnique = jest.fn(async (args: any) => (looks++ < 2 ? null : realFind(args)));
		await Promise.all([emitAlertEvent(base()), (resetAlertEmitMemo(), emitAlertEvent(base({ organisationId: ORG })))]);
		resetAlertEmitMemo();
		await emitAlertEvent(base());
		expect(db.alertEvent.rows).toHaveLength(1);
		expect(db.alertEvent.rows[0].occurrences).toBeGreaterThanOrEqual(2);
	});
});

describe("routing a new alert", () => {
	beforeEach(() => {
		db.project.rows.push({ id: "proj_a", organisationId: ORG, name: "A" }, { id: "proj_b", organisationId: OTHER_ORG, name: "B" });
		db.alertChannel.rows.push(
			{ id: "chn_mine", organisationId: ORG, type: "slack", enabled: true, config: {} },
			{ id: "chn_theirs", organisationId: OTHER_ORG, type: "slack", enabled: true, config: {} },
			{ id: "chn_off", organisationId: ORG, type: "slack", enabled: false, config: {} }
		);
	});

	const rule = (over: Record<string, unknown> = {}) => ({
		id: `rule_${Math.random().toString(36).slice(2, 8)}`,
		organisationId: ORG,
		projectId: "proj_a",
		type: "event",
		enabled: true,
		params: { kinds: ["budget.exceeded"], minSeverity: "warning" },
		channelIds: ["chn_mine"],
		quietHours: null,
		...over,
	});

	it("queues one delivery per channel of each matching event rule, once", async () => {
		db.alertRule.rows.push(rule(), rule({ channelIds: ["chn_mine"] }));
		await emitAlertEvent(base());
		resetAlertEmitMemo();
		await emitAlertEvent(base()); // a repeat is not notified again
		expect(db.alertDelivery.rows).toHaveLength(1);
		expect(db.alertDelivery.rows[0]).toMatchObject({ channelId: "chn_mine", action: "fire", status: "pending", sequence: 1 });
	});

	it("never sends to another organization's channel or a disabled one, even if a rule names it", async () => {
		db.alertRule.rows.push(rule({ channelIds: ["chn_theirs", "chn_off"] }));
		await emitAlertEvent(base());
		expect(db.alertDelivery.rows).toHaveLength(0);
	});

	it("skips rules whose kinds or minimum severity do not match, and rules in other projects", async () => {
		db.alertRule.rows.push(
			rule({ params: { kinds: ["inventory.new_asset"], minSeverity: "info" } }),
			rule({ params: { kinds: ["*"], minSeverity: "critical" } , projectId: "proj_other" }),
			rule({ enabled: false, params: { kinds: ["*"], minSeverity: "info" } })
		);
		await emitAlertEvent(base({ severity: "warning" }));
		expect(db.alertDelivery.rows).toHaveLength(0);
	});

	it("records an alert with no matching rule in the inbox all the same", async () => {
		await emitAlertEvent(base());
		expect(db.alertEvent.rows).toHaveLength(1);
		expect(db.alertDelivery.rows).toHaveLength(0);
	});

	it("places an alert emitted with only a config in that config's project, if it is the organization's", async () => {
		db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a" }, { id: "cfg_b", projectId: "proj_b" });
		await emitAlertEvent(base({ projectId: undefined, databaseConfigId: "cfg_a", dedupeKey: "k1" }));
		await emitAlertEvent(base({ projectId: undefined, databaseConfigId: "cfg_b", dedupeKey: "k2" }));
		const byKey = Object.fromEntries(db.alertEvent.rows.map((r: any) => [r.dedupeKey, r.projectId]));
		expect(byKey).toEqual({ k1: "proj_a", k2: null });
	});

	it("matches kinds and severities as documented", () => {
		expect(eventRuleMatches({ kinds: ["*"], minSeverity: "info" }, { kind: "x", severity: "info" })).toBe(true);
		expect(eventRuleMatches({ kinds: ["a"], minSeverity: "warning" }, { kind: "a", severity: "info" })).toBe(false);
		expect(eventRuleMatches({ kinds: ["a"], minSeverity: "warning" }, { kind: "a", severity: "critical" })).toBe(true);
		expect(eventRuleMatches({ kinds: [] }, { kind: "a", severity: "critical" })).toBe(false);
		expect(eventRuleMatches(null, { kind: "a", severity: "critical" })).toBe(false);
	});
});

describe("what an alert may carry", () => {
	it("drops attributes whose names look like secrets and cuts long strings", () => {
		const attrs = cleanAttributes({
			budget: "Engineering",
			spent: 5210,
			over: true,
			apiKey: "x",
			api_key: "x",
			password: "x",
			authorization: "Bearer x",
			sessionToken: "x",
			signingSecret: "x",
			nested: { a: 1 },
			long: "y".repeat(1000),
		});
		expect(Object.keys(attrs).sort()).toEqual(["budget", "long", "over", "spent"]);
		expect((attrs.long as string).length).toBeLessThanOrEqual(256);
	});

	it("keeps links to Shield360 paths and https URLs only", () => {
		expect(safeLink("/costs?tab=budgets")).toBe("/costs?tab=budgets");
		expect(safeLink("https://example.com/a")).toBe("https://example.com/a");
		for (const bad of ["//evil.example", "javascript:alert(1)", "http://example.com", "https://u:p@example.com", "/\\evil", ""]) {
			expect(safeLink(bad)).toBeUndefined();
		}
	});

	it("does not let a clock ahead of ours date an alert in the future", () => {
		const now = new Date("2026-09-27T10:00:00Z");
		const [, event] = cleanAlertEvent(base({ occurredAt: new Date("2030-01-01T00:00:00Z") }), now);
		expect(event!.occurredAt).toEqual(now);
	});
});
